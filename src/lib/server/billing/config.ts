// What this server sells, read from its settings. With no plans it sells nothing
// and every account without a subscription keeps the shared quota. What was
// sold before is honoured all the same.
import {
	SCRAPSCACHE_BILLING_GRACE_DAYS,
	SCRAPSCACHE_BILLING_MAX_WORKSPACES,
	SCRAPSCACHE_BILLING_PLANS,
	SCRAPSCACHE_STRIPE_CHECKOUT_PARAMS,
	SCRAPSCACHE_STRIPE_SECRET_KEY,
	SCRAPSCACHE_STRIPE_WEBHOOK_SECRET
} from '$app/env/private';
import { iosAppIds } from '#lib/server/appLinks.js';

export type PlanConfig = { id: string; name: string; bytes: number };

export type BillingConfig = {
	plans: PlanConfig[];
	/** How long a plan keeps its storage after its paid period ends. */
	graceMs: number;
	maxWorkspaces: number;
	/** Web checkout; null until both Stripe secrets are set. */
	stripe: { secretKey: string; webhookSecret: string; checkoutParams: string } | null;
	/** The apps whose App Store purchases are taken, by bundle id. */
	appleBundleIds: string[];
};

export const DEFAULT_GRACE_DAYS = 7;
export const DEFAULT_MAX_WORKSPACES = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A plan id is part of product ids and lookup keys, so it is a plain word. */
const PLAN_ID_RE = /^[a-z][a-z0-9]{0,31}$/;

/**
 * The plans in a setting's JSON. Throws on anything but a list of well-formed,
 * distinct plans: a half-read price list must not go on sale.
 */
export function parsePlans(value: string | undefined): PlanConfig[] {
	if (!value?.trim()) return [];
	const parsed: unknown = JSON.parse(value);
	if (!Array.isArray(parsed)) throw new RangeError('Plans must be a JSON list');
	const plans = parsed.map((entry): PlanConfig => {
		const { id, name, bytes } = (entry ?? {}) as Record<string, unknown>;
		if (typeof id !== 'string' || !PLAN_ID_RE.test(id)) throw new RangeError('Invalid plan id');
		if (typeof name !== 'string' || !name.trim() || name.length > 40)
			throw new RangeError(`Invalid name for plan ${id}`);
		if (!Number.isSafeInteger(bytes) || Number(bytes) <= 0)
			throw new RangeError(`Invalid bytes for plan ${id}`);
		return { id, name: name.trim(), bytes: Number(bytes) };
	});
	if (new Set(plans.map((plan) => plan.id)).size !== plans.length)
		throw new RangeError('Plan ids must differ');
	return plans;
}

function wholeNumber(value: string | undefined, fallback: number, least: number): number {
	const parsed = Number(value);
	return value?.trim() && Number.isSafeInteger(parsed) && parsed >= least ? parsed : fallback;
}

let reported = false;

export function billingConfig(): BillingConfig {
	let plans: PlanConfig[] = [];
	try {
		plans = parsePlans(SCRAPSCACHE_BILLING_PLANS);
	} catch (error) {
		// Said once per isolate: every billing request reads the setting.
		if (!reported) {
			reported = true;
			console.error(
				JSON.stringify({
					level: 'error',
					event: 'billing_plans_invalid',
					message: error instanceof Error ? error.message : 'Plans could not be read'
				})
			);
		}
	}
	const secretKey = SCRAPSCACHE_STRIPE_SECRET_KEY?.trim();
	const webhookSecret = SCRAPSCACHE_STRIPE_WEBHOOK_SECRET?.trim();
	return {
		plans,
		graceMs: wholeNumber(SCRAPSCACHE_BILLING_GRACE_DAYS, DEFAULT_GRACE_DAYS, 0) * DAY_MS,
		maxWorkspaces: wholeNumber(SCRAPSCACHE_BILLING_MAX_WORKSPACES, DEFAULT_MAX_WORKSPACES, 1),
		// Neither depends on what is on sale: a subscription sold earlier renews, is
		// managed and is cancelled whether or not its plan can still be bought.
		stripe:
			secretKey && webhookSecret
				? {
						secretKey,
						webhookSecret,
						checkoutParams: SCRAPSCACHE_STRIPE_CHECKOUT_PARAMS?.trim() ?? ''
					}
				: null,
		// An App ID is the team prefix, a dot, and the bundle id.
		appleBundleIds: iosAppIds().map((id) => id.slice(id.indexOf('.') + 1))
	};
}

export function planById(config: BillingConfig, id: string): PlanConfig | undefined {
	return config.plans.find((plan) => plan.id === id);
}
