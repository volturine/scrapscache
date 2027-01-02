import { createClient, type Client, type Transaction } from '@libsql/client/web';

import {
	SCRAPSCACHE_RELAY_DB_URL,
	SCRAPSCACHE_RELAY_DB_AUTH_TOKEN,
	SCRAPSCACHE_OPS_DB_URL,
	SCRAPSCACHE_OPS_DB_AUTH_TOKEN
} from '$app/env/private';

export { getMeta, setMeta, setMetaIfAbsent } from './meta';

/** Server-side storage split: the relay DB holds account-scoped sync state worth
 * backing up (credentials, ciphertext envelopes); the ops DB holds disposable
 * high-churn operational state (rate limits, auth sessions, pairing rendezvous,
 * wake queue, operator config). */
export type Db = {
	readonly relay: Client;
	readonly ops: Client;
	/** Resolves once both schemas exist; rejects (and retries on next access) while unreachable. */
	readonly ready: Promise<void>;
};

export type DbClients = { relay: Client; ops: Client };

const RELAY_DDL = `
	CREATE TABLE IF NOT EXISTS accounts (
		account_id TEXT PRIMARY KEY,
		credential_hash TEXT NOT NULL,
		next_seq INTEGER NOT NULL DEFAULT 0,
		envelope_count INTEGER NOT NULL DEFAULT 0,
		ciphertext_bytes INTEGER NOT NULL DEFAULT 0,
		updated_at INTEGER NOT NULL,
		last_seen_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS accounts_last_seen_at ON accounts(last_seen_at);
	CREATE TABLE IF NOT EXISTS envelopes (
		account_id TEXT NOT NULL,
		slot TEXT NOT NULL,
		seq INTEGER NOT NULL,
		id TEXT NOT NULL,
		ciphertext TEXT NOT NULL,
		PRIMARY KEY (account_id, slot),
		UNIQUE (account_id, id),
		FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE
	);
	CREATE INDEX IF NOT EXISTS envelopes_account_seq
		ON envelopes(account_id, seq);
	CREATE TABLE IF NOT EXISTS account_quotas (
		account_id TEXT PRIMARY KEY,
		max_bytes INTEGER NOT NULL CHECK(max_bytes > 0),
		FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE
	);
	CREATE TABLE IF NOT EXISTS account_rate_limits (
		account_id TEXT PRIMARY KEY,
		sync_per_minute INTEGER NOT NULL CHECK(sync_per_minute > 0),
		updated_at INTEGER NOT NULL,
		FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE
	);
	-- Deleted by their owner, so never registered again. No foreign key: the row
	-- has to outlive the account it names.
	CREATE TABLE IF NOT EXISTS retired_accounts (
		account_id TEXT PRIMARY KEY,
		retired_at INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS pending_ops_deletions (
		account_id TEXT PRIMARY KEY,
		queued_at INTEGER NOT NULL
	);
	-- A deleted record's ciphertext goes with the delete itself; older builds kept a copy.
	DROP TABLE IF EXISTS deleted_envelopes;
	CREATE TABLE IF NOT EXISTS envelope_history (
		history_id INTEGER PRIMARY KEY AUTOINCREMENT,
		account_id TEXT NOT NULL,
		slot TEXT NOT NULL,
		id TEXT NOT NULL,
		ciphertext TEXT NOT NULL,
		saved_at INTEGER NOT NULL,
		FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE
	);
	CREATE INDEX IF NOT EXISTS envelope_history_slot
		ON envelope_history(account_id, slot, history_id DESC);
	CREATE INDEX IF NOT EXISTS envelope_history_id
		ON envelope_history(account_id, id);
	-- Older versions (not the live copy each record's history also holds), counted in quota.
	CREATE TABLE IF NOT EXISTS account_history_usage (
		account_id TEXT PRIMARY KEY,
		versions INTEGER NOT NULL DEFAULT 0,
		bytes INTEGER NOT NULL DEFAULT 0,
		FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE
	);
	-- Paid storage: see cf/migrations/0008_subscriptions.sql.
	CREATE TABLE IF NOT EXISTS subscriptions (
		subscription_id TEXT PRIMARY KEY,
		source TEXT NOT NULL CHECK(source IN ('apple', 'stripe')),
		external_id TEXT NOT NULL,
		customer_id TEXT,
		plan_id TEXT NOT NULL,
		max_bytes INTEGER NOT NULL CHECK(max_bytes > 0),
		period_end INTEGER NOT NULL,
		entitled_until INTEGER NOT NULL,
		renews INTEGER NOT NULL,
		started_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS account_subscriptions (
		account_id TEXT PRIMARY KEY,
		subscription_id TEXT NOT NULL,
		attached_at INTEGER NOT NULL,
		FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE,
		FOREIGN KEY (subscription_id) REFERENCES subscriptions(subscription_id) ON DELETE CASCADE
	);
	CREATE INDEX IF NOT EXISTS account_subscriptions_subscription
		ON account_subscriptions(subscription_id);
	CREATE TABLE IF NOT EXISTS billing_withdrawals (
		account_id TEXT PRIMARY KEY,
		withdrawn_at INTEGER NOT NULL,
		FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE
	);
CREATE TABLE IF NOT EXISTS reminder_receipts (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
 note TEXT NOT NULL,
 deleted INTEGER NOT NULL DEFAULT 0,
 ciphertext TEXT NOT NULL,
 UNIQUE(account_id, note)
);
CREATE INDEX IF NOT EXISTS reminder_receipts_account_seq ON reminder_receipts(account_id, seq);

`;

