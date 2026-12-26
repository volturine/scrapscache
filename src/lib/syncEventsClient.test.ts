import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SyncEventsClient, type LiveRelay } from './syncEventsClient';
import type { SyncAccount } from './relayClient';

const account: SyncAccount = {
	syncKey: 'sync-key',
	accountId: 'account-1',
	authPublicKey: 'key'
};

describe('SyncEventsClient', () => {
	let mockRelay: LiveRelay;
	let signedIn: SyncAccount | null;

	beforeEach(() => {
		vi.useFakeTimers();
		mockRelay = {
			authorizedFetch: vi.fn(),
			connectionToken: vi.fn(),
			clientId: vi.fn(() => 'window-1')
		};
		signedIn = account;
	});

	it('connects and dispatches sync events to subscribers', async () => {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode(': ok\n\n'));
				controller.enqueue(encoder.encode('data: {"seq": 10}\n\n'));
			}
		});

		(mockRelay.authorizedFetch as any).mockResolvedValueOnce(
			new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
		);

		const client = new SyncEventsClient(mockRelay, () => signedIn);
		const listener = vi.fn();
		const unsubscribe = client.subscribe(listener);

		// Allow microtasks and stream reads to flush
		await vi.waitFor(() => {
			expect(listener).toHaveBeenCalledWith(10);
		});

		unsubscribe();
	});

	it('pulls once whenever a connection opens, since nothing signalled changes in between', async () => {
		const fetch = mockRelay.authorizedFetch as ReturnType<typeof vi.fn>;
		fetch.mockImplementationOnce(
			async () =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(new TextEncoder().encode('data: {"seq": 4}\n\n'));
							controller.close();
						}
					})
				)
		);
		fetch.mockImplementation(async () => new Response(new ReadableStream()));
		const client = new SyncEventsClient(mockRelay, () => signedIn);
		const listener = vi.fn();
		const unsubscribe = client.subscribe(listener);

		await vi.advanceTimersByTimeAsync(0);
		expect(listener.mock.calls).toEqual([[], [4]]);

		// The stream ended; the next connection catches up on what it missed.
		await vi.advanceTimersByTimeAsync(2_500);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(listener.mock.calls).toEqual([[], [4], []]);
		unsubscribe();
	});

	it('does not pull for a connection that never opened', async () => {
		(mockRelay.authorizedFetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'));
		const client = new SyncEventsClient(mockRelay, () => signedIn);
		const listener = vi.fn();
		const unsubscribe = client.subscribe(listener);

		await vi.advanceTimersByTimeAsync(5_000);
		expect(listener).not.toHaveBeenCalled();
		unsubscribe();
	});

	it('stops connection when unsubscribed', () => {
		const client = new SyncEventsClient(mockRelay, () => signedIn);
		const listener = vi.fn();
		const unsub = client.subscribe(listener);

		expect((client as any).active).toBe(true);
		unsub();
		expect((client as any).active).toBe(false);
	});

	it('does not connect when user is not logged in', () => {
		signedIn = null;
		const client = new SyncEventsClient(mockRelay, () => signedIn);
		const listener = vi.fn();
		const unsubscribe = client.subscribe(listener);

		expect(mockRelay.authorizedFetch).not.toHaveBeenCalled();
		unsubscribe();
	});

	it('replaces an active event stream when the sync account changes', async () => {
		const signals: AbortSignal[] = [];
		(mockRelay.authorizedFetch as ReturnType<typeof vi.fn>).mockImplementation(
			async (_input: RequestInfo | URL, init?: RequestInit) => {
				const signal = init?.signal as AbortSignal;
				signals.push(signal);
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(new TextEncoder().encode(': ok\n\n'));
						signal.addEventListener('abort', () => controller.close(), { once: true });
					}
				});
				return new Response(stream);
			}
		);
		const client = new SyncEventsClient(mockRelay, () => signedIn);
		const unsubscribe = client.subscribe(() => undefined);
		await vi.waitFor(() => expect(signals).toHaveLength(1));

		client.accountChanged();

		await vi.waitFor(() => expect(signals).toHaveLength(2));
		expect(signals[0].aborted).toBe(true);
		expect(signals[1].aborted).toBe(false);
		unsubscribe();
	});

	it('backs off between connections that never open, and stops when no longer wanted', async () => {
		const fetch = mockRelay.authorizedFetch as ReturnType<typeof vi.fn>;
		fetch.mockRejectedValue(new Error('offline'));
		const client = new SyncEventsClient(mockRelay, () => signedIn);
		const unsubscribe = client.subscribe(() => undefined);
		await vi.advanceTimersByTimeAsync(0);
		expect(fetch).toHaveBeenCalledTimes(1);

		// About 2s, then about 3s more, each ±20%: the second attempt lands within
		// 1.6–2.4s and the third within 4.0–6.0s.
		await vi.advanceTimersByTimeAsync(1_500);
		expect(fetch).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(fetch).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1_400);
		expect(fetch).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(2_200);
		expect(fetch).toHaveBeenCalledTimes(3);

		unsubscribe();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it('reconnects shortly after an open stream ends, with the backoff started over', async () => {
		const fetch = mockRelay.authorizedFetch as ReturnType<typeof vi.fn>;
		fetch.mockImplementation(
			async () => new Response(new ReadableStream({ start: (c) => c.close() }))
		);
		// The pause is 1.6–2.4s at random; pinned to its middle, 2s, so three short
		// draws in a row cannot fit a fourth attempt before the last check.
		const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const client = new SyncEventsClient(mockRelay, () => signedIn);
		const unsubscribe = client.subscribe(() => undefined);
		await vi.advanceTimersByTimeAsync(0);
		expect(fetch).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1_500);
		expect(fetch).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(fetch).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(2_500);
		expect(fetch).toHaveBeenCalledTimes(3);
		unsubscribe();
		random.mockRestore();
	});
});
