import type { RequestHandler } from './$types';
import { getSyncStore } from '#lib/server/syncStore.js';
import { getSyncAuth } from '#lib/server/syncAuth.js';
import { clientAddress, getPublicApiLimiter, rateLimitResponse } from '#lib/server/rateLimit.js';
import { billingConfig } from '#lib/server/billing/config.js';
import { getBillingStore } from '#lib/server/billing/store.js';
import { StripeError, stopRenewal } from '#lib/server/billing/stripe.js';

/**
 * A web subscription that covers only this account would go on charging for
 * storage nobody can reach, so it is set to end with its paid period before the
 * account goes. If Stripe cannot be reached the account stays, and the deletion
 * is tried again. An App Store subscription can only be cancelled by its buyer,
 * in the App Store, and can be used for another workspace.
 */
async function stopSoleSubscription(accountId: string): Promise<void> {
	const config = billingConfig();
	if (!config.stripe) return;
	const held = await getBillingStore().subscriptionOf(accountId);
	if (held?.source !== 'stripe' || held.workspaces > 1 || !held.renews) return;
	if (held.entitledUntil <= Date.now()) return;
	try {
		await stopRenewal(config, held.externalId);
	} catch (error) {
		// Stripe could not be reached or is limiting requests: the deletion is tried again.
		if (!(error instanceof StripeError) || error.passing) throw error;
		// Stripe refuses this server (a key that was revoked or lacks the right):
		// trying again changes nothing, and a person's data is not kept against
		// their wish over it. The operator is told to cancel by hand.
		console.error(
			JSON.stringify({
				level: 'error',
				event: 'billing_renewal_not_stopped',
				message: `${error.message}. A deleted workspace's subscription still renews: cancel it in Stripe.`,
				subscription: held.externalId
			})
		);
	}
}

export const DELETE: RequestHandler = async ({ request, getClientAddress }) => {
	const limited = await getPublicApiLimiter().check(
		`delete-account:${clientAddress(getClientAddress)}`,
		{
			capacity: 5,
			refillWindowMs: 60 * 60 * 1000
		}
	);
	if (!limited.allowed) return rateLimitResponse(limited);
	const accountId = await getSyncAuth().authenticateSyncRequest(request);
	if (!accountId) return Response.json({ error: 'Account could not be deleted' }, { status: 401 });
	try {
		await stopSoleSubscription(accountId);
		const store = getSyncStore();
		// Deleting cloud data retires the key: any device still holding it, a lost
		// one included, is told to make a new key instead of recreating this account.
		await store.retireAccount(accountId);
		await store.deleteAccount(accountId);
		return new Response(null, { status: 204 });
	} catch (error) {
		console.error(
			JSON.stringify({
				level: 'error',
				event: 'account_deletion_failed',
				message: error instanceof Error ? error.message : 'Account deletion failed'
			})
		);
		return Response.json({ error: 'Sync storage is temporarily unavailable' }, { status: 503 });
	}
};
