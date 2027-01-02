import type { RequestHandler } from './$types';
import { AppleVerificationError, stateFromPurchase } from '#lib/server/billing/apple.js';
import {
	billingCaller,
	billingFailure,
	billingStatus,
	privateResponse
} from '#lib/server/billing/service.js';
import { getBillingStore } from '#lib/server/billing/store.js';
import { InvalidRequestBody, readJsonBody } from '#lib/server/request.js';

const MAX_REQUEST_BYTES = 64_000;

/**
 * The iPhone app hands over what the App Store signed for a purchase, and this
 * workspace goes under that subscription. The same call restores a purchase on
 * a new phone, and brings a plan to another workspace of the same buyer.
 */
export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const caller = await billingCaller(request, getClientAddress);
	if (caller instanceof Response) return caller;
	const { accountId, config } = caller;
	if (!config.appleBundleIds.length)
		return privateResponse({ error: 'App Store purchases are not taken here' }, 404);
	let body: { signedTransaction?: unknown; signedRenewal?: unknown };
	try {
		body = (await readJsonBody(request, MAX_REQUEST_BYTES)) as typeof body;
	} catch (error) {
		if (error instanceof InvalidRequestBody) return privateResponse({ error: error.message }, 400);
		throw error;
	}
	if (typeof body.signedTransaction !== 'string')
		return privateResponse({ error: 'No purchase was sent' }, 400);
	try {
		const state = await stateFromPurchase(
			body.signedTransaction,
			typeof body.signedRenewal === 'string' ? body.signedRenewal : undefined,
			config
		);
		const store = getBillingStore();
		const id = await store.record(state);
		if (!(await store.find(id)))
			return privateResponse({ error: 'This plan is not sold here' }, 404);
		const result = await store.cover(accountId, id, config.maxWorkspaces);
		if (result === 'full')
			return privateResponse(
				{ error: `This plan already covers ${config.maxWorkspaces} workspaces` },
				409
			);
		return privateResponse(await billingStatus(config, accountId));
	} catch (error) {
		if (error instanceof AppleVerificationError)
			return privateResponse({ error: 'The purchase could not be verified' }, 400);
		return billingFailure('billing_apple_purchase_failed', error);
	}
};
