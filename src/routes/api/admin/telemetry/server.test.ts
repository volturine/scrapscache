import { afterEach, describe, expect, it, vi } from 'vitest';
import { privateEnv } from '../../../../tests/env';

const mocks = vi.hoisted(() => ({
	limit: vi.fn<() => { allowed: boolean }>(() => ({ allowed: true })),
	queryTelemetry: vi.fn(async () => ({
		available: true,
		throttledNow: 0,
		activity: null,
		http: []
	}))
}));

vi.mock('#lib/server/rateLimit.js', () => ({
	checkAdminApiLimit: () => mocks.limit(),
	rateLimitResponse: () => new Response(null, { status: 429 })
}));
vi.mock('#lib/server/telemetryQuery.js', () => ({ queryTelemetry: mocks.queryTelemetry }));

import { GET } from './+server';

function get(token?: string): Promise<Response> {
	return (
		GET as unknown as (event: { request: Request; getClientAddress(): string }) => Promise<Response>
	)({
		request: new Request('https://example.test/api/admin/telemetry', {
			...(token ? { headers: { authorization: `Bearer ${token}` } } : {})
		}),
		getClientAddress: () => '203.0.113.4'
	});
}

describe('admin telemetry endpoint', () => {
	afterEach(() => {
		delete privateEnv.SCRAPSCACHE_ADMIN_TOKEN;
		vi.clearAllMocks();
	});

	it('returns the report for the configured admin token', async () => {
		privateEnv.SCRAPSCACHE_ADMIN_TOKEN = 'admin-token';
		const response = await get('admin-token');

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ available: true });
		expect(response.headers.get('cache-control')).toBe('no-store');
	});

	it('hides itself from anyone without the token, and when none is set', async () => {
		privateEnv.SCRAPSCACHE_ADMIN_TOKEN = 'admin-token';
		expect((await get('wrong-token')).status).toBe(404);
		expect((await get()).status).toBe(404);

		delete privateEnv.SCRAPSCACHE_ADMIN_TOKEN;
		expect((await get('admin-token')).status).toBe(404);
		expect(mocks.queryTelemetry).not.toHaveBeenCalled();
	});

	it('throttles before it authenticates', async () => {
		privateEnv.SCRAPSCACHE_ADMIN_TOKEN = 'admin-token';
		mocks.limit.mockReturnValueOnce({ allowed: false });

		expect((await get('admin-token')).status).toBe(429);
		expect(mocks.queryTelemetry).not.toHaveBeenCalled();
	});
});
