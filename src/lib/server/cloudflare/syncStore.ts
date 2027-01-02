import { SYNC_EVENTS_PROTOCOL } from '#lib/syncEventsProtocol.js';
import { parseHistoryVersions, parseMaxAccountBytes } from '#lib/server/operatorConfig.js';
import { PAID_ACCOUNTS } from '../accountLimit';
import type { SqlStatement } from './d1';
import { getDb, type Db } from './db';
import { cloudflareBindings } from './env';
import {
	MAX_CLIENT_SYNC_MUTATIONS_PER_REQUEST,
	MAX_DOWNLOAD_PAGE_BYTES,
	fitDownloadPage
} from '#lib/syncLimits.js';
import type { HistoryEnvelope, HistoryList } from '#lib/syncHistory.js';
import { deleteHistoryRows, deleteObjects, OLDER_VERSION, purgeDeletedRecords } from './history';
import type { OpaqueDelete, OpaqueUpload, SyncResult } from '../syncStore';
import {
	MAX_PUSH_DEVICES,
	MAX_WAKES_PER_ACCOUNT,
	SyncQuotaExceededError,
	SyncStoreBase,
	WAKE_CLAIM_ACCOUNT_LIMIT,
	WAKE_CLAIM_LEASE_MS,
	type DueWake,
	type PushDeviceInput,
	type ReminderWakeInput,
	type ReminderWakeReplacement
} from '../syncStoreBase';

export * from '../syncStoreBase';

/** How long an uncommitted upload may sit before the sweep treats it as abandoned.
 * Far longer than any request can live, so an in-flight upload is never reclaimed. */
export const PENDING_UPLOAD_GRACE_MS = 3_600_000;
/** Keeps D1 parameters and R2 subrequests safely inside Workers limits. */
export const MAX_SYNC_MUTATIONS_PER_REQUEST = MAX_CLIENT_SYNC_MUTATIONS_PER_REQUEST;

export class SyncStore extends SyncStoreBase<Db> {
	private readonly bindings = cloudflareBindings();

	constructor() {
		const bindings = cloudflareBindings();
		super(
			getDb(),
			parseMaxAccountBytes(bindings.SCRAPSCACHE_SYNC_MAX_ACCOUNT_BYTES),
			parseHistoryVersions(bindings.SCRAPSCACHE_HISTORY_VERSIONS)
		);
	}

	/**
	 * A record's retained encrypted versions, newest first, within one download
	 * page's byte budget: one D1 query, then an R2 read for each version that
	 * fits. The newest version always travels, however large.
	 */
	async listHistory(accountId: string, slot: string): Promise<HistoryList> {
		const candidates = (
			await this.db.relay.execute({
				sql: `SELECT history_id AS historyId, saved_at AS savedAt, id, r2_key AS r2Key,
					ciphertext_bytes AS bytes
				FROM envelope_history WHERE account_id = ? AND slot = ?
				ORDER BY history_id DESC LIMIT ?`,
				args: [accountId, slot, this.historyVersions]
			})
		).rows as Array<{
			historyId: number;
			savedAt: number;
			id: string;
			r2Key: string;
			bytes: number;
		}>;
		const { page: rows } = fitDownloadPage(
			candidates,
			candidates.length,
			MAX_DOWNLOAD_PAGE_BYTES,
			(row) => Number(row.bytes)
		);
		const versions = await Promise.all(
			rows.map(async (row) => {
				const object = await this.bindings.SCRAPSCACHE_ENVELOPES.get(row.r2Key);
				if (!object) throw new Error('Encrypted history object is missing');
				return {
					historyId: Number(row.historyId),
					savedAt: Number(row.savedAt),
					id: row.id,
					ciphertext: await object.text()
				};
			})
		);
		return { versions };
	}

	/** The first version of a record saved at or after `at`, else the live one. */
	async getEnvelopeAt(
		accountId: string,
		slot: string,
		at: number
	): Promise<HistoryEnvelope | null> {
		const historical = (
			await this.db.relay.execute({
				sql: `SELECT id, slot, r2_key AS r2Key FROM envelope_history
				WHERE account_id = ? AND slot = ? AND saved_at >= ?
				ORDER BY saved_at ASC, history_id ASC LIMIT 1`,
				args: [accountId, slot, at]
			})
		).rows[0] as { id: string; slot: string; r2Key: string } | undefined;
		const row =
			historical ??
			((
				await this.db.relay.execute({
					sql: 'SELECT id, slot, r2_key AS r2Key FROM envelopes WHERE account_id = ? AND slot = ?',
					args: [accountId, slot]
				})
			).rows[0] as { id: string; slot: string; r2Key: string } | undefined);
		if (!row) return null;
		const object = await this.bindings.SCRAPSCACHE_ENVELOPES.get(row.r2Key);
		if (!object) throw new Error('Encrypted envelope object is missing');
		return { id: row.id, slot: row.slot, ciphertext: await object.text() };
	}

