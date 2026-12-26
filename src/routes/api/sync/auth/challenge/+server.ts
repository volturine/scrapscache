import type { RequestHandler } from './$types';
import { getSyncAuth } from '#lib/server/syncAuth.js';
import { getSyncStore } from '#lib/server/syncStore.js';
import { ACCOUNT_ID_RE } from '#lib/server/pushWakes.js';
import { readJsonBody } from '#lib/server/request.js';
import { clientAddress, getPublicApiLimiter, rateLimitResponse } from '#lib/server/rateLimit.js';
import { retiredKeyResponse } from '#lib/server/retiredKey.js';

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const limited = await getPublicApiLimiter().check(`auth-ip:${clientAddress(getClientAddress)}`, {
		capacity: 30,
		refillWindowMs: 60_000
	});
	if (!limited.allowed) return rateLimitResponse(limited);
	let body: { accountId?: unknown };
	try {
		body = (await readJsonBody(request, 4_096)) as typeof body;
	} catch {
		return Response.json({ error: 'Invalid request' }, { status: 400 });
	}
	if (typeof body.accountId !== 'string' || !ACCOUNT_ID_RE.test(body.accountId)) {
		return Response.json({ error: 'Sync account not found' }, { status: 404 });
	}
	const store = getSyncStore();
	const credential = await store.getAuthCredential(body.accountId);
	if (!credential) {
		if (await store.isAccountRetired(body.accountId)) return retiredKeyResponse();
		return Response.json({ error: 'Sync account not found' }, { status: 404 });
	}
	return Response.json(await getSyncAuth().createSyncChallenge(body.accountId));
};
