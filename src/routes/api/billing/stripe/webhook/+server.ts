import type { RequestHandler } from './$types';
import { billingConfig } from '#lib/server/billing/config.js';
import { billingFailure, notSold } from '#lib/server/billing/service.js';
import { getBillingStore } from '#lib/server/billing/store.js';
import { applyStripeEvent, verifyWebhook } from '#lib/server/billing/stripe.js';
import { InvalidRequestBody, readTextBody } from '#lib/server/request.js';

const MAX_REQUEST_BYTES = 512_000;

/**
 * Stripe reports here when a checkout is paid and whenever a subscription
 * changes. Its signature over the body as sent is the only thing that admits a
 * message, and one without it is refused before anything is read or written.
 * Stripe sends an event again until it is answered 2xx.
 */
export const POST: RequestHandler = async ({ request }) => {
	const config = billingConfig();
	if (!config.stripe) return notSold();
	// The signature covers the bytes as sent, so the body is read as text.
	let body: string;
	try {
		body = await readTextBody(request, MAX_REQUEST_BYTES);
	} catch (error) {
		if (error instanceof InvalidRequestBody)
			return Response.json({ error: error.message }, { status: 400 });
		throw error;
	}
	const event = await verifyWebhook(
		body,
		request.headers.get('stripe-signature'),
		config.stripe.webhookSecret
	);
	if (!event) return Response.json({ error: 'Not signed by Stripe' }, { status: 400 });
	try {
		await applyStripeEvent(event, config, getBillingStore());
		return new Response(null, { status: 200 });
	} catch (error) {
		return billingFailure('billing_stripe_event_failed', error);
	}
};
