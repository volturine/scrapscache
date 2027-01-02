import type { RequestHandler } from './$types';
import {
	billingCaller,
	billingFailure,
	privateResponse,
	withdrawUntil
} from '#lib/server/billing/service.js';
import { getBillingStore } from '#lib/server/billing/store.js';
import { StripeError, withdraw } from '#lib/server/billing/stripe.js';

/** Tell the operator what a withdrawal leaves for them to do in Stripe. */
function leftToOperator(event: string, todo: string, subscription: string, receivedAt: number) {
	console.error(
		JSON.stringify({
			level: 'error',
			event,
			message: `A buyer withdrew from this subscription. ${todo}`,
			subscription,
			receivedAt
		})
	);
}

/**
 * A buyer's statement that they withdraw from a plan bought on the web, which
 * the law lets them make for 14 days and asks a seller to take online. A
 * workspace's first is carried out at once: the payment is refunded in full
 * and the plan ends. The answer says when the statement was received, whether
 * the refund was made and whether the plan ended; whatever was not done is left
 * to the operator, as is every later withdrawal of the same workspace, so that
 * buying and withdrawing over and over is not a way to free storage. A purchase
 * in the iPhone app is Apple's sale, and is withdrawn from at Apple.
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
		if (await store.hasWithdrawn(accountId)) {
			leftToOperator(
				'billing_withdrawal_repeated',
				'It is not the first for this workspace: check it, then end and refund it in Stripe.',
				held.externalId,
				receivedAt
			);
			return privateResponse({ receivedAt, refunded: false, ended: false });
		}
		try {
			const { pending, ended } = await withdraw(config, store, {
				externalId: held.externalId,
				customerId: held.customerId
			});
			await store.noteWithdrawal(held.id, receivedAt);
			if (pending)
				leftToOperator(
					'billing_withdrawal_payment_pending',
					'A payment was still on its way and could not be refunded: refund it in Stripe once it arrives.',
					held.externalId,
					receivedAt
				);
			if (!ended)
				leftToOperator(
					'billing_withdrawal_not_ended',
					'It was refunded, but Stripe did not end it: end it in Stripe.',
					held.externalId,
					receivedAt
				);
			return privateResponse({ receivedAt, refunded: !pending, ended });
		} catch (error) {
			// Stripe could not be asked: nothing was received, and the buyer tries again.
			if (!(error instanceof StripeError) || error.passing) throw error;
			// Stripe refuses this server. The statement stands all the same.
			leftToOperator(
				'billing_withdrawal_not_carried_out',
				`${error.message}: end it and refund it in Stripe.`,
				held.externalId,
				receivedAt
			);
			return privateResponse({ receivedAt, refunded: false, ended: false });
		}
	} catch (error) {
		return billingFailure('billing_withdrawal_failed', error);
	}
};
