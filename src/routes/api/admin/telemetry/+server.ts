import type { RequestHandler } from './$types';
import { requireAdmin } from '#lib/server/adminAuth.js';
import { queryTelemetry } from '#lib/server/telemetryQuery.js';

/** Request counts and operational counters since the server started, where this
 * deployment keeps them. Aggregates only, same as the rest of the admin API. */
export const GET: RequestHandler = async ({ request, getClientAddress }) => {
	const rejected = await requireAdmin(request, getClientAddress);
	if (rejected) return rejected;
	return Response.json(await queryTelemetry(), {
		headers: { 'cache-control': 'no-store' }
	});
};
