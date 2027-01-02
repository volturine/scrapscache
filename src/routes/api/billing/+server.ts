import type { RequestHandler } from './$types';
import { billingConfig } from '#lib/server/billing/config.js';
import {
	billingFailure,
	billingStatus,
	notSold,
	overAddressLimit,
	privateResponse
} from '#lib/server/billing/service.js';
import { getSyncAuth } from '#lib/server/syncAuth.js';

/**
 * The plans this server sells and, for a signed-in workspace, the subscription
 * that covers it. 404 on a server that sells none, which is how the app knows
 * to show nothing about plans.
 */
export const GET: RequestHandler = async ({ request, getClientAddress }) => {
	const limited = await overAddressLimit(getClientAddress);
	if (limited) return limited;
	const config = billingConfig();
	if (!config.plans.length) return notSold();
	try {
		const accountId = request.headers.has('authorization')
			? await getSyncAuth().authenticateSyncRequest(request)
			: null;
		if (request.headers.has('authorization') && !accountId)
			return privateResponse({ error: 'Invalid sync session' }, 401);
		return privateResponse(await billingStatus(config, accountId));
	} catch (error) {
		return billingFailure('billing_status_failed', error);
	}
};
