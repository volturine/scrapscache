// The relay's record of paid storage: what each subscription pays for and until
// when, and which accounts it covers. The sync stores read the same rows to find
// an account's storage limit (ACCOUNT_LIMIT_JOINS in accountLimit).
import { randomBytes } from 'node:crypto';
import type { BillingSource } from '#lib/billing.js';
import { ACCOUNT_HELD } from '#lib/server/accountLimit.js';
import { getDb, type Db } from '#lib/server/db.js';
import type { PlanConfig } from './config';

/** A subscription as its store last reported it. */
export type SubscriptionState = {
	source: BillingSource;
	/** The store's own id: Apple's original transaction id, Stripe's subscription id. */
	externalId: string;
	/** Stripe's customer, which its billing portal is opened for. */
	customerId?: string;
	planId: string;
	/** The plan's size; null for a plan this server no longer lists, whose recorded size stays. */
	maxBytes: number | null;
	periodEnd: number;
	entitledUntil: number;
	/** Unknown when the store's message does not say; the recorded answer stays. */
	renews?: boolean;
	/** When a web purchase was made. Kept from the first report. */
	startedAt?: number;
	/** When the store said so. An older report never replaces a newer one. */
	at: number;
};

export type HeldSubscription = {
	id: string;
	source: BillingSource;
	externalId: string;
	customerId: string | null;
	planId: string;
	maxBytes: number;
	periodEnd: number;
	entitledUntil: number;
	renews: boolean;
	/** When a web purchase was made; 0 for the App Store. */
	startedAt: number;
	/** The accounts it covers. */
	workspaces: number;
};

/**
 * `covered`; `full` when what the account holds does not fit in what the
 * subscription's other accounts leave; `kept` when the account holds another
 * subscription that is paid up for longer.
 */
export type CoverResult = 'covered' | 'full' | 'kept';

/**
 * Whether account ?1 fits under subscription ?2: it is there already, or is the
 * first, or the plan's size holds it along with the others. Accounts with a
 * limit of their own are not counted, as in ACCOUNT_SHARED.
 */
const FITS = `(
	NOT EXISTS (SELECT 1 FROM account_subscriptions
		WHERE subscription_id = ?2 AND account_id != ?1)
	OR EXISTS (SELECT 1 FROM account_subscriptions
		WHERE subscription_id = ?2 AND account_id = ?1)
	OR (
		SELECT COALESCE(SUM(${ACCOUNT_HELD}), 0) FROM accounts AS other
		LEFT JOIN account_history_usage AS older ON older.account_id = other.account_id
		WHERE (other.account_id = ?1 OR other.account_id IN (
				SELECT account_id FROM account_subscriptions WHERE subscription_id = ?2))
			AND NOT EXISTS (SELECT 1 FROM account_quotas AS own WHERE own.account_id = other.account_id)
	) <= (SELECT max_bytes FROM subscriptions WHERE subscription_id = ?2)
)`;

/** An abandoned checkout is forgotten after Stripe has closed its page. */
const CHECKOUT_TTL_MS = 2 * 24 * 60 * 60 * 1000;

const HELD_COLUMNS = `held.subscription_id AS id, held.source AS source,
	held.external_id AS externalId, held.customer_id AS customerId, held.plan_id AS planId,
	held.max_bytes AS maxBytes,
	held.period_end AS periodEnd, held.entitled_until AS entitledUntil, held.renews AS renews,
	held.started_at AS startedAt,
	(SELECT COUNT(*) FROM account_subscriptions AS covered
		WHERE covered.subscription_id = held.subscription_id) AS workspaces`;

function toHeld(row: unknown): HeldSubscription | null {
	if (!row) return null;
	const value = row as Record<string, string | number | null>;
	return {
		id: String(value.id),
		source: value.source as BillingSource,
		externalId: String(value.externalId),
		customerId: value.customerId == null ? null : String(value.customerId),
		planId: String(value.planId),
		maxBytes: Number(value.maxBytes),
		periodEnd: Number(value.periodEnd),
		entitledUntil: Number(value.entitledUntil),
		renews: Number(value.renews) === 1,
		startedAt: Number(value.startedAt),
		workspaces: Number(value.workspaces)
	};
}

export function subscriptionId(source: BillingSource, externalId: string): string {
	return `${source}:${externalId}`;
}

