import type { RequestHandler } from './$types';
import { getPairingSessions } from '#lib/server/pairingSessions.js';
import { readJsonBody } from '#lib/server/request.js';
import { clientAddress, getPublicApiLimiter, rateLimitResponse } from '#lib/server/rateLimit.js';
import { isPairingRole } from '#lib/pairingProtocol.js';

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const limited = await getPublicApiLimiter().check(`pair:${clientAddress(getClientAddress)}`, {
		capacity: 60,
		refillWindowMs: 60_000
	});
	if (!limited.allowed) return rateLimitResponse(limited);
	let body: { codeTag?: unknown; role?: unknown; publicKey?: unknown };
	try {
		body = (await readJsonBody(request, 16_384)) as typeof body;
	} catch {
		return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
	}
	if (
		typeof body.codeTag !== 'string' ||
		!/^[0-9a-f]{64}$/.test(body.codeTag) ||
		!isPairingRole(body.role) ||
		typeof body.publicKey !== 'string' ||
		!/^[A-Za-z0-9_-]{43}$/.test(body.publicKey)
	)
		return Response.json({ error: 'Invalid pairing request' }, { status: 400 });
	try {
		return Response.json(await getPairingSessions().start(body.codeTag, body.role, body.publicKey));
	} catch (error) {
		console.error('[sync] pair start failed:', error);
		return Response.json(
			{ error: 'Pairing rendezvous is busy' },
			{ status: 503, headers: { 'retry-after': '2' } }
		);
	}
};
