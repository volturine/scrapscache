import { recordRateLimit } from '#lib/server/metrics.js';
import { getDb, type Db } from '#lib/server/db.js';

export type RateLimitPolicy = {
	capacity: number;
	refillWindowMs: number;
};

export type RateLimitResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/** The longest refill window of any policy but the churn one: a bucket unused this
 * long has refilled, so dropping it loses nothing. */
const RATE_BUCKET_STALE_MS = 60 * 60_000;
/** How recently a refused caller must have been seen to count as throttled now. */
const THROTTLED_RECENTLY_MS = 10 * 60_000;

/**
 * Each account's sync writes, charged one token per upload or delete. Sync runs
 * after five quiet seconds, so writing 1–10 notes an hour is roughly 10–60 writes
 * and a heavy day stays under a thousand. The burst holds a first upload of up to
 * 10,000 records; a larger one continues at the refill rate, 2,000 a day, which
 * ordinary editing never meets and which caps round-the-clock churn. There is no
 * per-account override.
 */
export const SYNC_CHURN_POLICY: RateLimitPolicy = {
	capacity: 10_000,
	refillWindowMs: 5 * 24 * 60 * 60_000
};
/** Churn buckets refill over days, so the sweep keeps them that long, not an hour. */
const SYNC_CHURN_PREFIX = 'sync-churn:';

const CHECK_SQL = `
	INSERT INTO rate_buckets (bucket_key, tokens, updated_at, last_seen_at, last_allowed)
	VALUES (?1, ?2 - ?5, ?3, ?3, 1)
	ON CONFLICT(bucket_key) DO UPDATE SET
		tokens = CASE
			WHEN min(?2, rate_buckets.tokens + (?3 - rate_buckets.updated_at) * ?4) >= ?5
			THEN min(?2, rate_buckets.tokens + (?3 - rate_buckets.updated_at) * ?4) - ?5
			ELSE min(?2, rate_buckets.tokens + (?3 - rate_buckets.updated_at) * ?4)
		END,
		last_allowed = CASE
			WHEN min(?2, rate_buckets.tokens + (?3 - rate_buckets.updated_at) * ?4) >= ?5 THEN 1
			ELSE 0
		END,
		updated_at = ?3,
		last_seen_at = ?3
	RETURNING tokens AS tokens, last_allowed AS allowed
`;

/** Durable token bucket: one atomic upsert per check so every server isolate
 * shares the same allowance for a key. */
export class TokenBucketLimiter {
	constructor(private readonly db: Db) {}

	/** Takes `cost` tokens (at most the capacity), or none when fewer are left. */
	async check(
		key: string,
		policy: RateLimitPolicy,
		now = Date.now(),
		cost = 1
	): Promise<RateLimitResult> {
		const refillPerMs = policy.capacity / policy.refillWindowMs;
		const charge = Math.min(Math.max(cost, 1), policy.capacity);
		try {
			await this.db.ready;
			const result = await this.db.ops.execute({
				sql: CHECK_SQL,
				args: [key, policy.capacity, now, refillPerMs, charge]
			});
			const bucket = result.rows[0] as unknown as { tokens: number; allowed: number };
			if (bucket.allowed === 1) return { allowed: true };
			const retryAfterSeconds = Math.max(
				1,
				Math.ceil((charge - bucket.tokens) / refillPerMs / 1000)
			);
			return { allowed: false, retryAfterSeconds };
		} catch (error) {
			console.error(
				JSON.stringify({
					level: 'error',
					event: 'rate_limit_check_failed',
					message: error instanceof Error ? error.message : 'Rate limit check failed'
				})
			);
			return { allowed: false, retryAfterSeconds: 1 };
		}
	}

