import adapterCloudflare from '@sveltejs/adapter-cloudflare';
import adapterNode from '@sveltejs/adapter-node';
import adapterStatic from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { iosFloorPlugin } from './scripts/iosFloor.ts';

/**
 * Cloudflare Workers builds route server-side modules through Cloudflare-specific
 * implementations (D1, Queues, Workers runtime env) instead of the Node/SQLite ones.
 * The mapping is kept here so the rest of the application imports from the same
 * paths in both environments.
 */
const cloudflareModules = new Map([
	['#lib/server/db.js', './src/lib/server/cloudflare/db.ts'],
	['#lib/server/syncStore.js', './src/lib/server/cloudflare/syncStore.ts'],
	['#lib/server/pairingSessions.js', './src/lib/server/cloudflare/pairingSessions.ts'],
	['#lib/server/wakeTimer.js', './src/lib/server/cloudflare/wakeTimer.ts'],
	['#lib/server/apnsTransport.js', './src/lib/server/cloudflare/apnsTransport.ts'],
	['#lib/server/metrics.js', './src/lib/server/cloudflare/metrics.ts'],
	['#lib/server/adminDashboard.js', './src/lib/server/cloudflare/adminDashboard.ts'],
	['#lib/syncEventsTransport.js', './src/lib/cloudflare/syncEventsTransport.ts']
]);

/**
 * The iPhone app reaches whichever server its setting names, so its transport
 * asks that server rather than being chosen here.
 */
const capacitorModules = new Map([
	['#lib/syncEventsTransport.js', './src/lib/native/syncEventsTransport.ts'],
	// Excalidraw saves a file through this package's download link, which the
	// app's web view drops; the app's copy hands the file to the share sheet.
	['browser-fs-access', './src/lib/native/browserFsAccess.ts']
]);

const cloudflareResolvedModules = new Map(
	Array.from(cloudflareModules.entries()).map(([source, target]) => [
		fileURLToPath(
			new URL(source.replace('#lib', './src/lib').replace(/\.js$/, '.ts'), import.meta.url)
		),
		fileURLToPath(new URL(target, import.meta.url))
	])
);

const cloudflarePlatform: Plugin = {
	name: 'cloudflare-platform',
	enforce: 'pre',
	resolveId(source: string, importer: string | undefined) {
		const modules =
			process.env.DEPLOY_TARGET === 'cloudflare'
				? cloudflareModules
				: process.env.DEPLOY_TARGET === 'capacitor'
					? capacitorModules
					: null;
		const target = modules?.get(source);
		if (!target) return null;
		const path = fileURLToPath(new URL(target, import.meta.url));
		// A replacement may build on the module it replaces.
		return importer === path ? null : path;
	},
	load(id: string) {
		if (process.env.DEPLOY_TARGET !== 'cloudflare') return null;
		const target = cloudflareResolvedModules.get(id);
		return target ? `export * from ${JSON.stringify(target)};` : null;
	}
};

/**
 * The commit a build came from. SvelteKit otherwise stamps each build with the
 * current time, which lands inside a chunk and changes every hash that depends on
 * it, so two builds of the same commit could never be compared. Using the commit
 * makes the client bundle reproducible and names what is deployed.
 */
function buildVersion() {
	if (process.env.SCRAPSCACHE_BUILD_VERSION) return process.env.SCRAPSCACHE_BUILD_VERSION;

	try {
		return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
			.toString()
			.trim();
	} catch {
		// Container builds have no .git. A fixed value keeps them deterministic;
		// the published image carries its own provenance.
		return 'unversioned';
	}
}

/**
 * The iPhone app ships as two apps (ios/App/Dev.xcconfig): production, and a
 * development app that follows the dev Workers. IOS_VARIANT picks which one a
 * build is for, production when unset; here it names the server the app syncs
 * with until the user picks another. Other builds carry the production value
 * and never read it, since the web app talks to the origin it was loaded from.
 */
const IOS_DEFAULT_SERVERS: Record<string, string> = {
	prod: 'https://scrapscache.com',
	dev: 'https://dev.scrapscache.com'
};

function iosDefaultServer() {
	const variant = process.env.IOS_VARIANT || 'prod';
	const server = IOS_DEFAULT_SERVERS[variant];
	if (!server) throw new Error(`IOS_VARIANT must be dev or prod, not ${variant}`);
	return server;
}

