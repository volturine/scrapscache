import type { RequestHandler } from './$types';
import {
	AppleVerificationError,
	stateFromNotification,
	verifyAppleJws
} from '#lib/server/billing/apple.js';
import { billingConfig } from '#lib/server/billing/config.js';
import { billingFailure, notSold } from '#lib/server/billing/service.js';
import { getBillingStore } from '#lib/server/billing/store.js';
import { InvalidRequestBody, readJsonBody } from '#lib/server/request.js';

const MAX_REQUEST_BYTES = 128_000;

/**
 * App Store Server Notifications, version 2: the App Store says here when a
 * subscription renews, lapses, is cancelled or is refunded. Its signature is
 * the only thing that admits a message, so anyone may call this and only Apple
 * is heard. A message that is not Apple's is refused before anything is read or
 * written, which costs less than counting it. The App Store sends a message
 * again until it is answered 200.
 */
export const POST: RequestHandler = async ({ request }) => {
	const config = billingConfig();
	if (!config.appleBundleIds.length) return notSold();
	let body: { signedPayload?: unknown };
	try {
		body = (await readJsonBody(request, MAX_REQUEST_BYTES)) as typeof body;
	} catch (error) {
		if (error instanceof InvalidRequestBody)
			return Response.json({ error: error.message }, { status: 400 });
		throw error;
	}
	let notification: Record<string, unknown>;
	try {
		notification = await verifyAppleJws(String(body.signedPayload ?? ''));
	} catch (error) {
		if (error instanceof AppleVerificationError)
			return Response.json({ error: 'Not signed by the App Store' }, { status: 400 });
		return billingFailure('billing_apple_notification_failed', error);
	}
	try {
		const state = await stateFromNotification(notification, config);
		if (state) await getBillingStore().record(state);
	} catch (error) {
		// A genuine message about something this server does not sell, such as a
		// product of another app of the same team: taken, so it is not sent again.
		if (!(error instanceof AppleVerificationError))
			return billingFailure('billing_apple_notification_failed', error);
		console.warn(
			JSON.stringify({
				level: 'warn',
				event: 'billing_apple_notification_ignored',
				type: String(notification.notificationType ?? ''),
				message: error.message
			})
		);
	}
	return new Response(null, { status: 200 });
};