	/** Gives back `amount` tokens taken for work that did not happen, up to the capacity. */
	async refund(key: string, policy: RateLimitPolicy, amount: number): Promise<void> {
		await this.db.ready;
		await this.db.ops.execute({
			sql: 'UPDATE rate_buckets SET tokens = min(?, tokens + ?) WHERE bucket_key = ?',
			args: [policy.capacity, amount, key]
		});
	}
}

let publicLimiter: TokenBucketLimiter | undefined;

export function getPublicApiLimiter(): TokenBucketLimiter {
	publicLimiter ??= new TokenBucketLimiter(getDb());
	return publicLimiter;
}

export async function checkAdminApiLimit(
	getClientAddress: () => string,
	now = Date.now()
): Promise<RateLimitResult> {
	const limiter = new TokenBucketLimiter(getDb());
	return limiter.check(
		`admin:${clientAddress(getClientAddress)}`,
		{
			capacity: 30,
			refillWindowMs: 60_000
		},
		now
	);
}

export async function pruneRateBuckets(db: Db, now = Date.now()): Promise<void> {
	await db.ready;
	await db.ops.execute({
		sql: `DELETE FROM rate_buckets WHERE last_seen_at <= CASE
			WHEN substr(bucket_key, 1, ?) = ? THEN ? ELSE ? END`,
		args: [
			SYNC_CHURN_PREFIX.length,
			SYNC_CHURN_PREFIX,
			now - SYNC_CHURN_POLICY.refillWindowMs,
			now - RATE_BUCKET_STALE_MS
		]
	});
}

/** The account's sync-write allowance for the day, charged per upload and delete. */
export function chargeSyncChurn(
	accountId: string,
	mutations: number,
	now = Date.now()
): Promise<RateLimitResult> {
	return getPublicApiLimiter().check(
		`${SYNC_CHURN_PREFIX}${accountId}`,
		SYNC_CHURN_POLICY,
		now,
		mutations
	);
}

/**
 * Returns a round's charge when its writes were not applied: refused for a
 * conflict, deferred behind downloads, or lost to a store failure. The client
 * sends them again, and they should be charged once. A failed refund only
 * over-charges, so it is logged rather than failing the round.
 */
export async function refundSyncChurn(accountId: string, mutations: number): Promise<void> {
	try {
		await getPublicApiLimiter().refund(
			`${SYNC_CHURN_PREFIX}${accountId}`,
			SYNC_CHURN_POLICY,
			mutations
		);
	} catch (error) {
		console.error(
			JSON.stringify({
				level: 'error',
				event: 'sync_churn_refund_failed',
				message: error instanceof Error ? error.message : 'Refund failed'
			})
		);
	}
}

/**
 * Callers whose latest request was refused in the last ten minutes. A current
 * picture rather than a count over time: recording each refusal would cost a
 * write per refused request, which is exactly what a flood should not get.
 */
export async function countThrottledCallers(db: Db, now = Date.now()): Promise<number> {
	await db.ready;
	const row = (
		await db.ops.execute({
			sql: 'SELECT COUNT(*) AS callers FROM rate_buckets WHERE last_allowed = 0 AND last_seen_at > ?',
			args: [now - THROTTLED_RECENTLY_MS]
		})
	).rows[0] as { callers?: number } | undefined;
	return Number(row?.callers ?? 0);
}

/**
 * The address a client is limited as. An IPv6 client is keyed by its /64, the
 * least an ISP hands a subscriber, as every address in it would otherwise be a
 * bucket of its own. IPv4 addresses, including those a dual-stack socket reports
 * as IPv4-mapped IPv6, stay as they are.
 */
export function clientAddress(getClientAddress: () => string): string {
	let address: string | null;
	try {
		address = getClientAddress();
	} catch {
		return 'unknown';
	}
	// On Workers the address is the cf-connecting-ip header, which a service
	// binding's request does not carry: the adapter then returns null, not a string.
	if (!address) return 'unknown';
	return ipv6Network(address) ?? address;
}

const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const HEXTET = /^[0-9a-f]{1,4}$/i;