const OPS_DDL = `
	CREATE TABLE IF NOT EXISTS meta (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL
	);
	CREATE TABLE IF NOT EXISTS rate_buckets (
		bucket_key TEXT PRIMARY KEY,
		tokens REAL NOT NULL,
		updated_at INTEGER NOT NULL,
		last_seen_at INTEGER NOT NULL,
		last_allowed INTEGER NOT NULL
	);
	-- Unindexed: each check rewrites last_seen_at, and only the hourly prune reads by it.
	DROP INDEX IF EXISTS rate_buckets_last_seen;
	CREATE TABLE IF NOT EXISTS billing_checkouts (
		checkout_id TEXT PRIMARY KEY,
		account_id TEXT NOT NULL,
		created_at INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS auth_challenges (
		challenge_id TEXT PRIMARY KEY,
		account_id TEXT NOT NULL,
		challenge TEXT NOT NULL,
		expires_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS auth_challenges_expires ON auth_challenges(expires_at);
	CREATE INDEX IF NOT EXISTS auth_challenges_account ON auth_challenges(account_id);
	CREATE TABLE IF NOT EXISTS auth_sessions (
		token_hash TEXT PRIMARY KEY,
		account_id TEXT NOT NULL,
		expires_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS auth_sessions_expires ON auth_sessions(expires_at);
	CREATE INDEX IF NOT EXISTS auth_sessions_account ON auth_sessions(account_id);
	CREATE TABLE IF NOT EXISTS pairing_sessions (
		id TEXT PRIMARY KEY,
		code_tag TEXT NOT NULL,
		role TEXT NOT NULL,
		public_key TEXT NOT NULL,
		peer_id TEXT,
		grant_ciphertext TEXT,
		expires_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS pairing_sessions_code_tag ON pairing_sessions(code_tag);
	CREATE INDEX IF NOT EXISTS pairing_sessions_expires ON pairing_sessions(expires_at);
	CREATE TABLE IF NOT EXISTS reminder_push_devices (
		account_id TEXT NOT NULL,
		device_id TEXT NOT NULL,
		endpoint TEXT NOT NULL UNIQUE,
		p256dh TEXT NOT NULL,
		auth TEXT NOT NULL,
		updated_at INTEGER NOT NULL,
		PRIMARY KEY (account_id, device_id)
	);
	DROP INDEX IF EXISTS reminder_push_devices_device;
	CREATE INDEX IF NOT EXISTS reminder_push_devices_account
		ON reminder_push_devices(account_id);
	CREATE TABLE IF NOT EXISTS reminder_wakes (
		account_id TEXT NOT NULL,
		wake_id TEXT NOT NULL,
		fire_at INTEGER NOT NULL,
		PRIMARY KEY (account_id, wake_id)
	);
	CREATE INDEX IF NOT EXISTS reminder_wakes_due ON reminder_wakes(fire_at);
	CREATE TABLE IF NOT EXISTS reminder_wake_revisions (
		account_id TEXT PRIMARY KEY,
		revision INTEGER NOT NULL
	);
	-- Wake changes not yet handed to the delivery scheduler, up to this revision.
	CREATE TABLE IF NOT EXISTS reminder_wakes_unscheduled (
		account_id TEXT PRIMARY KEY,
		revision INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS reminder_wake_deliveries (
		account_id TEXT NOT NULL,
		device_id TEXT NOT NULL,
		wake_id TEXT NOT NULL,
		claimed_at INTEGER NOT NULL,
		delivered_at INTEGER,
		PRIMARY KEY (account_id, device_id, wake_id)
	);
	CREATE INDEX IF NOT EXISTS reminder_wake_deliveries_account
		ON reminder_wake_deliveries(account_id);
	-- The wakes an iPhone app shows by itself, as it last named them.
	CREATE TABLE IF NOT EXISTS reminder_wake_holds (
		account_id TEXT NOT NULL,
		device_id TEXT NOT NULL,
		wake_id TEXT NOT NULL,
		PRIMARY KEY (account_id, device_id, wake_id)
	);
`;

/** Wrap pre-built clients (any libsql transport) with lazy idempotent schema setup. */
export function createDb(clients: DbClients): Db {
	let schema: Promise<void> | undefined;
	return {
		relay: clients.relay,
		ops: clients.ops,
		get ready(): Promise<void> {
			schema ??= (async () => {
				try {
					await clients.relay.executeMultiple(RELAY_DDL);
					await clients.ops.executeMultiple(OPS_DDL);
				} catch (error) {
					schema = undefined;
					throw error;
				}
			})();
			return schema;
		}
	};
}

function dbUrl(value: string | undefined, fallback: string, name: string): string {
	const url = value?.trim() || fallback;
	if (!/^(?:https?|wss?|libsql):\/\//i.test(url)) {
		throw new Error(`${name} must be a libSQL URL`);
	}
	return url;
}

let singleton: Db | undefined;

/** Process/isolate-scoped clients from environment configuration. */
export function getDb(): Db {
	singleton ??= createDb({
		relay: createClient({
			url: dbUrl(SCRAPSCACHE_RELAY_DB_URL, 'http://127.0.0.1:8080', 'SCRAPSCACHE_RELAY_DB_URL'),
			authToken: SCRAPSCACHE_RELAY_DB_AUTH_TOKEN || undefined
		}),
		ops: createClient({
			url: dbUrl(SCRAPSCACHE_OPS_DB_URL, 'http://127.0.0.1:8081', 'SCRAPSCACHE_OPS_DB_URL'),
			authToken: SCRAPSCACHE_OPS_DB_AUTH_TOKEN || undefined
		})
	});
	return singleton;
}

export async function withTxn<T>(
	client: Client,
	body: (tx: Transaction) => Promise<T>
): Promise<T> {
	const tx = await client.transaction('write');
	try {
		const result = await body(tx);
		await tx.commit();
		return result;
	} catch (error) {
		await tx.rollback().catch(() => undefined);
		throw error;
	}
}
