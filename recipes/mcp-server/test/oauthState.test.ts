import { describe, expect, it } from 'vitest';
import {
	DurableOAuthStateStore,
	McpOAuthState,
	type DurableObjectStubLike
} from '../src/oauthState.js';
import { MemoryState } from './memoryState.js';

class FakeStub implements DurableObjectStubLike {
	constructor(private readonly object: McpOAuthState) {}

	fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
		return this.object.fetch(new Request(input, init));
	}
}

describe('Durable OAuth state store', () => {
	it('atomically consumes one-time state and rotates access state', async () => {
		const object = new McpOAuthState(new MemoryState());
		const store = new DurableOAuthStateStore(new FakeStub(object));
		const expiresAt = Date.now() + 60_000;

		await store.registerCode('code-test', expiresAt);
		expect(await store.consumeCode('code-test', Date.now())).toBe(true);
		expect(await store.consumeCode('code-test', Date.now())).toBe(false);

		await store.registerAccessToken('access-test', expiresAt);
		expect(await store.hasAccessToken('access-test', Date.now())).toBe(true);
		await store.revokeAccessToken('access-test');
		expect(await store.hasAccessToken('access-test', Date.now())).toBe(false);

		await store.registerRefreshToken('refresh-test', 'access-test', expiresAt);
		expect(await store.consumeRefreshToken('refresh-test', Date.now())).toBe('access-test');
		expect(await store.consumeRefreshToken('refresh-test', Date.now())).toBeNull();
	});
});