export class BillingStore {
	constructor(private readonly db: Db) {}

	/**
	 * Keep what a store reported, unless a newer report is already kept. A report
	 * that an earlier period was taken back (a refund of last month) does not end
	 * the period kept since. A subscription to a plan that is no longer listed
	 * keeps the plan and size it was sold with; one that was never recorded, to a
	 * plan this server does not list, is not recorded now.
	 */
	async record(state: SubscriptionState): Promise<string> {
		await this.db.ready;
		const id = subscriptionId(state.source, state.externalId);
		const renews = state.renews === undefined ? null : Number(state.renews);
		if (state.maxBytes === null) {
			await this.db.relay.execute({
				sql: `UPDATE subscriptions SET
						customer_id = COALESCE(?2, customer_id),
						period_end = ?3,
						entitled_until = ?4,
						renews = COALESCE(?5, renews),
						updated_at = ?6
					WHERE subscription_id = ?1
						AND ?6 >= updated_at
						AND NOT (?4 < ?3 AND ?3 < period_end)`,
				args: [id, state.customerId ?? null, state.periodEnd, state.entitledUntil, renews, state.at]
			});
			return id;
		}
		await this.db.relay.execute({
			sql: `INSERT INTO subscriptions(
					subscription_id, source, external_id, customer_id, plan_id, max_bytes,
					period_end, entitled_until, renews, updated_at, started_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, 1), ?, ?)
				ON CONFLICT(subscription_id) DO UPDATE SET
					customer_id = COALESCE(excluded.customer_id, subscriptions.customer_id),
					plan_id = excluded.plan_id,
					max_bytes = excluded.max_bytes,
					period_end = excluded.period_end,
					entitled_until = excluded.entitled_until,
					renews = COALESCE(?, subscriptions.renews),
					updated_at = excluded.updated_at
				WHERE excluded.updated_at >= subscriptions.updated_at
					AND NOT (
						excluded.entitled_until < excluded.period_end
						AND excluded.period_end < subscriptions.period_end
					)`,
			args: [
				id,
				state.source,
				state.externalId,
				state.customerId ?? null,
				state.planId,
				state.maxBytes,
				state.periodEnd,
				state.entitledUntil,
				renews,
				state.at,
				state.startedAt ?? 0,
				renews
			]
		});
		return id;
	}

	async find(id: string): Promise<HeldSubscription | null> {
		await this.db.ready;
		const result = await this.db.relay.execute({
			sql: `SELECT ${HELD_COLUMNS} FROM subscriptions AS held WHERE held.subscription_id = ?`,
			args: [id]
		});
		return toHeld(result.rows[0]);
	}

	/** The subscription that covers an account, paid up or not. */
	async subscriptionOf(accountId: string): Promise<HeldSubscription | null> {
		await this.db.ready;
		const result = await this.db.relay.execute({
			sql: `SELECT ${HELD_COLUMNS}
				FROM account_subscriptions AS cover
				JOIN subscriptions AS held ON held.subscription_id = cover.subscription_id
				WHERE cover.account_id = ?`,
			args: [accountId]
		});
		return toHeld(result.rows[0]);
	}

	/**
	 * Put an account under a subscription, which may cover any number: its size
	 * is one amount for all of them (ACCOUNT_SHARED). An account that holds more
	 * than the others leave is refused: it would give up its free allowance for
	 * no room at all, and could not leave again. An account already under another
	 * subscription moves, unless that one is paid up for at least as long.
	 */
	async cover(accountId: string, id: string, now = Date.now()): Promise<CoverResult> {
		await this.db.ready;
		await this.db.relay.execute({
			sql: `INSERT INTO account_subscriptions(account_id, subscription_id, attached_at)
				SELECT ?1, ?2, ?3
				WHERE EXISTS (SELECT 1 FROM accounts WHERE account_id = ?1)
					AND EXISTS (SELECT 1 FROM subscriptions WHERE subscription_id = ?2)
					AND ${FITS}
				ON CONFLICT(account_id) DO UPDATE SET
					subscription_id = excluded.subscription_id,
					attached_at = excluded.attached_at
				WHERE NOT EXISTS (
					SELECT 1 FROM subscriptions AS held
					WHERE held.subscription_id = account_subscriptions.subscription_id
						AND held.subscription_id != excluded.subscription_id
						AND held.entitled_until > ?3
						AND held.entitled_until >= (
							SELECT entitled_until FROM subscriptions
							WHERE subscription_id = excluded.subscription_id
						)
				)`,
			args: [accountId, id, now]
		});
		const held = await this.subscriptionOf(accountId);
		if (held?.id === id) return 'covered';
		const fits = await this.db.relay.execute({
			sql: `SELECT ${FITS} AS fits`,
			args: [accountId, id]
		});
		return Number(fits.rows[0]?.fits) === 1 ? 'kept' : 'full';
	}

