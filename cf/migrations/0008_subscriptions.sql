-- Paid storage. A subscription is one purchase at the App Store or at the web
-- checkout. The relay keeps that store's id for it and what it pays for, never
-- who pays. Its plan's size stands in for the shared quota until entitled_until:
-- the end of the paid period plus the grace after it. started_at is when a web
-- purchase was made, which its right of withdrawal counts from; 0 for the App Store.
CREATE TABLE subscriptions (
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

-- The accounts a subscription covers: a person's synced workspaces, a few at most.
CREATE TABLE account_subscriptions (
	account_id TEXT PRIMARY KEY,
	subscription_id TEXT NOT NULL,
	attached_at INTEGER NOT NULL,
	FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE,
	FOREIGN KEY (subscription_id) REFERENCES subscriptions(subscription_id) ON DELETE CASCADE
);
CREATE INDEX account_subscriptions_subscription ON account_subscriptions(subscription_id);

-- A workspace whose web purchase was withdrawn from. A first withdrawal is
-- carried out at once; one after it is left to the operator.
CREATE TABLE billing_withdrawals (
	account_id TEXT PRIMARY KEY,
	withdrawn_at INTEGER NOT NULL,
	FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE
);

-- Which account a web checkout under way is for. The payment provider is told
-- the checkout's random name, so it never learns an account id.
CREATE TABLE billing_checkouts (
	checkout_id TEXT PRIMARY KEY,
	account_id TEXT NOT NULL,
	created_at INTEGER NOT NULL
);
