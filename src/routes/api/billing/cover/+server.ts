import type { RequestHandler } from './$types';
import { billingCaller, billingFailure, privateResponse } from '#lib/server/billing/service.js';
import { getBillingStore } from '#lib/server/billing/store.js';
import { getSyncAuth } from '#lib/server/syncAuth.js';
import { InvalidRequestBody, readJsonBody } from '#lib/server/request.js';

/**
 * Put this workspace under the subscription of another one. The device proves
 * it holds both: it is signed in to this workspace, and hands over its sign-in
 * to the one that has the plan. A plan's size is one amount for every workspace
 * under it, so any number may join. A workspace leaves a plan only when it is
 * removed from the cloud: one taken off keeps what it stored, so workspaces that
 * could be swapped at will would store any amount for one payment.
 */
export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const caller = await billingCaller(request, getClientAddress);
	if (caller instanceof Response) return caller;
	const { accountId } = caller;
	let body: { from?: unknown };
	try {
		body = (await readJsonBody(request, 1_000)) as typeof body;
	} catch (error) {
		if (error instanceof InvalidRequestBody) return privateResponse({ error: error.message }, 400);
		throw error;
	}
	try {
		const holder =
			typeof body.from === 'string' ? await getSyncAuth().authenticateSyncToken(body.from) : null;
		if (!holder || holder.accountId === accountId)
			return privateResponse({ error: 'Invalid sync session' }, 401);
		const store = getBillingStore();
		const held = await store.subscriptionOf(holder.accountId);
		if (!held || held.entitledUntil <= Date.now())
			return privateResponse({ error: 'That workspace has no plan' }, 404);
		if ((await store.cover(accountId, held.id)) === 'full')
			return privateResponse(
				{ error: 'This workspace holds more than the plan has room for' },
				409
			);
		return privateResponse({ covered: true });
	} catch (error) {
		return billingFailure('billing_cover_failed', error);
	}
};