/**
 * The Turnstile challenge origins of the hosted servers, production and
 * development, read from their configuration in wrangler.jsonc. The iPhone app
 * has no request time to add its server's challenge origin to frame-src, so it
 * may frame these and no other page: a self-hosted server that asks for its own
 * check is told apart in the app (#lib/turnstileOrigin) rather than allowed a
 * frame from anywhere, which a drawing's iframe element could also use.
 */
const HOSTED_CHALLENGE_ORIGINS = [
	...readFileSync(fileURLToPath(new URL('./wrangler.jsonc', import.meta.url)), 'utf8').matchAll(
		/"PUBLIC_TURNSTILE_ORIGIN":\s*"(https:\/\/[^"/]+)"/g
	)
].map((match) => match[1] as `https://${string}.${string}`);
if (HOSTED_CHALLENGE_ORIGINS.length === 0)
	throw new Error('wrangler.jsonc names no PUBLIC_TURNSTILE_ORIGIN for the hosted servers');

function cloudflareAdapter() {
	const adapter = adapterCloudflare();
	const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
	return {
		...adapter,
		async adapt(builder: Parameters<typeof adapter.adapt>[0]) {
			await adapter.adapt(builder);
			// adapter-cloudflare writes its build to .cloudflare/output for the `cf`
			// CLI, and `wrangler deploy` refuses to run while that folder exists. This
			// app deploys from the root wrangler.jsonc (main: cf/app.ts), which wraps
			// the built server to export AccountCoordinator and the queue handler, so
			// the server and assets move to where that config and cf/app.ts read them.
			const worker = path('./.cloudflare/output/v1/workers/default/');
			const target = path('./.svelte-kit/cloudflare/');
			rmSync(target, { recursive: true, force: true });
			mkdirSync(target, { recursive: true });
			renameSync(`${worker}bundle`, `${target}worker`);
			renameSync(`${worker}assets`, `${target}client`);
			rmSync(path('./.cloudflare/output'), { recursive: true, force: true });
		}
	};
}

const nodeTests = [
	'src/lib/model/**/*.test.ts',
	'src/lib/server/**/*.test.ts',
	'src/routes/api/**/*.test.ts',
	'src/tests/**/*.test.ts',
	'recipes/**/*.test.ts'
];

