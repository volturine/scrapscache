import type { RequestHandler } from './$types';
import { billingCaller, billingFailure, privateResponse } from '#lib/server/billing/service.js';
import { getBillingStore } from '#lib/server/billing/store.js';
import { createPortal } from '#lib/server/billing/stripe.js';
import { configuredOrigin } from '#lib/server/publicOrigin.js';

/**
 * Open the payment provider's own pages for a subscription bought on the web:
 * the card, the invoices, cancelling. An App Store subscription is managed in
 * the App Store, so there is nothing to open for one.
 */
export const POST: RequestHandler = async ({ request, url, getClientAddress }) => {
	const caller = await billingCaller(request, getClientAddress);
	if (caller instanceof Response) return caller;
	const { accountId, config } = caller;
	try {
		const held = await getBillingStore().subscriptionOf(accountId);
		if (held?.source !== 'stripe' || !held.customerId || !config.stripe)
			return privateResponse({ error: 'This plan is not managed here' }, 404);
		const portalUrl = await createPortal(
			config,
			held.customerId,
			`${configuredOrigin() ?? url.origin}/#plan=managed`
		);
		return portalUrl
			? privateResponse({ url: portalUrl })
			: privateResponse({ error: 'This plan is not managed here' }, 404);
	} catch (error) {
		return billingFailure('billing_portal_failed', error);
	}
};
