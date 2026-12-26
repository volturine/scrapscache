import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpcomingReminder } from '#lib/stores/reminders.svelte.js';

const ios = vi.hoisted(() => ({ display: 'denied', schedule: vi.fn(async () => undefined) }));
vi.mock('@capacitor/local-notifications', () => ({
	LocalNotifications: {
		checkPermissions: async () => ({ display: ios.display }),
		getPending: async () => ({ notifications: [] }),
		schedule: ios.schedule,
		addListener: async () => ({ remove: async () => undefined })
	}
}));
const store = vi.hoisted(() => ({ upcoming: [] as unknown[] }));
vi.mock('#lib/stores/reminders.svelte.js', () => ({
	reminderStore: { upcoming: () => store.upcoming, watchUpcoming: () => () => undefined }
}));
vi.mock('./statusBar.js', () => ({ attachNativeStatusBar: () => () => undefined }));
vi.mock('./reservedRegions.js', () => ({ attachReservedRegions: () => () => undefined }));
vi.mock('./appLinks.js', () => ({ onAppLink: async () => ({ remove: async () => undefined }) }));
vi.mock('./remotePush.js', () => ({
	onRemotePush: async () => ({ remove: async () => undefined }),
	registerRemotePush: async () => undefined
}));

import { NOTIFICATION_BACKEND_EVENT, notificationPermission } from '#lib/reminderNotify.js';
import { attachNativeApp } from './app.js';

const tea: UpcomingReminder = {
	workspaceId: 'w1',
	noteId: 'tea',
	wakeId: 'wake-tea',
	at: Date.UTC(2030, 0, 7, 9, 0),
	title: 'Untitled note'
};

function show(state: DocumentVisibilityState) {
	vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
	document.dispatchEvent(new Event('visibilitychange'));
}

describe('the iPhone app and notifications allowed in iOS Settings', () => {
	const changed = vi.fn();
	let stop = () => {};

	afterEach(() => {
		stop();
		window.removeEventListener(NOTIFICATION_BACKEND_EVENT, changed);
		vi.restoreAllMocks();
	});

	it('asks again on the way back, tells the settings row, and schedules what waits', async () => {
		store.upcoming = [tea];
		window.addEventListener(NOTIFICATION_BACKEND_EVENT, changed);
		stop = attachNativeApp();
		await vi.waitFor(() => expect(notificationPermission()).toBe('denied'));
		expect(ios.schedule).not.toHaveBeenCalled();

		show('hidden');
		ios.display = 'granted';
		changed.mockClear();
		show('visible');

		await vi.waitFor(() => expect(ios.schedule).toHaveBeenCalledOnce());
		expect(notificationPermission()).toBe('granted');
		expect(changed).toHaveBeenCalledOnce();

		// The title typed since goes to the system as the app is left.
		store.upcoming = [{ ...tea, title: 'Tea' }];
		show('hidden');
		await vi.waitFor(() => expect(ios.schedule).toHaveBeenCalledTimes(2));
	});
});
