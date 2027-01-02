// The SQL that finds an account's storage limit, shared by the libSQL store, the
// D1 store and the account coordinator. Imports nothing: the coordinator is
// bundled apart from the app.

/**
 * An account's own storage limit: what the operator set for it, else its plan's
 * size while the plan is paid for (see #lib/server/billing/store), else NULL for
 * the server's free limit. The joins take one argument, the present time.
 */
export const ACCOUNT_LIMIT_JOINS = `
	LEFT JOIN account_quotas AS quota ON quota.account_id = accounts.account_id
	LEFT JOIN account_subscriptions AS cover ON cover.account_id = accounts.account_id
	LEFT JOIN subscriptions AS plan
		ON plan.subscription_id = cover.subscription_id AND plan.entitled_until > ?`;
export const ACCOUNT_LIMIT = 'COALESCE(quota.max_bytes, plan.max_bytes)';

/** Conservative allowance for row, key, and index storage beyond the ciphertext itself. */
export const ENVELOPE_STORAGE_OVERHEAD_BYTES = 512;

/**
 * What an account holds: its records and their older versions. `other` is the
 * accounts row, `older` its account_history_usage row, if any.
 */
export const ACCOUNT_HELD = `other.ciphertext_bytes + other.envelope_count * ${ENVELOPE_STORAGE_OVERHEAD_BYTES}
	+ COALESCE(older.bytes, 0) + COALESCE(older.versions, 0) * ${ENVELOPE_STORAGE_OVERHEAD_BYTES}`;

/**
 * What the other workspaces under the account's plan hold. A plan's size is
 * one amount for all of its workspaces, so this much of the limit is taken
 * already. An account with a limit of its own stands apart: it is not counted
 * here, and nothing is counted against it. Nothing without a plan either.
 * Read with ACCOUNT_LIMIT_JOINS.
 */
export const ACCOUNT_SHARED = `CASE WHEN quota.max_bytes IS NULL AND plan.subscription_id IS NOT NULL
	THEN COALESCE((
		SELECT SUM(${ACCOUNT_HELD})
		FROM account_subscriptions AS sharing
		JOIN accounts AS other ON other.account_id = sharing.account_id
		LEFT JOIN account_history_usage AS older ON older.account_id = other.account_id
		WHERE sharing.subscription_id = plan.subscription_id
			AND sharing.account_id != accounts.account_id
			AND NOT EXISTS (SELECT 1 FROM account_quotas AS own WHERE own.account_id = other.account_id)
	), 0)
	ELSE 0 END`;

/** The accounts a paid-up subscription covers; one argument, the present time. */
export const PAID_ACCOUNTS = `SELECT cover.account_id FROM account_subscriptions AS cover
	JOIN subscriptions AS plan ON plan.subscription_id = cover.subscription_id
	WHERE plan.entitled_until > ?`;
