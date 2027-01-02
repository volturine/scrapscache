// What the billing routes share: who is asking, and what to tell them.
import { WITHDRAWAL_MS, type BillingPlan, type BillingStatus } from '#lib/billing.js';
import { clientAddress, getPublicApiLimiter, rateLimitResponse } from '#lib/server/rateLimit.js';
import { getRuntimeSettings } from '#lib/server/runtimeSettings.js';
import { getSyncAuth } from '#lib/server/syncAuth.js';
import { billingConfig, type BillingConfig } from './config';
import { getBillingStore, type HeldSubscription } from './store';
import { planPrices } from './stripe';

/** Nothing about a subscription is kept by a cache on the way. */
export const privateResponse = (body: unknown, status = 200) =>
	Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** The answer of every billing route on a server that sells nothing. */
export const notSold = () => privateResponse({ error: 'This server sells no plans' }, 404);

/** Each address: thirty billing requests at once, then one every two seconds. */
const ADDRESS_POLICY = { capacity: 30, refillWindowMs: 60_000 };

/** A refusal for an address that asks too often, else null. */
export async function overAddressLimit(getClientAddress: () => string): Promise<Response | null> {
	const limit = await getPublicApiLimiter().check(
		`billing-ip:${clientAddress(getClientAddress)}`,
		ADDRESS_POLICY
	);
	return limit.allowed ? null : rateLimitResponse(limit);
}

/** The signed-in account behind a billing request, or the refusal to send instead. */
export async function billingCaller(
	request: Request,
	getClientAddress: () => string
): Promise<{ accountId: string; config: BillingConfig } | Response> {
	const limited = await overAddressLimit(getClientAddress);
	if (limited) return limited;
	const config = billingConfig();
	const accountId = await getSyncAuth().authenticateSyncRequest(request);
	if (!accountId) return privateResponse({ error: 'Invalid sync session' }, 401);
	return { accountId, config };
}

/**
 * Until when the buyer of a web purchase may withdraw from it, or null: not a
 * web purchase, too long ago, or over already.
 */
export function withdrawUntil(held: HeldSubscription | null, now = Date.now()): number | null {
	if (held?.source !== 'stripe' || !held.startedAt || held.entitledUntil <= now) return null;
	const until = held.startedAt + WITHDRAWAL_MS;
	return until > now ? until : null;
}

function toSubscription(held: HeldSubscription | null): BillingStatus['subscription'] {
	if (!held) return null;
	return {
		planId: held.planId,
		source: held.source,
		periodEnd: held.periodEnd,
		entitledUntil: held.entitledUntil,
		renews: held.renews,
		workspaces: held.workspaces,
		withdrawUntil: withdrawUntil(held)
	};
}

/**
 * What is for sale, and what the account holds; plans only for a caller that is
 * not signed in. Null when there is nothing to say: no plan is sold, and the
 * account holds none. A held plan that is no longer sold is listed for its
 * holder, without a price, under the name it was sold by.
 */
export async function billingStatus(
	config: BillingConfig,
	accountId: string | null
): Promise<BillingStatus | null> {
	// Prices come from Stripe. When it cannot be asked the plans are still shown,
	// without a web price, so an App Store purchase and a held plan stay readable.
	const prices = await planPrices(config).catch((error) => {
		console.error(
			JSON.stringify({
				level: 'error',
				event: 'billing_prices_unavailable',
				message: error instanceof Error ? error.message : 'Prices could not be read'
			})
		);
		return new Map() as Awaited<ReturnType<typeof planPrices>>;
	});
	const plans: BillingPlan[] = config.plans.map((plan) => {
		const listed = prices.get(plan.id) ?? {};
		return {
			...plan,
			prices: Object.fromEntries(
				Object.entries(listed).map(([interval, { amount, currency, taxExclusive }]) => [
					interval,
					{ amount, currency, taxExclusive }
				])
			)
		};
	});
	const [settings, held] = await Promise.all([
		getRuntimeSettings(),
		accountId ? getBillingStore().subscriptionOf(accountId) : null
	]);
	if (held && !plans.some((plan) => plan.id === held.planId))
		plans.push({
			id: held.planId,
			name: held.planId.charAt(0).toUpperCase() + held.planId.slice(1),
			bytes: held.maxBytes,
			prices: {}
		});
	if (!plans.length) return null;
	return {
		plans,
		freeBytes: settings.maxAccountBytes,
		maxWorkspaces: config.maxWorkspaces,
		appleBundleIds: config.appleBundleIds,
		subscription: toSubscription(held)
	};
}

/** Said when a billing route fails for a reason that is not the caller's. */
export function billingFailure(event: string, error: unknown): Response {
	console.error(
		JSON.stringify({
			level: 'error',
			event,
			message: error instanceof Error ? error.message : 'Billing request failed'
		})
	);
	return privateResponse({ error: 'Billing is temporarily unavailable' }, 503);
}