	/** Whether a purchase covering this account was withdrawn from before. */
	async hasWithdrawn(accountId: string): Promise<boolean> {
		await this.db.ready;
		const result = await this.db.relay.execute({
			sql: 'SELECT 1 FROM billing_withdrawals WHERE account_id = ?',
			args: [accountId]
		});
		return result.rows.length > 0;
	}

	/** Remember, for every account under a subscription, that it was withdrawn from. */
	async noteWithdrawal(id: string, now = Date.now()): Promise<void> {
		await this.db.ready;
		await this.db.relay.execute({
			sql: `INSERT INTO billing_withdrawals(account_id, withdrawn_at)
				SELECT account_id, ?2 FROM account_subscriptions WHERE subscription_id = ?1
				ON CONFLICT(account_id) DO UPDATE SET withdrawn_at = excluded.withdrawn_at`,
			args: [id, now]
		});
	}

	/**
	 * Remember which account a web checkout is for, under a name that says nothing
	 * about it: the payment provider is told the name, never the account.
	 */
	async startCheckout(accountId: string, now = Date.now()): Promise<string> {
		await this.db.ready;
		const checkoutId = randomBytes(24).toString('base64url');
		await this.db.ops.execute({
			sql: 'DELETE FROM billing_checkouts WHERE created_at <= ?',
			args: [now - CHECKOUT_TTL_MS]
		});
		await this.db.ops.execute({
			sql: 'INSERT INTO billing_checkouts(checkout_id, account_id, created_at) VALUES (?, ?, ?)',
			args: [checkoutId, accountId, now]
		});
		return checkoutId;
	}

	/** The account a checkout was started for; null once it was used, or never was. */
	async checkoutAccount(checkoutId: string): Promise<string | null> {
		await this.db.ready;
		const result = await this.db.ops.execute({
			sql: 'SELECT account_id AS accountId FROM billing_checkouts WHERE checkout_id = ?',
			args: [checkoutId]
		});
		const row = result.rows[0] as unknown as { accountId: string } | undefined;
		return row ? String(row.accountId) : null;
	}

	/** Used: a later message about the same subscription covers nobody anew. */
	async finishCheckout(checkoutId: string): Promise<void> {
		await this.db.ready;
		await this.db.ops.execute({
			sql: 'DELETE FROM billing_checkouts WHERE checkout_id = ?',
			args: [checkoutId]
		});
	}

	/**
	 * Forget subscriptions whose period and storage both ended before `before`
	 * and that cover no workspace any more. One that was refunded is kept to the
	 * end of the period it was for, so the purchase cannot be handed in again.
	 */
	async pruneEnded(before: number): Promise<void> {
		await this.db.ready;
		await this.db.relay.execute({
			sql: `DELETE FROM subscriptions
				WHERE entitled_until < ?1
					AND period_end < ?1
					AND NOT EXISTS (
						SELECT 1 FROM account_subscriptions AS covered
						WHERE covered.subscription_id = subscriptions.subscription_id
					)`,
			args: [before]
		});
	}

	/** Give every subscription its plan's present size, after the operator changed one. */
	async alignPlans(plans: PlanConfig[]): Promise<void> {
		await this.db.ready;
		for (const plan of plans) {
			await this.db.relay.execute({
				sql: 'UPDATE subscriptions SET max_bytes = ? WHERE plan_id = ? AND max_bytes != ?',
				args: [plan.bytes, plan.id, plan.bytes]
			});
		}
	}
}

let singleton: BillingStore | undefined;

export function getBillingStore(): BillingStore {
	singleton ??= new BillingStore(getDb());
	return singleton;
}
