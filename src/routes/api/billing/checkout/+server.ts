import type { RequestHandler } from './$types';
import { BILLING_INTERVALS, type BillingInterval } from '#lib/billing.js';
import { planById } from '#lib/server/billing/config.js';
import { billingCaller, billingFailure, privateResponse } from '#lib/server/billing/service.js';
import { getBillingStore } from '#lib/server/billing/store.js';
import { createCheckout } from '#lib/server/billing/stripe.js';
import { configuredOrigin } from '#lib/server/publicOrigin.js';
import { InvalidRequestBody, readJsonBody } from '#lib/server/request.js';

/**
 * Start a web checkout for a plan. The answer is the payment provider's page to
 * open; the plan applies once the provider reports the payment
 * (/api/billing/stripe/webhook), not when the buyer comes back.
 */
export const POST: RequestHandler = async ({ request, url, getClientAddress }) => {
	const caller = await billingCaller(request, getClientAddress);
	if (caller instanceof Response) return caller;
	const { accountId, config } = caller;
	if (!config.stripe) return privateResponse({ error: 'Plans are not sold on the web here' }, 404);
	let body: { planId?: unknown; interval?: unknown };
	try {
		body = (await readJsonBody(request, 1_000)) as typeof body;
	} catch (error) {
		if (error instanceof InvalidRequestBody) return privateResponse({ error: error.message }, 400);
		throw error;
	}
	const plan = typeof body.planId === 'string' ? planById(config, body.planId) : undefined;
	const interval = BILLING_INTERVALS.find((candidate) => candidate === body.interval) as
		BillingInterval | undefined;
	if (!plan || !interval) return privateResponse({ error: 'Unknown plan' }, 400);
	try {
		const store = getBillingStore();
		const held = await store.subscriptionOf(accountId);
		// Two subscriptions for one workspace would both be charged, and a workspace
		// stays under the one that lasts longer. A plan that was set to end is
		// taken up again where it is managed.
		if (held && held.entitledUntil > Date.now())
			return privateResponse({ error: 'This workspace already has a plan' }, 409);
		const origin = configuredOrigin() ?? url.origin;
		const checkoutUrl = await createCheckout(config, {
			planId: plan.id,
			interval,
			checkoutId: await store.startCheckout(accountId),
			returnUrl: (outcome) => `${origin}/#plan=${outcome}`
		});
		if (!checkoutUrl) return privateResponse({ error: 'This plan cannot be bought now' }, 409);
		return privateResponse({ url: checkoutUrl });
	} catch (error) {
		return billingFailure('billing_checkout_failed', error);
	}
};
