import {
	ACCOUNT_SEEN_INTERVAL_MS,
	ACTIVITY_WINDOWS_DAYS,
	DEFAULT_SYNC_PER_MINUTE
} from '#lib/server/operatorConfig.js';
import type { AccountSummary } from '#lib/operatorTypes.js';

export type UsageRow = {
	envelopeCount: number;
	ciphertextBytes: number;
	storageBytes: number;
};

export type OperatorUsage = UsageRow & {
	accounts: number;
	activeByWindowDays: Record<string, number>;
	staleAccounts: number;
};

/** Conservative allowance for row, key, and index storage beyond the ciphertext itself. */
export const ENVELOPE_STORAGE_OVERHEAD_BYTES = 512;
export const MAX_PUSH_DEVICES = 32;
export const MAX_WAKES_PER_ACCOUNT = 1_000;
export const WAKE_RETAIN_MS = 24 * 60 * 60 * 1000;
export const WAKE_CLAIM_LEASE_MS = 60_000;
/**
 * Wakes claimed per account per round: enough to wake every device it may have
 * (MAX_PUSH_DEVICES) once. The rest wait for a later round, so an account with thousands of
 * back-dated wakes shares each round with everyone else instead of filling it.
 */
export const WAKE_CLAIM_ACCOUNT_LIMIT = 32;

export type PushDeviceInput = {
	deviceId: string;
	endpoint: string;
	p256dh: string;
	auth: string;
	accountId: string;
};

export type DueWake = {
	accountId: string;
	deviceId: string;
	wakeId: string;
	fireAt: number;
	endpoint: string;
	p256dh: string;
	auth: string;
};

export type ReminderWakeInput = { id: string; fireAt: number };
/** Refused as stale, or accepted; and whether delivery must be (re-)armed for it. */
export type ReminderWakeReplacement = { accepted: boolean; schedule: boolean };

export type AccountPage = { total: number; accounts: AccountSummary[] };

export class SyncQuotaExceededError extends Error {
	constructor() {
		super('Sync account storage quota exceeded');
		this.name = 'SyncQuotaExceededError';
	}
}

type SqlStatement = { sql: string; args: (string | number | null)[] };
/** What libSQL's client and the D1 one share. */
type StoreClient = {
	execute(statement: string | SqlStatement): Promise<{ rows: unknown[]; rowsAffected: number }>;
	batch(statements: SqlStatement[], mode: 'write'): Promise<unknown>;
};

/** The account, limit and wake rows both deployments keep with the same SQL. */
export abstract class SyncStoreBase<
	Db extends { relay: StoreClient; ops: StoreClient; ready: Promise<void> }