export default defineConfig({
	define: {
		__DEFAULT_SERVER_ORIGIN__: JSON.stringify(iosDefaultServer()),
		__APP_CHALLENGE_ORIGINS__: JSON.stringify(HOSTED_CHALLENGE_ORIGINS)
	},
	plugins: [
		cloudflarePlatform,
		sveltekit({
			// Every component in this app uses runes. Dependencies keep their own mode,
			// so a package still written in legacy syntax compiles as it ships.
			dynamicCompileOptions: ({ filename }) =>
				filename.includes('/node_modules/') ? undefined : { runes: true },
			preprocess: vitePreprocess(),
			adapter:
				process.env.DEPLOY_TARGET === 'cloudflare'
					? cloudflareAdapter()
					: process.env.DEPLOY_TARGET === 'capacitor'
						? // The iPhone app: the client-only pages as files, one HTML entry for
							// every route, and no server routes (the app names its server itself).
							adapterStatic({
								pages: 'build/ios',
								assets: 'build/ios',
								fallback: 'index.html',
								strict: false
							})
						: adapterNode(),
			version: { name: buildVersion() },
			// The app registers src/service-worker itself: once for the shell, and once
			// per synced workspace for its push subscription (see #lib/serviceWorker).
			serviceWorker: { register: false },
			csp: {
				// A prerendered entry cannot carry a nonce; the iPhone app's gets hashes.
				mode: process.env.DEPLOY_TARGET === 'capacitor' ? 'auto' : 'nonce',
				directives: {
					'default-src': ['self'],
					// No third-party script, ever: anything that runs here can read the sync
					// keys. Turnstile runs on its own origin, framed; see src/routes/turnstile.
					'script-src': ['self'],
					'style-src': ['self', 'unsafe-inline'],
					// The iPhone app reaches whichever server its setting names.
					'connect-src':
						process.env.DEPLOY_TARGET === 'capacitor' ? ['self', 'https:', 'wss:'] : ['self'],
					'img-src': ['self', 'data:', 'blob:'],
					'media-src': ['self', 'data:', 'blob:'],
					// Excalidraw lists its esm.sh copy after ours as a fallback for every font
					// (/fonts, see viteStaticCopy below), and Chrome logs a violation for each
					// blocked fallback when a canvas opens, even though ours loads. Fonts
					// cannot run code; the path keeps the allowance to Excalidraw's package.
					'font-src': ['self', 'https://esm.sh/@excalidraw/'],
					// Chrome's PDF viewer treats an iframe PDF as a plugin, so blob
					// frames need both frame-src and object-src. Third-party frames
					// stay blocked; the Turnstile challenge origin is added at request time
					// from configuration, because it differs per deployment. The iPhone
					// app has no request time: it lists the hosted servers' challenge
					// origins instead (HOSTED_CHALLENGE_ORIGINS), never a whole scheme.
					'frame-src':
						process.env.DEPLOY_TARGET === 'capacitor'
							? ['self', 'blob:', ...HOSTED_CHALLENGE_ORIGINS]
							: ['self', 'blob:'],
					'object-src': ['self', 'blob:'],
					'base-uri': ['none'],
					'form-action': ['self'],
					'frame-ancestors': ['none']
				}
			}
		}),

		// Excalidraw fetches its fonts from EXCALIDRAW_ASSET_PATH ('/') first and
		// its esm.sh copy only as a fallback. Serve the installed package's own copy,
		// so canvases work offline and the fonts match the version in the lockfile.
		// Runs in every command (build and dev) so the client bundle is never
		// stranded on external network calls.
		viteStaticCopy({
			targets: [
				{
					src: 'node_modules/@excalidraw/excalidraw/dist/prod/fonts/**/*.woff2',
					dest: 'fonts',
					// Drop node_modules/@excalidraw/excalidraw/dist/prod/fonts, keep the family folder.
					rename: { stripBase: 6 }
				}
			]
		}),
		iosFloorPlugin()
	],
	build: {
		// Keep imported fonts as same-origin files to match font-src 'self'.
		assetsInlineLimit: (filePath) => (/\.(?:woff2?|ttf|otf)$/i.test(filePath) ? false : undefined),
		rolldownOptions: {
			onLog(level, log, handler) {
				// Excalidraw's React dependencies (Radix, Jotai) open with "use client",
				// a React Server Components boundary. Bundled for the browser it has
				// nothing to preserve, so the warning is noise; other directives and
				// our own code still warn.
				if (
					log.code === 'MODULE_LEVEL_DIRECTIVE' &&
					log.message.includes('"use client"') &&
					log.message.includes('node_modules/')
				)
					return;
				handler(level, log);
			}
		}
	},
	server: {
		watch: {
			// Don't reload the page when the sync server writes to sync-data/.
			ignored: ['**/sync-data/**']
		}
	},
	resolve: {
		// Excalidraw's index.css export only matches development/production.
		conditions: ['browser', 'development|production'],
		alias: [
			{
				find: 'styled-system',
				replacement: fileURLToPath(new URL('./styled-system', import.meta.url))
			},
			{
				find: '$panda',
				replacement: fileURLToPath(new URL('./panda', import.meta.url))
			}
		]
	},
	test: {
		globals: true,
		setupFiles: ['src/tests/setup.ts'],
		// A hang still fails; a busy machine does not. Five seconds, the default, was
		// short enough that the slowest renders timed out whenever other work ran.
		testTimeout: 20_000,
		alias: {
			// The Workers runtime module exists only inside workerd; the Cloudflare
			// modules under test read their bindings through mocks instead.
			'cloudflare:workers': fileURLToPath(
				new URL('./src/tests/cloudflareWorkers.ts', import.meta.url)
			)
		},
		// Server and tooling tests touch no DOM, and starting jsdom costs each file
		// more than most of them take to run.
		projects: [
			{
				extends: true,
				test: { name: 'node', environment: 'node', include: nodeTests }
			},
			{
				extends: true,
				test: {
					name: 'dom',
					environment: 'jsdom',
					include: ['src/**/*.test.ts'],
					exclude: nodeTests
				}
			}
		]
	}
});
