/**
 * Paid storage, as the relay and the app both speak of it. A plan is a larger
 * storage limit for a synced workspace; a subscription pays for one plan and
 * covers a few of a person's workspaces. The relay never learns who pays: the
 * App Store or the payment provider holds that, and the relay holds their id for
 * the subscription.
 */
export type BillingInterval = 'month' | 'year';
export const BILLING_INTERVALS: readonly BillingInterval[] = ['month', 'year'];

/** Where a subscription is bought, billed and cancelled. */
export type BillingSource = 'apple' | 'stripe';

/** A web price, in the currency's smallest unit. */
export type BillingPrice = { amount: number; currency: string; taxExclusive: boolean };

export type BillingPlan = {
	id: string;
	name: string;
	/** The storage limit the plan gives a workspace. */
	bytes: number;
	/** What the web checkout charges; an interval is absent while it cannot be bought there. */
	prices: Partial<Record<BillingInterval, BillingPrice>>;
};

export type BillingSubscription = {
	planId: string;
	source: BillingSource;
	/** Paid through this time. */
	periodEnd: number;
	/** The plan's storage applies until then: the period's end and the grace after it. */
	entitledUntil: number;
	/** Whether it renews at the period's end. */
	renews: boolean;
	/** How many workspaces it covers, this one included. */
	workspaces: number;
	/** A purchase made on the web can be withdrawn from until then; null for any other. */
	withdrawUntil: number | null;
};

/**
 * How long after a web purchase its buyer may withdraw from it: the 14 days of
 * EU consumer law, and a day more so the last day is whole in every time zone.
 */
export const WITHDRAWAL_MS = 15 * 24 * 60 * 60 * 1000;

export type BillingStatus = {
	plans: BillingPlan[];
	/** The storage limit of a workspace without a plan. */
	freeBytes: number;
	/** How many workspaces one subscription may cover. */
	maxWorkspaces: number;
	/** The apps whose App Store purchases this server takes, by bundle id. */
	appleBundleIds: string[];
	/** This workspace's subscription; null without one, and for a caller that is not signed in. */
	subscription: BillingSubscription | null;
};

/**
 * The App Store product of a plan and interval in one app. Products are named by
 * this rule in App Store Connect (scripts/ios-subscriptions.mjs), so neither side
 * is told a list.
 */
export function appleProductId(
	bundleId: string,
	planId: string,
	interval: BillingInterval
): string {
	return `${bundleId}.${planId}.${interval}`;
}

/** The plan and interval an App Store product stands for, or null when it is not one of this app's. */
export function planOfAppleProduct(
	bundleId: string,
	productId: string
): { planId: string; interval: BillingInterval } | null {
	if (!productId.startsWith(`${bundleId}.`)) return null;
	const [planId, interval, ...rest] = productId.slice(bundleId.length + 1).split('.');
	if (rest.length || !planId || (interval !== 'month' && interval !== 'year')) return null;
	return { planId, interval };
}

/** The lookup key of a plan's price at Stripe (scripts/billing-stripe.mjs makes prices under it). */
export function stripeLookupKey(planId: string, interval: BillingInterval): string {
	return `scrapscache-${planId}-${interval}`;
}

/** Whether a subscription gives its plan's storage now. */
export function subscriptionActive(
	subscription: Pick<BillingSubscription, 'entitledUntil'> | null,
	now = Date.now()
): boolean {
	return subscription !== null && subscription.entitledUntil > now;
}
