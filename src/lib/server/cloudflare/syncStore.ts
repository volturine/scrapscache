import { SYNC_EVENTS_PROTOCOL } from '#lib/syncEventsProtocol.js';
import {
	ACCOUNT_SEEN_INTERVAL_MS,
	ACTIVITY_WINDOWS_DAYS,
	DEFAULT_SYNC_PER_MINUTE,
	parseHistoryVersions,
	parseMaxAccountBytes
} from '#lib/server/operatorConfig.js';
import { batch, execute, type SqlStatement } from './d1';
import { cloudflareBindings } from './env';
import {
	MAX_CLIENT_SYNC_MUTATIONS_PER_REQUEST,
	MAX_DOWNLOAD_PAGE_BYTES,
	fitDownloadPage
} from '#lib/syncLimits.js';
import type { HistoryEnvelope, HistoryList } from '#lib/syncHistory.js';
import { deleteHistoryRows, deleteObjects, OLDER_VERSION, purgeDeletedRecords } from './history';

export type EncryptedEnvelope = { seq: number; id: string; ciphertext: string; slot: string };
export type OpaqueUpload = Omit<EncryptedEnvelope, 'seq'> & {
	expectedId?: string | null;
	/** The upload continues the version it replaces, which then leaves the history. */
	continues?: boolean;
};
export type OpaqueDelete = { id: string; slot: string };
export type SyncResult = {
	cursor: number;
	envelopes: EncryptedEnvelope[];
	conflicts: EncryptedEnvelope[];
	hasMore: boolean;
	reset: boolean;
	writesAccepted: boolean;
};
export type SyncQuotas = { maxAccountBytes: number };
export type AccountByteQuota = { maxBytes: number; overridden: boolean };
export type OperatorUsage = {
	accounts: number;
	envelopeCount: number;
	ciphertextBytes: number;
	storageBytes: number;
	activeByWindowDays: Record<string, number>;
	staleAccounts: number;
};
export type PushDeviceInput = {
	deviceId: string;
	endpoint: string;
	p256dh: string;
	auth: string;
	accountId: string;
};
export type ReminderWakeInput = { id: string; fireAt: number };
/** Refused as stale, or accepted; and whether delivery must be (re-)armed for it. */
export type ReminderWakeReplacement = { accepted: boolean; schedule: boolean };
export type DueWake = PushDeviceInput & { wakeId: string; fireAt: number };

export type AccountSummary = {
	accountId: string;
	envelopeCount: number;
	ciphertextBytes: number;
	storageBytes: number;
	lastSeenAt: number;
	maxBytes: number;
	maxBytesOverridden: boolean;
	syncPerMinute: number;
	syncPerMinuteOverridden: boolean;
};

export type AccountPage = { total: number; accounts: AccountSummary[] };

export const ENVELOPE_STORAGE_OVERHEAD_BYTES = 512;
const MAX_PUSH_DEVICES = 32;
export const MAX_WAKES_PER_ACCOUNT = 1_000;
export const WAKE_RETAIN_MS = 86_400_000;
export const WAKE_CLAIM_LEASE_MS = 60_000;
/** Wakes claimed per account per round; see the Node store. */
export const WAKE_CLAIM_ACCOUNT_LIMIT = MAX_PUSH_DEVICES;
/** How long an uncommitted upload may sit before the sweep treats it as abandoned.
 * Far longer than any request can live, so an in-flight upload is never reclaimed. */
export const PENDING_UPLOAD_GRACE_MS = 3_600_000;
/** Keeps D1 parameters and R2 subrequests safely inside Workers limits. */
export const MAX_SYNC_MUTATIONS_PER_REQUEST = MAX_CLIENT_SYNC_MUTATIONS_PER_REQUEST;

export class SyncQuotaExceededError extends Error {
	constructor() {
		super('Sync account storage quota exceeded');
		this.name = 'SyncQuotaExceededError';
	}
}

export class SyncStore {
	private readonly bindings = cloudflareBindings();
	private readonly maxAccountBytes = parseMaxAccountBytes(
		this.bindings.SCRAPSCACHE_SYNC_MAX_ACCOUNT_BYTES
	);
	private readonly historyVersions = parseHistoryVersions(
		this.bindings.SCRAPSCACHE_HISTORY_VERSIONS
	);
	private get db() {
		return this.bindings.SCRAPSCACHE_DB;
	}

