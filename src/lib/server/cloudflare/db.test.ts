import { expect, it, vi } from 'vitest';
import { applyMigrations, testD1 } from './testBindings';

const bindings = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock('./env', () => ({ cloudflareBindings: () => bindings.value }));

import { getDb, getMeta, setMeta } from './db';

it('serves again once D1 recovers from a failed first query', async () => {
	const { db, client } = testD1();
	await applyMigrations(client);
	const failing = { prepare: () => ({ run: () => Promise.reject(new Error('D1 unavailable')) }) };
	bindings.value = { SCRAPSCACHE_DB: failing };
	await expect(getMeta(getDb(), 'key')).rejects.toThrow();

	bindings.value = { SCRAPSCACHE_DB: db };
	await setMeta(getDb(), 'key', 'value');
	expect(await getMeta(getDb(), 'key')).toBe('value');
});