/** The /64 of an IPv6 address as its network address, the IPv4 inside a mapped
 * address, or null when `address` is not IPv6. */
function ipv6Network(address: string): string | null {
	if (!address.includes(':')) return null;
	const mapped = IPV4_MAPPED.exec(address);
	if (mapped) return mapped[1];
	const halves = address.split('%')[0].split('::');
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(':') : [];
	const tail = halves[1] ? halves[1].split(':') : [];
	// A dotted quad at the end stands for two hextets.
	const given = [...head, ...tail].reduce((n, part) => n + (part.includes('.') ? 2 : 1), 0);
	if (halves.length === 1 ? given !== 8 : given > 7) return null;
	const hextets = [...head, ...Array<string>(8 - given).fill('0'), ...tail].slice(0, 4);
	if (!hextets.every((hextet) => HEXTET.test(hextet))) return null;
	return `${hextets.map((hextet) => parseInt(hextet, 16).toString(16)).join(':')}::`;
}

/** Each address: five at once, then one every twelve minutes. */
export const REGISTER_ADDRESS_POLICY: RateLimitPolicy = {
	capacity: 5,
	refillWindowMs: 60 * 60_000
};
/**
 * All verified registrations together: a hundred at once, then ten a minute. A
 * launch-day peak is a few a minute, so real signups never meet it, while a
 * flood from many addresses cannot run the store's writes up faster than this.
 */
export const REGISTER_GLOBAL_POLICY: RateLimitPolicy = {
	capacity: 100,
	refillWindowMs: 10 * 60_000
};

/** The caller's own registration allowance; checked before anything is read. */
export function checkRegisterLimit(
	getClientAddress: () => string,
	now = Date.now()
): Promise<RateLimitResult> {
	return new TokenBucketLimiter(getDb()).check(
		`register:${clientAddress(getClientAddress)}`,
		REGISTER_ADDRESS_POLICY,
		now
	);
}

/**
 * Everyone's registration allowance. Charged only for a request whose
 * credential and human check already passed, so junk from many addresses
 * cannot drain it and lock real signups out.
 */
export function chargeRegisterGlobalLimit(now = Date.now()): Promise<RateLimitResult> {
	return new TokenBucketLimiter(getDb()).check('register-global', REGISTER_GLOBAL_POLICY, now);
}

export function rateLimitResponse(result: Exclude<RateLimitResult, { allowed: true }>): Response {
	recordRateLimit();
	return Response.json(
		{ error: 'Too many requests' },
		{ status: 429, headers: { 'retry-after': String(result.retryAfterSeconds) } }
	);
}

/** In-process slots: `enter` takes one or returns null when all are taken. */
function slots(): { enter(maxConcurrent: number): (() => void) | null; active(): number } {
	let active = 0;
	return {
		active: () => active,
		enter(maxConcurrent) {
			if (active >= maxConcurrent) return null;
			active += 1;
			let released = false;
			return () => {
				if (released) return;
				released = true;
				active = Math.max(0, active - 1);
			};
		}
	};
}

const syncRequests = slots();
const syncBodies = slots();

/**
 * Sync request bodies buffered at once, as a multiple of the sync slots. A
 * body is held only while it is read and parsed, before the round takes a
 * sync slot, so slow uploads are bounded without taking the slots from rounds
 * that are ready to run.
 */
export const SYNC_BODY_SLOTS_PER_SYNC_SLOT = 2;

/** One of the sync slots, which bound the relay rounds in flight. */
export function enterSyncRequest(maxConcurrent = 8): (() => void) | null {
	return syncRequests.enter(maxConcurrent);
}

/** One of the body slots, which bound the request bodies buffered in memory. */
export function enterSyncBody(
	maxConcurrent = 8 * SYNC_BODY_SLOTS_PER_SYNC_SLOT
): (() => void) | null {
	return syncBodies.enter(maxConcurrent);
}
