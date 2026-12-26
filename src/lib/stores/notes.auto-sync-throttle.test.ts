import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notesStore } from './notes.svelte';
import { syncStore } from './sync.svelte';
import { relay } from '#lib/relayClient.js';
import { CAUGHT_UP_MS, syncScheduler } from './syncScheduler';
import { linkTestWorkspace, unlinkTestWorkspace } from '../../tests/syncing';

/**
 * Issue #86: opportunistic auto syncs (boot, foreground) are throttled by a
 * staleness window; manual syncs are never throttled.
 */
describe('auto sync staleness window', () => {
	beforeEach(async () => {
		localStorage.clear();
		vi.restoreAllMocks();
		notesStore.notes = [];
		notesStore.loaded = true;
		notesStore.labels = [];
		await syncScheduler.reset();
		linkTestWorkspace();
		// Loaded as the app loads it, so its first board is saved and queued like any other.
		await notesStore.reloadForProfile();
	});

	afterEach(async () => {
		vi.useRealTimers();
		await syncScheduler.reset();
		unlinkTestWorkspace();
	});

	function mockRelay(requests: unknown[]): void {
		vi.spyOn(
			relay as unknown as {
				sendSyncRequest(
					path: string,
					payload: string
				): Promise<{ success: boolean; data?: Record<string, unknown>; error?: string }>;
			},
			'sendSyncRequest'
		).mockImplementation(async (_path, payload) => {
			requests.push(JSON.parse(payload) as { cursor: number });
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