	async sync(
		accountId: string,
		cursor: number,
		uploads: OpaqueUpload[],
		deletions: OpaqueDelete[],
		downloadLimit = 12,
		senderClientId?: string,
		defaultMaxAccountBytes = this.maxAccountBytes
	): Promise<
		SyncResult & {
			usage: {
				envelopeCount: number;
				ciphertextBytes: number;
				storageBytes: number;
				maxBytes: number;
			};
		}
	> {
		const stub = this.bindings.ACCOUNT_COORDINATOR.get(
			this.bindings.ACCOUNT_COORDINATOR.idFromName(accountId)
		);
		const response = await stub.fetch('https://coordinator/sync', {
			method: 'POST',
			body: JSON.stringify({
				accountId,
				cursor,
				uploads,
				deletions,
				downloadLimit,
				maxAccountBytes: defaultMaxAccountBytes,
				senderClientId
			})
		});
		if (response.status === 507) throw new SyncQuotaExceededError();
		if (!response.ok) throw new Error(`Account coordinator failed (${response.status})`);
		return response.json();
	}
	deleteAccount(accountId: string): Promise<boolean> {
		return this.requestDeletion(accountId);
	}
	/** With `staleBefore`, deletes the account only if it was last seen before then. */
	private async requestDeletion(accountId: string, staleBefore?: number): Promise<boolean> {
		const namespace = this.bindings.ACCOUNT_COORDINATOR;
		const response = await namespace
			.get(namespace.idFromName(accountId))
			.fetch('https://coordinator/delete', {
				method: 'POST',
				body: JSON.stringify({ accountId, staleBefore })
			});
		if (!response.ok) throw new Error(`Account coordinator failed (${response.status})`);
		return Boolean(((await response.json()) as { deleted?: unknown }).deleted);
	}
	async deleteInactiveAccounts(staleBefore: number): Promise<number> {
		const rows = (
			await this.db.relay.execute({
				// A paid-up account is kept however long it stays away.
				sql: `SELECT account_id AS accountId FROM accounts WHERE last_seen_at < ?
					AND account_id NOT IN (${PAID_ACCOUNTS})`,
				args: [staleBefore, Date.now()]
			})
		).rows;
		let deleted = 0;
		for (const row of rows)
			if (await this.requestDeletion(String(row.accountId), staleBefore)) deleted += 1;
		return deleted;
	}
	/**
	 * Daily storage upkeep. Deletes already remove a record, its versions and its objects right
	 * after they commit; this finishes any a cut-short request left, enforces the version window
	 * everywhere (it may have been lowered), recounts history usage, and reclaims uploads that
	 * reserved an object but never committed. All of these are invisible to account quota, so
	 * nothing else would ever notice they were still being paid for.
	 */
	async reclaimStorage(now = Date.now()): Promise<number> {
		const deleted = await purgeDeletedRecords(this.bindings);
		const beyondWindow = (
			await this.db.relay.execute({
				sql: `SELECT historyId FROM (
					SELECT history_id AS historyId, ROW_NUMBER() OVER (
						PARTITION BY account_id, slot ORDER BY history_id DESC
					) AS position
					FROM envelope_history
				) WHERE position > ?`,
				args: [this.historyVersions]
			})
		).rows as Array<{ historyId: number }>;
		await deleteHistoryRows(this.bindings, beyondWindow);
		// The coordinator updates history usage after its write batch, so a request cut short
		// can leave the count off; recount it from the rows.
		await this.db.relay.batch([
			{ sql: 'DELETE FROM account_history_usage', args: [] },
			{
				sql: `INSERT INTO account_history_usage(account_id, versions, bytes)
				SELECT account_id, COUNT(*), SUM(ciphertext_bytes) FROM envelope_history AS history
				WHERE ${OLDER_VERSION} GROUP BY account_id`,
				args: []
			}
		]);
		return deleted + beyondWindow.length + (await this.purgeAbandonedUploads(now));
	}

