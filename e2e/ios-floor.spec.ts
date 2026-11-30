import { expect, test } from '@playwright/test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const client = join(import.meta.dirname, '..', 'build', 'client', '_app', 'immutable');

// The build lowers `/…/v` literals to `RegExp(…, 'v')` calls instead of failing,
// and iOS 16.4 WebKit throws on the `v` flag, so one such call in a chunk the
// app imports stops the iPhone app from starting while Chromium stays green.
test('the client bundle builds no v-flag regex that iOS 16.4 cannot parse', async () => {
	const offenders: string[] = [];
	for (const entry of await readdir(client, { recursive: true })) {
		if (!entry.endsWith('.js')) continue;
		const source = await readFile(join(client, entry), 'utf8');
		if (/RegExp\((?:[^()]|\([^()]*\))*,\s*[`'"][dgimsuy]*v[dgimsuy]*[`'"]\)/.test(source)) {
			offenders.push(entry);
		}
	}
	expect(offenders).toEqual([]);
});