	/**
	 * A record's retained encrypted versions, newest first, within one download
	 * page's byte budget: one D1 query, then an R2 read for each version that
	 * fits. The newest version always travels, however large.
	 */
	async listHistory(accountId: string, slot: string): Promise<HistoryList> {
		const candidates = (
			await execute(this.db, {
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
			await execute(this.db, {
				sql: `SELECT id, slot, r2_key AS r2Key FROM envelope_history
				WHERE account_id = ? AND slot = ? AND saved_at >= ?
				ORDER BY saved_at ASC, history_id ASC LIMIT 1`,
				args: [accountId, slot, at]
			})
		).rows[0] as { id: string; slot: string; r2Key: string } | undefined;
		const row =
			historical ??
			((
				await execute(this.db, {
					sql: 'SELECT id, slot, r2_key AS r2Key FROM envelopes WHERE account_id = ? AND slot = ?',
					args: [accountId, slot]
				})
			).rows[0] as { id: string; slot: string; r2Key: string } | undefined);
		if (!row) return null;
		const object = await this.bindings.SCRAPSCACHE_ENVELOPES.get(row.r2Key);
		if (!object) throw new Error('Encrypted envelope object is missing');
		return { id: row.id, slot: row.slot, ciphertext: await object.text() };
	}

	async getAuthCredential(accountId: string): Promise<string | null> {
		const row = (
			await execute(this.db, {
				sql: 'SELECT credential_hash AS credentialHash FROM accounts WHERE account_id = ?',
				args: [accountId]
			})
		).rows[0];
		return row ? String(row.credentialHash) : null;
	}
	async createAccount(
		accountId: string,
		authPublicKey: string,
		updatedAt = Date.now()
	): Promise<boolean> {
		return (
			(
				await execute(this.db, {
					sql: `INSERT OR IGNORE INTO accounts(account_id, credential_hash, updated_at, last_seen_at)
						SELECT ?, ?, ?, ?
						WHERE NOT EXISTS (SELECT 1 FROM retired_accounts WHERE account_id = ?)`,
					args: [accountId, authPublicKey, updatedAt, updatedAt, accountId]
				})
			).rowsAffected === 1
		);
	}
	/** Refuse this account id from now on. Recorded before the account is deleted,
	 * so no registration can slip in between the two. */
	async retireAccount(accountId: string, now = Date.now()): Promise<void> {
		await execute(this.db, {
			sql: 'INSERT OR IGNORE INTO retired_accounts(account_id, retired_at) VALUES (?, ?)',
			args: [accountId, now]
		});
	}
	async isAccountRetired(accountId: string): Promise<boolean> {
		return (
			(
				await execute(this.db, {
					sql: 'SELECT 1 AS retired FROM retired_accounts WHERE account_id = ?',
					args: [accountId]
				})
			).rows.length > 0
		);
	}
	async getAccountByteQuota(
		accountId: string,
		defaultMaxAccountBytes = this.maxAccountBytes
	): Promise<AccountByteQuota | null> {
		const row = (
			await execute(this.db, {
				sql: 'SELECT q.max_bytes AS maxBytes FROM accounts a LEFT JOIN account_quotas q USING(account_id) WHERE a.account_id = ?',
				args: [accountId]
			})
		).rows[0];
		if (!row) return null;
		return {
			maxBytes: row.maxBytes == null ? defaultMaxAccountBytes : Number(row.maxBytes),
			overridden: row.maxBytes != null
		};
	}
	async setAccountByteQuota(accountId: string, maxBytes: number): Promise<boolean> {
		if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)
			throw new RangeError('Account byte quota must be a positive safe integer');
		return (
			(
				await execute(this.db, {
					sql: 'INSERT INTO account_quotas(account_id,max_bytes) SELECT account_id,? FROM accounts WHERE account_id=? ON CONFLICT(account_id) DO UPDATE SET max_bytes=excluded.max_bytes',
					args: [maxBytes, accountId]
				})
			).rowsAffected === 1
		);
	}
	async clearAccountByteQuota(accountId: string): Promise<boolean> {
		if (!(await this.getAuthCredential(accountId))) return false;
		await execute(this.db, {
			sql: 'DELETE FROM account_quotas WHERE account_id=?',
			args: [accountId]
		});
		return true;
	}
	/** One page of accounts with their effective limits, largest first, so the
	 * operator view opens on whatever is consuming the most. */
	async listAccounts(
		options: {
			limit?: number;
			offset?: number;
			search?: string;
			/** Exactly this account, where `search` is a prefix match. */
			accountId?: string;
			defaultMaxAccountBytes?: number;
			defaultSyncPerMinute?: number;
		} = {}
	): Promise<AccountPage> {
		const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50), 1), 200);
		const offset = Math.max(Math.trunc(options.offset ?? 0), 0);
		const search = (options.search ?? '').trim();
		const where = options.accountId
			? 'WHERE a.account_id = ?'
			: search
				? "WHERE a.account_id LIKE ? ESCAPE '\\'"
				: '';
		const filter = options.accountId
			? [options.accountId]
			: search
				? [`${search.replace(/[\\%_]/g, '\\$&')}%`]
				: [];
		const total = (
			await execute(this.db, {
				sql: `SELECT COUNT(*) AS total FROM accounts a ${where}`,
				args: filter
			})
		).rows[0] as { total: number };
		const rows = (
			await execute(this.db, {
				sql: `SELECT a.account_id AS accountId, a.envelope_count AS envelopeCount,
						a.ciphertext_bytes AS ciphertextBytes, a.last_seen_at AS lastSeenAt,
						q.max_bytes AS maxBytes, r.sync_per_minute AS syncPerMinute,
						h.versions AS historyVersions, h.bytes AS historyBytes
					FROM accounts a
					LEFT JOIN account_quotas q ON q.account_id = a.account_id
					LEFT JOIN account_rate_limits r ON r.account_id = a.account_id
					LEFT JOIN account_history_usage h ON h.account_id = a.account_id
					${where}
					ORDER BY a.ciphertext_bytes DESC, a.account_id ASC
					LIMIT ? OFFSET ?`,
				args: [...filter, limit, offset]
			})
		).rows;
		return {
			total: Number(total.total),
			accounts: rows.map((row) =>
				this.toSummary(
					row,
					options.defaultMaxAccountBytes ?? this.maxAccountBytes,
					options.defaultSyncPerMinute ?? DEFAULT_SYNC_PER_MINUTE
				)
			)
		};
	}

	private toSummary(
		row: Record<string, unknown>,
		defaultMaxAccountBytes: number,
		defaultSyncPerMinute: number
	): AccountSummary {
		const envelopeCount = Number(row.envelopeCount ?? 0);
		const ciphertextBytes = Number(row.ciphertextBytes ?? 0);
		return {
			accountId: String(row.accountId),
			envelopeCount,
			ciphertextBytes,
			storageBytes:
				ciphertextBytes +
				envelopeCount * ENVELOPE_STORAGE_OVERHEAD_BYTES +
				Number(row.historyBytes ?? 0) +
				Number(row.historyVersions ?? 0) * ENVELOPE_STORAGE_OVERHEAD_BYTES,
			lastSeenAt: Number(row.lastSeenAt ?? 0),
			maxBytes: row.maxBytes == null ? defaultMaxAccountBytes : Number(row.maxBytes),
			maxBytesOverridden: row.maxBytes != null,
			syncPerMinute: row.syncPerMinute == null ? defaultSyncPerMinute : Number(row.syncPerMinute),
			syncPerMinuteOverridden: row.syncPerMinute != null
		};
	}

	/** Null when this account runs on the shared default. */
	async accountRateLimit(accountId: string): Promise<number | null> {
		const row = (
			await execute(this.db, {
				sql: 'SELECT sync_per_minute AS syncPerMinute FROM account_rate_limits WHERE account_id = ?',
				args: [accountId]
			})
		).rows[0];
		return row ? Number(row.syncPerMinute) : null;
	}

	async setAccountRateLimit(accountId: string, syncPerMinute: number): Promise<boolean> {
		if (!Number.isSafeInteger(syncPerMinute) || syncPerMinute <= 0) {
			throw new RangeError('Sync rate limit must be a positive safe integer');
		}
		return (
			(
				await execute(this.db, {
					sql: `INSERT INTO account_rate_limits(account_id, sync_per_minute, updated_at)
						SELECT account_id, ?, ? FROM accounts WHERE account_id = ?
						ON CONFLICT(account_id) DO UPDATE SET
							sync_per_minute = excluded.sync_per_minute, updated_at = excluded.updated_at`,
					args: [syncPerMinute, Date.now(), accountId]
				})
			).rowsAffected === 1
		);
	}

	async clearAccountRateLimit(accountId: string): Promise<boolean> {
		if (!(await this.getAuthCredential(accountId))) return false;
		await execute(this.db, {
			sql: 'DELETE FROM account_rate_limits WHERE account_id = ?',
			args: [accountId]
		});
		return true;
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
	/** Kept to the hour: a touch inside it matches no row, so it writes nothing. */
	async touchAccount(accountId: string, now = Date.now()): Promise<void> {
		await execute(this.db, {
			sql: 'UPDATE accounts SET last_seen_at=? WHERE account_id=? AND last_seen_at<=?',
			args: [now, accountId, now - ACCOUNT_SEEN_INTERVAL_MS]
		});
	}
	getQuotas(maxAccountBytes = this.maxAccountBytes): SyncQuotas {
		return { maxAccountBytes };
	}
	async operatorUsage(
		options: { now?: number; staleBefore?: number | null } = {}
	): Promise<OperatorUsage> {
		const now = options.now ?? Date.now(),
			stale = options.staleBefore ?? null;
		const selects = ACTIVITY_WINDOWS_DAYS.map(
			(_, i) => `COALESCE(SUM(CASE WHEN last_seen_at >= ? THEN 1 ELSE 0 END),0) AS active_${i}`
		).join(',');
		const row = (
			await execute(this.db, {
				sql: `SELECT COUNT(*) accounts,COALESCE(SUM(envelope_count),0) envelopeCount,COALESCE(SUM(ciphertext_bytes),0) ciphertextBytes,(SELECT COALESCE(SUM(bytes + versions * ${ENVELOPE_STORAGE_OVERHEAD_BYTES}),0) FROM account_history_usage) historyStorageBytes,${selects},COALESCE(SUM(CASE WHEN last_seen_at < ? THEN 1 ELSE 0 END),0) staleAccounts FROM accounts`,
				args: [...ACTIVITY_WINDOWS_DAYS.map((d) => now - d * 86_400_000), stale ?? 0]
			})
		).rows[0]!;
		const activeByWindowDays = Object.fromEntries(
			ACTIVITY_WINDOWS_DAYS.map((d, i) => [String(d), Number(row[`active_${i}`])])
		);
		const envelopeCount = Number(row.envelopeCount),
			ciphertextBytes = Number(row.ciphertextBytes);
		return {
			accounts: Number(row.accounts),
			envelopeCount,
			ciphertextBytes,
			storageBytes:
				ciphertextBytes +
				envelopeCount * ENVELOPE_STORAGE_OVERHEAD_BYTES +
				Number(row.historyStorageBytes),
			activeByWindowDays,
			staleAccounts: stale == null ? 0 : Number(row.staleAccounts)
		};
	}
	async deleteInactiveAccounts(staleBefore: number): Promise<number> {
		const rows = (
			await execute(this.db, {
				sql: 'SELECT account_id AS accountId FROM accounts WHERE last_seen_at < ?',
				args: [staleBefore]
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
			await execute(this.db, {
				sql: `SELECT historyId, r2Key FROM (
					SELECT history_id AS historyId, r2_key AS r2Key, ROW_NUMBER() OVER (
						PARTITION BY account_id, slot ORDER BY history_id DESC
					) AS position
					FROM envelope_history
				) WHERE position > ?`,
				args: [this.historyVersions]
			})
		).rows as Array<{ historyId: number; r2Key: string }>;
		await deleteHistoryRows(this.bindings, beyondWindow);
		// The coordinator updates history usage after its write batch, so a request cut short
		// can leave the count off; recount it from the rows.
		await batch(this.db, [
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
			await execute(this.db, {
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
		await execute(this.db, {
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
			const results = await batch(
				this.db,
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
		await batch(this.db, [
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
		revision?: number
	): Promise<ReminderWakeReplacement> {
		if (!(await this.getAuthCredential(accountId))) return { accepted: false, schedule: false };
		const next = wakes.slice(0, MAX_WAKES_PER_ACCOUNT);
		const [state, current] = await batch(this.db, [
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
		if (revision !== undefined && stored.revision !== null) {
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
		const owned =
			revision === undefined
				? '1'
				: '(SELECT revision FROM reminder_wake_revisions WHERE account_id = ?1) = ?3';
		const statements: SqlStatement[] = [];
		if (revision !== undefined)
			statements.push({
				sql: `INSERT INTO reminder_wake_revisions(account_id, revision) VALUES (?, ?)
				ON CONFLICT(account_id) DO UPDATE SET revision = excluded.revision
				WHERE excluded.revision > reminder_wake_revisions.revision`,
				args: [accountId, revision]
			});
		const args = revision === undefined ? [accountId, list] : [accountId, list, revision];
		statements.push(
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
		);
		if (changed)
			statements.push({
				sql: `INSERT INTO reminder_wakes_unscheduled(account_id, revision)
				SELECT ?1, ?3 WHERE ${owned}
				ON CONFLICT(account_id) DO UPDATE SET revision = excluded.revision`,
				args: [accountId, list, revision ?? 0]
			});
		const results = await batch(this.db, statements);
		const offset = revision === undefined ? 0 : 1;
		const written = results[offset].rowsAffected + results[offset + 1].rowsAffected;
		await this.touchAccount(accountId);
		return { accepted: true, schedule: changed || written > 0 || unscheduled };
	}
	/** Delivery was armed for every wake change up to `revision`. */
	async markReminderWakesScheduled(accountId: string, revision: number): Promise<void> {
		await execute(this.db, {
			sql: 'DELETE FROM reminder_wakes_unscheduled WHERE account_id=? AND revision<=?',
			args: [accountId, revision]
		});
	}
	async getReminderWakes(
		accountId: string
	): Promise<{ revision: number | null; wakes: ReminderWakeInput[] }> {
		if (!(await this.getAuthCredential(accountId))) return { revision: null, wakes: [] };
		const revisionRow = (
			await execute(this.db, {
				sql: 'SELECT revision FROM reminder_wake_revisions WHERE account_id=?',
				args: [accountId]
			})
		).rows[0];
		const wakeRows = (
			await execute(this.db, {
				sql: 'SELECT wake_id AS id, fire_at AS fireAt FROM reminder_wakes WHERE account_id=? ORDER BY fire_at ASC, wake_id ASC',
				args: [accountId]
			})
		).rows as unknown as ReminderWakeInput[];
		return {
			revision: revisionRow?.revision != null ? Number(revisionRow.revision) : null,
			wakes: wakeRows.map((row) => ({ id: String(row.id), fireAt: Number(row.fireAt) }))
		};
	}
	/** Claim wakes due by `now`, of one account when `accountId` is given. */
	async claimDueWakes(now: number, limit = 100, accountId?: string): Promise<DueWake[]> {
		const rows = (
			await execute(this.db, {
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
		await batch(
			this.db,
			rows.map((r) => ({
				sql: 'INSERT INTO reminder_wake_deliveries(account_id,device_id,wake_id,claimed_at,delivered_at) VALUES(?,?,?,?,NULL) ON CONFLICT(account_id,device_id,wake_id) DO UPDATE SET claimed_at=excluded.claimed_at WHERE reminder_wake_deliveries.delivered_at IS NULL',
				args: [r.accountId, r.deviceId, r.wakeId, now]
			}))
		);
		return rows;
	}
	/**
	 * Whether a claimed wake is still this device's to be sent. Since the claim the
	 * device may have gone or changed its address, or a phone may have taken the
	 * wake as one it shows itself.
	 */
	async isWakeOwed(w: DueWake): Promise<boolean> {
		const result = await execute(this.db, {
			sql: 'SELECT 1 AS owed FROM reminder_push_devices d WHERE d.account_id=?1 AND d.device_id=?2 AND d.endpoint=?4 AND EXISTS (SELECT 1 FROM reminder_wakes w WHERE w.account_id=?1 AND w.wake_id=?3) AND NOT EXISTS (SELECT 1 FROM reminder_wake_holds h WHERE h.account_id=?1 AND h.device_id=?2 AND h.wake_id=?3) AND NOT EXISTS (SELECT 1 FROM reminder_wake_deliveries x WHERE x.account_id=?1 AND x.device_id=?2 AND x.wake_id=?3 AND x.delivered_at IS NOT NULL)',
			args: [w.accountId, w.deviceId, w.wakeId, w.endpoint]
		});
		return result.rows.length > 0;
	}
	/** Next undelivered wake, including overdue wakes and claims awaiting their lease. */
	async nextWakeAt(now: number, accountId?: string): Promise<number | null> {
		const row = (
			await execute(this.db, {
				sql: `SELECT MIN(MAX(w.fire_at, COALESCE(x.claimed_at + ?, 0), ?)) AS fireAt
			 FROM reminder_wakes w
			 JOIN reminder_push_devices d ON d.account_id = w.account_id
			 LEFT JOIN reminder_wake_deliveries x ON x.account_id = d.account_id
			 AND x.device_id = d.device_id AND x.wake_id = w.wake_id
			 LEFT JOIN reminder_wake_holds h ON h.account_id = d.account_id
			 AND h.device_id = d.device_id AND h.wake_id = w.wake_id
			 WHERE h.wake_id IS NULL AND x.delivered_at IS NULL AND (? IS NULL OR w.account_id = ?)`,
				args: [WAKE_CLAIM_LEASE_MS, now, accountId ?? null, accountId ?? null]
			})
		).rows[0] as { fireAt?: number | null } | undefined;
		return row?.fireAt == null ? null : Number(row.fireAt);
	}

	async markWakeDelivered(
		w: Pick<DueWake, 'accountId' | 'deviceId' | 'wakeId'>,
		now: number
	): Promise<void> {
		await execute(this.db, {
			sql: 'UPDATE reminder_wake_deliveries SET delivered_at=? WHERE account_id=? AND device_id=? AND wake_id=?',
			args: [now, w.accountId, w.deviceId, w.wakeId]
		});
	}
	/** Hold a failed delivery's claim until `retryAt`, when it becomes due again. */
	async deferWakeRetry(
		w: Pick<DueWake, 'accountId' | 'deviceId' | 'wakeId'>,
		retryAt: number
	): Promise<void> {
		await execute(this.db, {
			sql: 'UPDATE reminder_wake_deliveries SET claimed_at=? WHERE account_id=? AND device_id=? AND wake_id=? AND delivered_at IS NULL',
			args: [retryAt - WAKE_CLAIM_LEASE_MS, w.accountId, w.deviceId, w.wakeId]
		});
	}
	async pruneStaleWakes(now: number, retainMs = WAKE_RETAIN_MS): Promise<void> {
		await batch(this.db, [
			{ sql: 'DELETE FROM reminder_wakes WHERE fire_at < ?', args: [now - retainMs] },
			{
				sql: 'DELETE FROM reminder_wake_deliveries WHERE COALESCE(delivered_at,claimed_at) < ?',
				args: [now - retainMs]
			}
		]);
	}
	async deletePushDevice(accountId: string, deviceId: string): Promise<void> {
		await batch(this.db, [
			{
				sql: 'DELETE FROM reminder_push_devices WHERE account_id=? AND device_id=?',
				args: [accountId, deviceId]
			},
			{
				sql: 'DELETE FROM reminder_wake_holds WHERE account_id=? AND device_id=?',
				args: [accountId, deviceId]
			}
		]);
		await this.touchAccount(accountId);
	}
	/** Take a phone off an account by its push address alone; see the Node store. */
	async deletePushEndpoint(accountId: string, endpoint: string): Promise<void> {
		await batch(this.db, [
			{
				sql: 'DELETE FROM reminder_wake_holds WHERE account_id=?1 AND device_id IN (SELECT device_id FROM reminder_push_devices WHERE account_id=?1 AND endpoint=?2)',
				args: [accountId, endpoint]
			},
			{
				sql: 'DELETE FROM reminder_push_devices WHERE account_id=?1 AND endpoint=?2',
				args: [accountId, endpoint]
			}
		]);
	}
	async countPushDevices(accountId?: string): Promise<number> {
		const r = await execute(
			this.db,
			accountId
				? {
						sql: 'SELECT COUNT(*) count FROM reminder_push_devices WHERE account_id=?',
						args: [accountId]
					}
				: 'SELECT COUNT(*) count FROM reminder_push_devices'
		);
		return Number(r.rows[0]?.count ?? 0);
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
			await execute(this.db, 'SELECT 1');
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