	/** Drop uncommitted uploads and the objects they reserved. An id that reached
	 * `envelopes` is live: its row is only stale bookkeeping, so keep the object. */
	private async purgeAbandonedUploads(now: number): Promise<number> {
		const rows = (
			await this.db.relay.execute({
				sql: `SELECT p.account_id AS accountId,p.id AS id,p.r2_key AS r2Key
					FROM pending_envelopes p
					LEFT JOIN envelopes e ON e.account_id=p.account_id AND e.id=p.id
					WHERE p.created_at <= ? AND e.id IS NULL`,
				args: [now - PENDING_UPLOAD_GRACE_MS]
			})
		).rows;
		const cutoff = now - PENDING_UPLOAD_GRACE_MS;
		// Objects first: a run cut short leaves the rows that name them for the next one.
		// A retry never reuses a reserved key, so none of these can be live by now.
		await deleteObjects(
			this.bindings.SCRAPSCACHE_ENVELOPES,
			rows.map((r) => String(r.r2Key))
		);
		await this.db.relay.execute({
			sql: `DELETE FROM pending_envelopes WHERE created_at <= ? AND EXISTS (
				SELECT 1 FROM envelopes e
				WHERE e.account_id=pending_envelopes.account_id AND e.id=pending_envelopes.id
			)`,
			args: [cutoff]
		});
		let removed = 0;
		// In chunks: a deletion cut short leaves a row for every object the account had.
		for (let index = 0; index < rows.length; index += 100) {
			// Matched on the key and age that were read: a retry that re-reserved this
			// upload in the meantime owns a new row, which must survive.
			const results = await this.db.relay.batch(
				rows.slice(index, index + 100).map((r) => ({
					sql: 'DELETE FROM pending_envelopes WHERE account_id=? AND id=? AND r2_key=? AND created_at <= ?',
					args: [String(r.accountId), String(r.id), String(r.r2Key), cutoff]
				}))
			);
			removed += results.filter((row) => row.rowsAffected === 1).length;
		}
		return removed;
	}
	/**
	 * Register one account-scoped push address: a browser's endpoint, or an iPhone
	 * app's with `shows`, the wakes it shows by itself. Those replace the ones it named
	 * before, in the same batch that makes it a device, so the relay never sends it one
	 * of them; nor anything already due, which its open app shows.
	 */
	async savePushDevice(d: PushDeviceInput, shows?: { held: string[]; now: number }): Promise<void> {
		const holds: SqlStatement[] = shows
			? [
					// This device's earlier holds, and those of devices the account no longer has.
					{
						sql: 'DELETE FROM reminder_wake_holds WHERE account_id=?1 AND (device_id=?2 OR device_id NOT IN (SELECT device_id FROM reminder_push_devices WHERE account_id=?1))',
						args: [d.accountId, d.deviceId]
					},
					{
						sql: 'INSERT OR IGNORE INTO reminder_wake_holds(account_id,device_id,wake_id) SELECT ?1,?2,value FROM json_each(?3)',
						args: [d.accountId, d.deviceId, JSON.stringify(shows.held)]
					},
					{
						sql: 'INSERT INTO reminder_wake_deliveries(account_id,device_id,wake_id,claimed_at,delivered_at) SELECT ?1,?2,wake_id,?3,?3 FROM reminder_wakes WHERE account_id=?1 AND fire_at<=?3 ON CONFLICT(account_id,device_id,wake_id) DO UPDATE SET delivered_at=COALESCE(reminder_wake_deliveries.delivered_at,excluded.delivered_at)',
						args: [d.accountId, d.deviceId, shows.now]
					}
				]
			: [];
		// Push endpoints are unguessable browser capability URLs; move ownership silently so re-registration neither fails on UNIQUE(endpoint) nor reveals prior registration.
		await this.db.ops.batch([
			{
				sql: 'DELETE FROM reminder_push_devices WHERE endpoint=? AND (account_id!=? OR device_id!=?)',
				args: [d.endpoint, d.accountId, d.deviceId]
			},
			{
				sql: 'INSERT INTO reminder_push_devices(account_id,device_id,endpoint,p256dh,auth,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,device_id) DO UPDATE SET endpoint=excluded.endpoint,p256dh=excluded.p256dh,auth=excluded.auth,updated_at=excluded.updated_at',
				args: [d.accountId, d.deviceId, d.endpoint, d.p256dh, d.auth, Date.now()]
			},
			{
				sql: 'DELETE FROM reminder_push_devices WHERE account_id=? AND device_id IN (SELECT device_id FROM reminder_push_devices WHERE account_id=? ORDER BY updated_at DESC LIMIT -1 OFFSET ?)',
				args: [d.accountId, d.accountId, MAX_PUSH_DEVICES]
			},
			...holds
		]);
		await this.touchAccount(d.accountId);
	}
	/**
	 * Make the account's wakes match `wakes`, writing only the rows that differ. A lower
	 * revision is refused and an equal one changes nothing, so a stale device cannot
	 * replace newer wakes; a higher one with the same wakes only records the revision.
	 * `schedule` says whether delivery has to be re-armed: the wakes changed, or an earlier
	 * change was never handed to the scheduler.
	 */
	async replaceReminderWakes(
		accountId: string,
		wakes: ReminderWakeInput[],
		revision: number
	): Promise<ReminderWakeReplacement> {
		if (!(await this.getAuthCredential(accountId))) return { accepted: false, schedule: false };
		const next = wakes.slice(0, MAX_WAKES_PER_ACCOUNT);
		const [state, current] = await this.db.ops.batch([
			{
				sql: `SELECT
					(SELECT revision FROM reminder_wake_revisions WHERE account_id = ?1) AS revision,
					(SELECT revision FROM reminder_wakes_unscheduled WHERE account_id = ?1) AS unscheduled`,
				args: [accountId]
			},
			{
				sql: 'SELECT wake_id AS id, fire_at AS fireAt FROM reminder_wakes WHERE account_id=?',
				args: [accountId]
			}
		]);
		const stored = state.rows[0] as { revision: number | null; unscheduled: number | null };
		const unscheduled = stored.unscheduled !== null;
		if (stored.revision !== null) {
			if (revision < Number(stored.revision)) return { accepted: false, schedule: false };
			if (revision === Number(stored.revision)) return { accepted: true, schedule: unscheduled };
		}
		const before = new Map(current.rows.map((row) => [String(row.id), Number(row.fireAt)]));
		const changed =
			before.size !== next.length || next.some((wake) => before.get(wake.id) !== wake.fireAt);
		const list = JSON.stringify(next.map((wake) => [wake.id, wake.fireAt]));
		// Every write below holds only while this request's revision is the stored one, so
		// a newer snapshot that lands first is never overwritten. Rows are matched against
		// the list itself, not the read above, so a snapshot written in between is
		// corrected rather than added to.
		const owned = '(SELECT revision FROM reminder_wake_revisions WHERE account_id = ?1) = ?3';
		const args = [accountId, list, revision];
		const statements: SqlStatement[] = [
			{
				sql: `INSERT INTO reminder_wake_revisions(account_id, revision) VALUES (?, ?)
				ON CONFLICT(account_id) DO UPDATE SET revision = excluded.revision
				WHERE excluded.revision > reminder_wake_revisions.revision`,
				args: [accountId, revision]
			},
			{
				sql: `DELETE FROM reminder_wakes WHERE account_id = ?1 AND ${owned}
				AND wake_id NOT IN (SELECT value ->> 0 FROM json_each(?2))`,
				args
			},
			{
				sql: `INSERT INTO reminder_wakes(account_id, wake_id, fire_at)
				SELECT ?1, value ->> 0, value ->> 1 FROM json_each(?2) WHERE ${owned}
				ON CONFLICT(account_id, wake_id) DO UPDATE SET fire_at = excluded.fire_at
				WHERE reminder_wakes.fire_at != excluded.fire_at`,
				args
			}
		];
		if (changed)
			statements.push({
				sql: `INSERT INTO reminder_wakes_unscheduled(account_id, revision)
				SELECT ?1, ?3 WHERE ${owned}
				ON CONFLICT(account_id) DO UPDATE SET revision = excluded.revision`,
				args
			});
		const results = await this.db.ops.batch(statements);
		const written = results[1].rowsAffected + results[2].rowsAffected;
		await this.touchAccount(accountId);
		return { accepted: true, schedule: changed || written > 0 || unscheduled };
	}
	/** Claim wakes due by `now`, of one account when `accountId` is given. */
	async claimDueWakes(now: number, limit = 100, accountId?: string): Promise<DueWake[]> {
		const rows = (
			await this.db.ops.execute({
				sql: 'SELECT accountId,deviceId,wakeId,fireAt,endpoint,p256dh,auth FROM (SELECT d.account_id accountId,d.device_id deviceId,w.wake_id wakeId,w.fire_at fireAt,d.endpoint,d.p256dh,d.auth,ROW_NUMBER() OVER (PARTITION BY w.account_id ORDER BY w.fire_at,w.wake_id,d.device_id) accountRank FROM reminder_wakes w JOIN reminder_push_devices d ON d.account_id=w.account_id LEFT JOIN reminder_wake_deliveries x ON x.account_id=d.account_id AND x.device_id=d.device_id AND x.wake_id=w.wake_id LEFT JOIN reminder_wake_holds h ON h.account_id=d.account_id AND h.device_id=d.device_id AND h.wake_id=w.wake_id WHERE w.fire_at<=? AND h.wake_id IS NULL AND x.delivered_at IS NULL AND (x.claimed_at IS NULL OR x.claimed_at<=?) AND (? IS NULL OR w.account_id=?)) WHERE accountRank<=? ORDER BY fireAt,wakeId,deviceId LIMIT ?',
				args: [
					now,
					now - WAKE_CLAIM_LEASE_MS,
					accountId ?? null,
					accountId ?? null,
					WAKE_CLAIM_ACCOUNT_LIMIT,
					limit
				]
			})
		).rows as unknown as DueWake[];
		// The rows were read a moment ago, outside this batch: a wake a phone took as
		// delivered since (it registered with its app open) stays delivered.
		await this.db.ops.batch(
			rows.map((r) => ({
				sql: 'INSERT INTO reminder_wake_deliveries(account_id,device_id,wake_id,claimed_at,delivered_at) VALUES(?,?,?,?,NULL) ON CONFLICT(account_id,device_id,wake_id) DO UPDATE SET claimed_at=excluded.claimed_at WHERE reminder_wake_deliveries.delivered_at IS NULL',
				args: [r.accountId, r.deviceId, r.wakeId, now]
			}))
		);
		return rows;
	}
	/** Workers serve live changes over a hibernating WebSocket only; see `createEventSocket`. */
	async createEventStream(
		_accountId: string,
		_expiresAt: number,
		_signal?: AbortSignal,
		_clientId?: string
	): Promise<Response> {
		return Response.json(
			{ error: 'Live changes use a WebSocket here' },
			{ status: 426, headers: { upgrade: 'websocket' } }
		);
	}