> {
	constructor(
		protected readonly db: Db,
		protected readonly maxAccountBytes: number,
		protected readonly historyVersions: number
	) {}

	async getAuthCredential(accountId: string): Promise<string | null> {
		await this.db.ready;
		const result = await this.db.relay.execute({
			sql: 'SELECT credential_hash AS credentialHash FROM accounts WHERE account_id = ?',
			args: [accountId]
		});

		return (
			(result.rows[0] as unknown as { credentialHash: string } | undefined)?.credentialHash ?? null
		);
	}

	async createAccount(
		accountId: string,
		authPublicKey: string,
		updatedAt = Date.now()
	): Promise<boolean> {
		await this.db.ready;
		const result = await this.db.relay.execute({
			sql: `
			INSERT OR IGNORE INTO accounts(
				account_id, credential_hash, next_seq, envelope_count, ciphertext_bytes, updated_at, last_seen_at
			)
			SELECT ?, ?, 0, 0, 0, ?, ?
			WHERE NOT EXISTS (SELECT 1 FROM retired_accounts WHERE account_id = ?)
		`,
			args: [accountId, authPublicKey, updatedAt, updatedAt, accountId]
		});
		return result.rowsAffected === 1;
	}

	/** Refuse this account id from now on. Recorded before the account is deleted,
	 * so no registration can slip in between the two. */
	async retireAccount(accountId: string, now = Date.now()): Promise<void> {
		await this.db.ready;
		await this.db.relay.execute({
			sql: 'INSERT OR IGNORE INTO retired_accounts(account_id, retired_at) VALUES (?, ?)',
			args: [accountId, now]
		});
	}

	async isAccountRetired(accountId: string): Promise<boolean> {
		await this.db.ready;
		const result = await this.db.relay.execute({
			sql: 'SELECT 1 FROM retired_accounts WHERE account_id = ?',
			args: [accountId]
		});
		return result.rows.length > 0;
	}

	async setAccountByteQuota(accountId: string, maxBytes: number): Promise<boolean> {
		if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
			throw new RangeError('Account byte quota must be a positive safe integer');
		}
		await this.db.ready;
		const result = await this.db.relay.execute({
			sql: `INSERT INTO account_quotas(account_id, max_bytes)
				 SELECT account_id, ? FROM accounts WHERE account_id = ?
				 ON CONFLICT(account_id) DO UPDATE SET max_bytes = excluded.max_bytes`,
			args: [maxBytes, accountId]
		});
		return result.rowsAffected === 1;
	}

	async clearAccountByteQuota(accountId: string): Promise<boolean> {
		if (!(await this.getAuthCredential(accountId))) return false;
		await this.db.relay.execute({
			sql: 'DELETE FROM account_quotas WHERE account_id = ?',
			args: [accountId]
		});
		return true;
	}

	/** One page of accounts with their effective limits, newest-largest first, so
	 * the operator view opens on whatever is consuming the most. */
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
		await this.db.ready;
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
			await this.db.relay.execute({
				sql: `SELECT COUNT(*) AS total FROM accounts a ${where}`,
				args: filter
			})
		).rows[0] as unknown as { total: number };
		const rows = (
			await this.db.relay.execute({
				sql: `SELECT a.account_id AS accountId, a.envelope_count AS envelopeCount,
						a.ciphertext_bytes AS ciphertextBytes, a.last_seen_at AS lastSeenAt,
						q.max_bytes AS maxBytes, r.sync_per_minute AS syncPerMinute,
						h.versions AS historyVersions, h.bytes AS historyBytes,
						p.plan_id AS planId, p.max_bytes AS planBytes, p.entitled_until AS planUntil
					FROM accounts a
					LEFT JOIN account_quotas q ON q.account_id = a.account_id
					LEFT JOIN account_rate_limits r ON r.account_id = a.account_id
					LEFT JOIN account_history_usage h ON h.account_id = a.account_id
					LEFT JOIN account_subscriptions c ON c.account_id = a.account_id
					LEFT JOIN subscriptions p
						ON p.subscription_id = c.subscription_id AND p.entitled_until > ?
					${where}
					ORDER BY a.ciphertext_bytes DESC, a.account_id ASC
					LIMIT ? OFFSET ?`,
				args: [Date.now(), ...filter, limit, offset]
			})
		).rows as unknown as Array<Record<string, number | string | null>>;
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
		row: Record<string, number | string | null>,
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
			maxBytes: Number(row.maxBytes ?? row.planBytes ?? defaultMaxAccountBytes),
			maxBytesOverridden: row.maxBytes != null,
			plan: row.planId == null ? null : { id: String(row.planId), until: Number(row.planUntil) },
			syncPerMinute: row.syncPerMinute == null ? defaultSyncPerMinute : Number(row.syncPerMinute),
			syncPerMinuteOverridden: row.syncPerMinute != null
		};
	}

	/** Null when this account runs on the shared default. */
	async accountRateLimit(accountId: string): Promise<number | null> {
		await this.db.ready;
		const row = (
			await this.db.relay.execute({
				sql: 'SELECT sync_per_minute AS syncPerMinute FROM account_rate_limits WHERE account_id = ?',
				args: [accountId]
			})
		).rows[0] as unknown as { syncPerMinute: number } | undefined;
		return row ? Number(row.syncPerMinute) : null;
	}

	async setAccountRateLimit(accountId: string, syncPerMinute: number): Promise<boolean> {
		if (!Number.isSafeInteger(syncPerMinute) || syncPerMinute <= 0) {
			throw new RangeError('Sync rate limit must be a positive safe integer');
		}
		await this.db.ready;
		const result = await this.db.relay.execute({
			sql: `INSERT INTO account_rate_limits(account_id, sync_per_minute, updated_at)
				 SELECT account_id, ?, ? FROM accounts WHERE account_id = ?
				 ON CONFLICT(account_id) DO UPDATE SET
					sync_per_minute = excluded.sync_per_minute, updated_at = excluded.updated_at`,
			args: [syncPerMinute, Date.now(), accountId]
		});
		return result.rowsAffected === 1;
	}

	async clearAccountRateLimit(accountId: string): Promise<boolean> {
		if (!(await this.getAuthCredential(accountId))) return false;
		await this.db.relay.execute({
			sql: 'DELETE FROM account_rate_limits WHERE account_id = ?',
			args: [accountId]
		});
		return true;
	}

	async touchAccount(accountId: string, now = Date.now()): Promise<void> {
		await this.db.ready;
		await this.touchVia(this.db.relay, accountId, now);
	}

	protected async touchVia(
		client: Pick<StoreClient, 'execute'>,
		accountId: string,
		now = Date.now()
	): Promise<void> {
		// Kept to the hour, so a touch inside it writes nothing.
		await client.execute({
			sql: 'UPDATE accounts SET last_seen_at = ? WHERE account_id = ? AND last_seen_at <= ?',
			args: [now, accountId, now - ACCOUNT_SEEN_INTERVAL_MS]
		});
	}

	async operatorUsage(
		options: {
			now?: number;
			staleBefore?: number | null;
		} = {}
	): Promise<OperatorUsage> {
		await this.db.ready;
		const now = options.now ?? Date.now();
		const staleBefore = options.staleBefore ?? null;
		const activeSelects = ACTIVITY_WINDOWS_DAYS.map(
			(_, index) =>
				`COALESCE(SUM(CASE WHEN last_seen_at >= ? THEN 1 ELSE 0 END), 0) AS active_${index}`
		).join(',\n');
		const sql = `
			SELECT
				COUNT(*) AS accounts,
				COALESCE(SUM(envelope_count), 0) AS envelopeCount,
				COALESCE(SUM(ciphertext_bytes), 0) AS ciphertextBytes,
				(SELECT COALESCE(SUM(bytes + versions * ${ENVELOPE_STORAGE_OVERHEAD_BYTES}), 0)
					FROM account_history_usage) AS historyStorageBytes,
				${activeSelects},
				COALESCE(SUM(CASE WHEN last_seen_at < ? THEN 1 ELSE 0 END), 0) AS staleAccounts
			FROM accounts
		`;
		const row = (
			await this.db.relay.execute({
				sql,
				args: [
					...ACTIVITY_WINDOWS_DAYS.map((days) => now - days * 24 * 60 * 60 * 1000),
					staleBefore ?? 0
				]
			})
		).rows[0] as Record<string, number>;
		const activeByWindowDays: Record<string, number> = {};
		for (const [index, days] of ACTIVITY_WINDOWS_DAYS.entries()) {
			activeByWindowDays[String(days)] = row[`active_${index}`] ?? 0;
		}
		return {
			accounts: row.accounts,
			envelopeCount: row.envelopeCount,
			ciphertextBytes: row.ciphertextBytes,
			storageBytes:
				row.ciphertextBytes +
				row.envelopeCount * ENVELOPE_STORAGE_OVERHEAD_BYTES +
				Number(row.historyStorageBytes),
			activeByWindowDays,
			staleAccounts: staleBefore == null ? 0 : row.staleAccounts
		};
	}

	/** Delivery was armed for every wake change up to `revision`. */
	async markReminderWakesScheduled(accountId: string, revision: number): Promise<void> {
		await this.db.ready;
		await this.db.ops.execute({
			sql: 'DELETE FROM reminder_wakes_unscheduled WHERE account_id = ? AND revision <= ?',
			args: [accountId, revision]
		});
	}

	async getReminderWakes(
		accountId: string
	): Promise<{ revision: number | null; wakes: ReminderWakeInput[] }> {
		await this.db.ready;
		const account = (
			await this.db.relay.execute({
				sql: 'SELECT 1 AS present FROM accounts WHERE account_id = ?',
				args: [accountId]
			})
		).rows[0];
		if (!account) return { revision: null, wakes: [] };
		const revisionRow = (
			await this.db.ops.execute({
				sql: 'SELECT revision FROM reminder_wake_revisions WHERE account_id = ?',
				args: [accountId]
			})
		).rows[0] as unknown as { revision: number } | undefined;
		const wakeRows = (
			await this.db.ops.execute({
				sql: `SELECT wake_id AS id, fire_at AS fireAt FROM reminder_wakes
				 WHERE account_id = ? ORDER BY fire_at ASC, wake_id ASC`,
				args: [accountId]
			})
		).rows as unknown as ReminderWakeInput[];
		return {
			revision: revisionRow?.revision ?? null,
			wakes: wakeRows.map((row) => ({ id: row.id, fireAt: Number(row.fireAt) }))
		};
	}

	/**
	 * Whether a claimed wake is still this device's to be sent. Since the claim the
	 * reminder may have been withdrawn or moved (a moved one is a new wake), the
	 * device may have gone or changed its address, or a phone may have taken the
	 * wake as one it shows itself.
	 */
	async isWakeOwed(wake: DueWake): Promise<boolean> {
		await this.db.ready;
		const result = await this.db.ops.execute({
			sql: `SELECT 1 AS owed FROM reminder_push_devices d
			 WHERE d.account_id = ?1 AND d.device_id = ?2 AND d.endpoint = ?4
				AND EXISTS (
					SELECT 1 FROM reminder_wakes w WHERE w.account_id = ?1 AND w.wake_id = ?3
				)
				AND NOT EXISTS (
					SELECT 1 FROM reminder_wake_holds h
					WHERE h.account_id = ?1 AND h.device_id = ?2 AND h.wake_id = ?3
				)
				AND NOT EXISTS (
					SELECT 1 FROM reminder_wake_deliveries x
					WHERE x.account_id = ?1 AND x.device_id = ?2 AND x.wake_id = ?3
						AND x.delivered_at IS NOT NULL
				)`,
			args: [wake.accountId, wake.deviceId, wake.wakeId, wake.endpoint]
		});
		return result.rows.length > 0;
	}

	/** Next undelivered wake, including overdue wakes and claims awaiting their lease. */
	async nextWakeAt(now: number, accountId?: string): Promise<number | null> {
		await this.db.ready;
		const row = (
			await this.db.ops.execute({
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
		wake: Pick<DueWake, 'accountId' | 'deviceId' | 'wakeId'>,
		now: number
	): Promise<void> {
		await this.db.ready;
		await this.db.ops.execute({
			sql: `UPDATE reminder_wake_deliveries SET delivered_at = ?
			 WHERE account_id = ? AND device_id = ? AND wake_id = ?`,
			args: [now, wake.accountId, wake.deviceId, wake.wakeId]
		});
	}

	/** Hold a failed delivery's claim until `retryAt`, when it becomes due again. */
	async deferWakeRetry(
		wake: Pick<DueWake, 'accountId' | 'deviceId' | 'wakeId'>,
		retryAt: number
	): Promise<void> {
		await this.db.ready;
		await this.db.ops.execute({
			sql: `UPDATE reminder_wake_deliveries SET claimed_at = ?
			 WHERE account_id = ? AND device_id = ? AND wake_id = ? AND delivered_at IS NULL`,
			args: [retryAt - WAKE_CLAIM_LEASE_MS, wake.accountId, wake.deviceId, wake.wakeId]
		});
	}

	async pruneStaleWakes(now: number): Promise<void> {
		await this.db.ready;
		const cutoff = now - WAKE_RETAIN_MS;
		await this.db.ops.batch(
			[
				{ sql: 'DELETE FROM reminder_wakes WHERE fire_at < ?', args: [cutoff] },
				{
					sql: `DELETE FROM reminder_wake_deliveries
					 WHERE COALESCE(delivered_at, claimed_at) < ?`,
					args: [cutoff]
				}
			],
			'write'
		);
	}

	async deletePushDevice(accountId: string, deviceId: string): Promise<void> {
		await this.db.ready;
		await this.db.ops.batch(
			[
				{
					sql: 'DELETE FROM reminder_push_devices WHERE account_id = ? AND device_id = ?',
					args: [accountId, deviceId]
				},
				{
					sql: 'DELETE FROM reminder_wake_holds WHERE account_id = ? AND device_id = ?',
					args: [accountId, deviceId]
				}
			],
			'write'
		);
		await this.touchAccount(accountId);
	}

	/**
	 * Take a phone off an account by its push address alone. The app asks for this
	 * for a workspace it has unlinked, whose key it no longer holds: the address,
	 * which carries the phone's push token, is all it can show.
	 */
	async deletePushEndpoint(accountId: string, endpoint: string): Promise<void> {
		await this.db.ready;
		await this.db.ops.batch(
			[
				{
					sql: `DELETE FROM reminder_wake_holds WHERE account_id = ?1 AND device_id IN (
						SELECT device_id FROM reminder_push_devices WHERE account_id = ?1 AND endpoint = ?2
					)`,
					args: [accountId, endpoint]
				},
				{
					sql: 'DELETE FROM reminder_push_devices WHERE account_id = ?1 AND endpoint = ?2',
					args: [accountId, endpoint]
				}
			],
			'write'
		);
	}

	async countPushDevices(accountId?: string): Promise<number> {
		await this.db.ready;
		const result = accountId
			? await this.db.ops.execute({
					sql: 'SELECT COUNT(*) AS count FROM reminder_push_devices WHERE account_id = ?',
					args: [accountId]
				})
			: await this.db.ops.execute('SELECT COUNT(*) AS count FROM reminder_push_devices');
		return (result.rows[0] as unknown as { count: number }).count;
	}
}
