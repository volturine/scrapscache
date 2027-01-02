// The SQL that finds an account's storage limit, shared by the libSQL store, the
// D1 store and the account coordinator. Imports nothing: the coordinator is
// bundled apart from the app.

/**
 * An account's own storage limit: what the operator set for it, else its plan's
 * size while the plan is paid for (see #lib/server/billing/store), else NULL for
 * the shared quota. The joins take one argument, the present time.
 */
export const ACCOUNT_LIMIT_JOINS = `
	LEFT JOIN account_quotas AS quota ON quota.account_id = accounts.account_id
	LEFT JOIN account_subscriptions AS cover ON cover.account_id = accounts.account_id
	LEFT JOIN subscriptions AS plan
		ON plan.subscription_id = cover.subscription_id AND plan.entitled_until > ?`;
export const ACCOUNT_LIMIT = 'COALESCE(quota.max_bytes, plan.max_bytes)';

/** The accounts a paid-up subscription covers; one argument, the present time. */
export const PAID_ACCOUNTS = `SELECT cover.account_id FROM account_subscriptions AS cover
	JOIN subscriptions AS plan ON plan.subscription_id = cover.subscription_id
	WHERE plan.entitled_until > ?`;