	/**
	 * Hand an authenticated WebSocket upgrade to the account's coordinator, which
	 * holds it with the Hibernation API. The socket closes when `expiresAt` passes.
	 */
	async createEventSocket(
		accountId: string,
		expiresAt: number,
		clientId?: string
	): Promise<Response> {
		const stub = this.bindings.ACCOUNT_COORDINATOR.get(
			this.bindings.ACCOUNT_COORDINATOR.idFromName(accountId)
		);
		const url = new URL('https://coordinator/socket');
		url.searchParams.set('expiresAt', String(expiresAt));
		if (clientId) url.searchParams.set('clientId', clientId);
		const res = await stub.fetch(url.toString(), { headers: { upgrade: 'websocket' } });
		if (res.status !== 101 || !res.webSocket) {
			return new Response(res.body as unknown as BodyInit | null, {
				status: res.status,
				headers: new Headers(res.headers as unknown as HeadersInit)
			});
		}
		// Only our own protocol is echoed: the token offered beside it stays unanswered.
		return new Response(null, {
			status: 101,
			webSocket: res.webSocket,
			headers: { 'sec-websocket-protocol': SYNC_EVENTS_PROTOCOL }
		} as ResponseInit);
	}

	async isReady(): Promise<boolean> {
		try {
			await this.db.relay.execute('SELECT 1');
			return true;
		} catch (error) {
			console.error(
				JSON.stringify({
					level: 'error',
					event: 'cloudflare_storage_not_ready',
					message: error instanceof Error ? error.message : 'D1 readiness check failed'
				})
			);
			return false;
		}
	}
}

let singleton: SyncStore | undefined;
export function getSyncStore(): SyncStore {
	return (singleton ??= new SyncStore());
}
