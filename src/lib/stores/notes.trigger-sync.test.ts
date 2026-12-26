import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notesStore } from './notes.svelte';
import { syncStore } from './sync.svelte';
import { relay } from '#lib/relayClient.js';
import { CAUGHT_UP_MS, syncScheduler } from './syncScheduler';
import { linkTestWorkspace, unlinkTestWorkspace } from '../../tests/syncing';

describe('heuristic sync triggers and coalescing', () => {
	beforeEach(async () => {
		localStorage.clear();
		notesStore.notes = [];
		notesStore.loaded = true;
		notesStore.labels = [];
		await syncScheduler.reset();
		linkTestWorkspace();
		// Loaded as the app loads it, so its first board is saved and queued like any other.
		await notesStore.reloadForProfile();
	});

	afterEach(async () => {
		await syncScheduler.reset();
		unlinkTestWorkspace();
	});

	function mockRelay(requests: unknown[]): void {
		vi.spyOn(relay, 'sendSyncRequest').mockImplementation(async (_path, payload) => {
			requests.push(JSON.parse(payload));
			return {
				success: true,
				data: {
					cursor: requests.length,
					envelopes: [],
					conflicts: [],
					hasMore: false,
					reset: false,
					writesAccepted: true
				}
			};
		});
	}

	it('posts local-sync-complete message to BroadcastChannel on successful sync', async () => {
		const requests: unknown[] = [];
		mockRelay(requests);

		const postMessageSpy = vi.fn();
		const windows = syncScheduler as unknown as {
			channel: { postMessage: (msg: unknown) => void } | null;
		};
		const channel = windows.channel;
		windows.channel = { postMessage: postMessageSpy };
		try {
			await syncScheduler.request(syncStore.activeId);
		} finally {
			windows.channel = channel;
		}

		expect(postMessageSpy).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'local-sync-complete' })
		);
	});

	/**
	 * Issue #86: opportunistic auto syncs (boot, foreground) are throttled by a
	 * staleness window; manual syncs are never throttled.
	 */
	it('syncs again once the window has passed', async () => {
		const now = Date.now();
		const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
		const requests: unknown[] = [];
		mockRelay(requests);

		await syncScheduler.catchUp(syncStore.activeId, CAUGHT_UP_MS);
		clock.mockReturnValue(now + 30_000);
		await syncScheduler.catchUp(syncStore.activeId, CAUGHT_UP_MS);

		// The first bootstrap uses pull + upload rounds; an unchanged established
		// account needs only the single pull round.
		expect(requests.length).toBe(3);
	});
});
