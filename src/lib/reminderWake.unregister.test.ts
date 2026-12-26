import { describe, expect, it, vi } from 'vitest';
import { unregisterReminderDevice } from './reminderWake';
import { relay } from '#lib/relayClient.js';
import { createSyncIdentity } from '#lib/syncPairing.js';

/**
 * Issue #85: the server-side device unsubscribe must be observable. A failed
 * DELETE rejects so callers can surface it; success resolves.
 */
describe('unregisterReminderDevice failure visibility', () => {
	const workspace = { id: 'home', syncKey: createSyncIdentity().syncKey };

	function stubBrowser() {
		vi.stubGlobal('Notification', { permission: 'default' });
		vi.stubGlobal('PushManager', function PushManager() {});
		vi.stubGlobal('navigator', {
			serviceWorker: { getRegistration: async () => undefined, ready: Promise.resolve() }
		});
	}

	it('rejects when the relay rejects the unsubscribe', async () => {
		stubBrowser();
		vi.spyOn(relay, 'authorizedFetch').mockResolvedValue(new Response(null, { status: 500 }));

		await expect(unregisterReminderDevice(workspace)).rejects.toThrow(/500/);
	});

	it('rejects when the request never leaves the device', async () => {
		stubBrowser();
		vi.spyOn(relay, 'authorizedFetch').mockRejectedValue(new TypeError('Failed to fetch'));

		await expect(unregisterReminderDevice(workspace)).rejects.toThrow(/relay/);
	});
});
