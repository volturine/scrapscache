import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notesStore } from './notes.svelte';
import { syncStore } from './sync.svelte';
import { relay } from '#lib/relayClient.js';
import { syncScheduler } from './syncScheduler';
import { linkTestWorkspace, unlinkTestWorkspace } from '../../tests/syncing';

describe('heuristic sync triggers and coalescing', () => {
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

	function mockRelay(requests: unknown[], delayMs = 0): void {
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
			if (delayMs > 0) {
				await new Promise((resolve) => setTimeout(resolve, delayMs));
			}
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

	// On a connection that does not reach the relay, whoever asks for a sync while
	// one is running is answered when that one fails, not a whole round later.

	it('posts local-sync-complete message to BroadcastChannel on successful sync', async () => {
		const requests: unknown[] = [];
		mockRelay(requests, 0);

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
});
