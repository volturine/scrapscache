import { describe, expect, it } from 'vitest';
import { checkDockerfile, checkRepository, checkSource } from '../../scripts/repoGuard.ts';

describe('repoGuard', () => {
	it('passes on the current repository with zero violations', () => {
		expect(checkRepository(process.cwd())).toEqual([]);
	});

	it('catches post-Safari-16.4 JS APIs in client code but ignores strings and comments', () => {
		const bad = checkSource(
			'src/lib/example.ts',
			'const d = Promise.withResolvers();\nconst g = Object.groupBy([], () => "a");'
		);
		expect(bad.map((v) => v.rule)).toEqual([
			'ios-16-4/no-post-16-4-api',
			'ios-16-4/no-post-16-4-api'
		]);

		const safe = checkSource(
			'src/lib/example.ts',
			'// Promise.withResolvers()\nexport const note = "Object.groupBy";'
		);
		expect(safe).toEqual([]);
	});

	it('catches post-Safari-16.4 HTML attributes in Svelte templates', () => {
		const bad = checkSource(
			'src/lib/components/Demo.svelte',
			'<dialog closedby="any"></dialog><div popover="auto"></div>'
		);
		expect(bad.map((v) => v.rule)).toEqual([
			'ios-16-4/no-post-16-4-markup',
			'ios-16-4/no-post-16-4-markup'
		]);
	});

	it('catches Panda contract violations in Svelte and style files', () => {
		const svelteBad = checkSource(
			'src/lib/components/Demo.svelte',
			`<script lang="ts">
				import { css, cva } from 'styled-system/css';
				const box = css({ _hover: { opacity: 1 }, transition: 'all 150ms' });
				const badge = cva({ base: {} });
			</script>
			<style>.x { color: red; }</style>
			<div class={box}>{badge()}</div>`
		);
		expect(svelteBad.map((v) => v.rule)).toEqual([
			'panda/no-svelte-style-block',
			'panda/no-svelte-style-contracts',
			'panda/no-raw-hover',
			'panda/no-transition-all',
			'panda/no-svelte-style-contracts'
		]);

		const hexBad = checkSource(
			'panda/styles.ts',
			`export const card = { color: '#ff00aa', anchorName: '--a' };`
		);
		expect(hexBad.map((v) => v.rule)).toEqual(['panda/no-raw-hex', 'ios-16-4/no-css-anchor']);

		const okHoverable = checkSource(
			'panda/styles.ts',
			`export const card = { _hoverable: { bg: 'scrapscache.hover' }, transition: 'opacity 150ms' };`
		);
		expect(okHoverable).toEqual([]);
	});

	it('checks expressions in Svelte markup like code in a script', () => {
		const bad = checkSource(
			'src/lib/components/Demo.svelte',
			`{#each rows as row}
				<button
					class={css({ _hover: { opacity: 1 }, transition: 'all 1s' })}
					onclick={() => console.log(syncKey)}>{row}</button>
			{/each}`
		);
		expect(bad.map((v) => [v.line, v.rule])).toEqual([
			[3, 'panda/no-raw-hover'],
			[3, 'panda/no-transition-all'],
			[4, 'privacy/no-sensitive-console-log']
		]);

		const named = checkSource(
			'src/lib/components/Demo.svelte',
			`{#if a}\n{@const s = css({ p: 1 })}<p class={s}></p>{/if}`
		);
		expect(named.map((v) => [v.line, v.rule])).toEqual([[2, 'panda/no-svelte-style-contracts']]);
	});

	it('enforces client/server module boundaries', () => {
		const clientToServer = checkSource(
			'src/lib/badClient.ts',
			`import { db } from '#lib/server/db.js';\nexport const x = db;`
		);
		expect(clientToServer.map((v) => v.rule)).toEqual(['arch/no-server-import-in-client']);

		const serverToClient = checkSource(
			'src/lib/server/badServer.ts',
			`import { getDB } from '#lib/db/idb.js';\nexport const x = getDB;`
		);
		expect(serverToClient.map((v) => v.rule)).toEqual(['arch/no-client-state-in-server']);

		// Type-only server imports from non-db modules remain safe; client-state type-only imports don't pull runtime code
		const typeOnlyOk = checkSource(
			'src/lib/server/okServer.ts',
			`import type { SyncAccount } from '#lib/relayClient.js';\nexport type A = SyncAccount;`
		);
		expect(typeOnlyOk).toEqual([]);
	});

	it('flags logging sensitive identifiers in production code', () => {
		const leak = checkSource(
			'src/lib/leaky.ts',
			`export function debug(syncKey: string, pairingCode: string) {
				console.log('key', syncKey);
				console.warn({ code: pairingCode });
			}`
		);
		expect(leak.map((v) => v.rule)).toEqual([
			'privacy/no-sensitive-console-log',
			'privacy/no-sensitive-console-log'
		]);
	});

	it('requires every Node stage of a Dockerfile to use the same image', () => {
		const digest = (c: string) => c.repeat(64);
		const dockerfile = (runtime: string) =>
			[
				`FROM node:24-alpine@sha256:${digest('a')} AS build`,
				`FROM alpine:3.25@sha256:${digest('c')} AS runtime`,
				`COPY --from=node:24-alpine@sha256:${runtime} /usr/local/bin/node /usr/local/bin/node`
			].join('\n');

		expect(checkDockerfile('docker/Dockerfile', dockerfile(digest('a')))).toEqual([]);
		expect(checkDockerfile('docker/Dockerfile', dockerfile(digest('b')))).toEqual([
			expect.objectContaining({ file: 'docker/Dockerfile', line: 3, rule: 'docker/one-node-image' })
		]);
	});
});
