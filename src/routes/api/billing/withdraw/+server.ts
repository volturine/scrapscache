import type { RequestHandler } from './$types';
import {
	billingCaller,
	billingFailure,
	privateResponse,
	withdrawUntil
} from '#lib/server/billing/service.js';
import { getBillingStore } from '#lib/server/billing/store.js';
import { StripeError, withdraw } from '#lib/server/billing/stripe.js';

/**
 * A buyer's statement that they withdraw from a plan bought on the web, which
 * the law lets them make for 14 days and asks a seller to take online. It is
 * carried out at once: the payment is refunded in full and the plan ends. The
 * answer says when the statement was received. A purchase in the iPhone app is
 * Apple's sale, and is withdrawn from at Apple.
 */
export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const caller = await billingCaller(request, getClientAddress);
	if (caller instanceof Response) return caller;
	const { accountId, config } = caller;
	try {
		const store = getBillingStore();
		const held = await store.subscriptionOf(accountId);
		if (!held?.customerId || !config.stripe || !withdrawUntil(held))
			return privateResponse({ error: 'This plan cannot be withdrawn from here' }, 409);
		const receivedAt = Date.now();
		try {
			await withdraw(config, store, { externalId: held.externalId, customerId: held.customerId });
			return privateResponse({ receivedAt, refunded: true });
		} catch (error) {
			// Stripe could not be asked: nothing was received, and the buyer tries again.
			if (!(error instanceof StripeError) || error.passing) throw error;
			// Stripe refuses this server. The statement stands all the same, so the
			// operator is told to carry it out by hand.
			console.error(
				JSON.stringify({
					level: 'error',
					event: 'billing_withdrawal_not_carried_out',
					message: `${error.message}. A buyer withdrew from this subscription: end it and refund it in Stripe.`,
					subscription: held.externalId,
					receivedAt
				})
			);
			return privateResponse({ receivedAt, refunded: false });
		}
	} catch (error) {
		return billingFailure('billing_withdrawal_failed', error);
	}
};
