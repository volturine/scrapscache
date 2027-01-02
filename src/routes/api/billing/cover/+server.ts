import type { RequestHandler } from './$types';
import { billingCaller, billingFailure, privateResponse } from '#lib/server/billing/service.js';
import { getBillingStore } from '#lib/server/billing/store.js';
import { getSyncAuth } from '#lib/server/syncAuth.js';
import { InvalidRequestBody, readJsonBody } from '#lib/server/request.js';

/**
 * Put this workspace under the subscription of another one. The device proves
 * it holds both: it is signed in to this workspace, and hands over its sign-in
 * to the one that has the plan. A subscription covers a few workspaces at most,
 * and a place is freed only when its workspace is removed from the cloud: a
 * workspace taken off a plan keeps what it stored, so places that could be
 * swapped at will would store any number of workspaces for one payment.
 */
export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const caller = await billingCaller(request, getClientAddress);
	if (caller instanceof Response) return caller;
	const { accountId, config } = caller;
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
		const result = await store.cover(accountId, held.id, config.maxWorkspaces);
		if (result === 'full')
			return privateResponse(
				{ error: `This plan already covers ${config.maxWorkspaces} workspaces` },
				409
			);
		return privateResponse({ covered: true });
	} catch (error) {
		return billingFailure('billing_cover_failed', error);
	}
};
