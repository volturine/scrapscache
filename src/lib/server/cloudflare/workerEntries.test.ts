import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

/**
 * workerd treats every named export of a Worker's entry module as an entrypoint,
 * so anything but a handler or a Durable Object class stops the Worker from
 * starting. Deploys accept it; the failure appears only at runtime.
 */
describe('Worker entry modules', () => {
	it.each(['../../../../cf/reminders', '../../../../cf/cron', '../../../../cf/admin'])(
		'%s exports only classes and its default handler',
		async (path) => {
			const entry = (await import(path)) as Record<string, unknown>;
			for (const [name, value] of Object.entries(entry)) {
				if (name === 'default') expect(typeof value).toBe('object');
				else expect([name, typeof value]).toEqual([name, 'function']);
			}
		}
	);

	it('re-exports only the coordinator class from the app entry', () => {
		// The app entry imports the generated build, so its exports are read from source.
		const source = readFileSync('cf/app.ts', 'utf8');
		const named = [...source.matchAll(/^export\s+(?!default\b)(.*)$/gm)].map((match) => match[1]);
		expect(named).toEqual(["{ AccountCoordinator } from './accountCoordinator';"]);
	});

	it('keeps the app Worker entry and Wrangler config aligned with adapter-cloudflare output', async () => {
		const parseJsonc = (path: string) =>
			JSON.parse(
				readFileSync(path, 'utf8')
					.split('\n')
					.filter((line) => !line.trim().startsWith('//'))
					.join('\n')
			) as {
				name?: string;
				main?: string;
				compatibility_date?: string;
				compatibility_flags?: string[];
				assets?: { binding?: string; directory?: string };
			};

		const appSource = readFileSync('cf/app.ts', 'utf8');
		const rootConfig = parseJsonc('wrangler.jsonc');
		const { default: adapterConfig } = await import('../../../../cloudflare.config');

		expect(appSource).toContain("from '../.svelte-kit/cloudflare/worker/index.js'");
		expect(rootConfig.main).toBe('cf/app.ts');
		// The adapter binds its assets as ASSETS when cloudflare.config.ts names none.
		expect(rootConfig.assets).toEqual({
			binding: 'ASSETS',
			directory: '.svelte-kit/cloudflare/client'
		});
		expect(adapterConfig.worker).toEqual({
			name: rootConfig.name,
			compatibilityDate: rootConfig.compatibility_date,
			compatibilityFlags: rootConfig.compatibility_flags
		});
	});

	it('sends the maintenance tick as JSON, which SvelteKit does not treat as a form', async () => {
		const { default: cron } = (await import('../../../../cf/cron')) as {
			default: { scheduled(controller: unknown, env: unknown, context: unknown): void };
		};
		const fetch = vi.fn(async (_request: Request) => new Response(null, { status: 200 }));
		const pending: Promise<unknown>[] = [];
		cron.scheduled(
			{},
			{ APP: { fetch }, SCRAPSCACHE_TICK_SECRET: 'secret' },
			{ waitUntil: (promise: Promise<unknown>) => pending.push(promise) }
		);
		await Promise.all(pending);

		const request = fetch.mock.calls[0][0];
		expect(request.method).toBe('POST');
		expect(request.headers.get('content-type')).toBe('application/json');
		expect(request.headers.get('authorization')).toBe('Bearer secret');
	});

	it('hands the app the admin API as it arrived, and nothing else', async () => {
		const { default: admin } = (await import('../../../../cf/admin')) as {
			default: { fetch(request: Request, env: unknown): Promise<Response> | Response };
		};
		const fetch = vi.fn(async (_request: Request) => new Response('from app'));
		const env = { APP: { fetch } };

		const request = new Request('https://admin.example.test/api/admin/status', {
			headers: { 'cf-access-jwt-assertion': 'signed' }
		});
		expect(await (await admin.fetch(request, env)).text()).toBe('from app');
		expect(fetch.mock.calls[0][0]).toBe(request);
		expect(
			await (await admin.fetch(new Request('https://admin.example.test/metrics'), env)).text()
		).toBe('from app');

		for (const path of ['/admin', '/admin/', '/admin/accounts']) {
			const moved = await admin.fetch(new Request(`https://admin.example.test${path}`), env);
			expect([moved.status, moved.headers.get('location')], path).toEqual([308, '/']);
		}

		for (const path of ['/api/sync/v2/delta', '/api/administer', '/', '/privacy'])
			expect(
				(await admin.fetch(new Request(`https://admin.example.test${path}`), env)).status
			).toBe(404);
		expect(fetch).toHaveBeenCalledTimes(2);
	});
});
