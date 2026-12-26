import { afterEach, expect, it, vi } from 'vitest';
import type { LocalNotificationSchema } from '@capacitor/local-notifications';

/** What iOS holds, and hands back as the plugin does: no more than these fields, `extra` with them. */
const ios = vi.hoisted(() => ({
	display: 'granted',
	pending: new Map<number, LocalNotificationSchema>()
}));
vi.mock('@capacitor/local-notifications', () => ({
	LocalNotifications: {
		checkPermissions: async () => ({ display: ios.display }),
		getPending: async () => ({
			notifications: [...ios.pending.values()].map(({ id, title, body, extra, schedule }) => ({
				id,
				title,
				body,
				extra: { ...extra },
				schedule: { at: schedule?.at?.toISOString() }
			}))
		}),
		cancel: async ({ notifications }: { notifications: { id: number }[] }) => {
			for (const { id } of notifications) ios.pending.delete(id);
		},
		schedule: async ({ notifications }: { notifications: LocalNotificationSchema[] }) => {
			for (const item of notifications) ios.pending.set(item.id, item);
			return { notifications: [] };
		},
		getDeliveredNotifications: async () => ({ notifications: [] }),
		addListener: async () => ({ remove: async () => undefined })
	}
}));
vi.mock('./statusBar.js', () => ({ attachNativeStatusBar: () => () => undefined }));
vi.mock('./reservedRegions.js', () => ({ attachReservedRegions: () => () => undefined }));
vi.mock('./appLinks.js', () => ({ onAppLink: async () => ({ remove: async () => undefined }) }));
vi.mock('./remotePush.js', () => ({
	onRemotePush: async () => ({ remove: async () => undefined }),
	registerRemotePush: async () => undefined
}));

import { reminderWakeId, wakeNotificationId } from '#lib/model/index.js';
import { notificationPermission, type ReminderNote } from '#lib/reminderNotify.js';
import { reminderStore } from '#lib/stores/reminders.svelte.js';
import { TEST_WORKSPACE } from '../../tests/workspace';
import { attachNativeApp } from './app.js';

const HOUR = 3_600_000;
const OTHER = 'withdraw-other';

const held = () => [...ios.pending.values()].map((item) => item.title).sort();

function show(state: DocumentVisibilityState) {
	vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
	document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => vi.restoreAllMocks());

// First: only as the app starts has nothing been scheduled yet.
it('with nothing left to schedule, takes off what an earlier run left once it is known to be gone', async () => {
	const at = Date.now() + HOUR;
	const leftOver = (workspaceId: string, noteId: string) => {
		const wakeId = reminderWakeId(noteId, at);
		const extra = { workspaceId, noteId, wakeId, reminder: at };
		const id = wakeNotificationId(wakeId);
		ios.pending.set(id, { id, title: noteId, body: '', schedule: { at: new Date(at) }, extra });
	};
	leftOver(TEST_WORKSPACE, 'Removed');
	leftOver(OTHER, 'Elsewhere');
	const note: ReminderNote = {
		id: 'Elsewhere',
		title: 'Elsewhere',
		body: '',
		reminder: at,
		archived: false,
		trashed: false
	};
	let read = (_: ReminderNote[]) => {};
	const others = new Promise<ReminderNote[]>((resolve) => (read = resolve));
	const stopStore = reminderStore.attach({
		workspaces: () => [TEST_WORKSPACE, OTHER].map((id) => ({ id, name: id, syncKey: null })),
		loadNotes: () => others,
		notesRead: () => true,
		reconcile: () => undefined,
		triggerSync: () => undefined,
		openNote: () => undefined,
		openWorkspace: async () => true
	});
	const stop = attachNativeApp();
	await vi.waitFor(() => expect(notificationPermission()).toBe('granted'));
	await new Promise((resolve) => setTimeout(resolve, 10));
	// No workspace is read yet: nothing is known of either.
	expect(held()).toEqual(['Elsewhere', 'Removed']);

	await reminderStore.activateProfile(TEST_WORKSPACE, [
		{ ...note, id: 'Removed', title: 'Removed', reminder: null }
	]);
	await vi.waitFor(() => expect(held()).toEqual(['Elsewhere']));

	read([{ ...note, reminder: null }]);
	await vi.waitFor(() => expect(held()).toEqual([]));
	stop();
	stopStore();
});

it('while notifications are blocked, takes off reminders moved or gone, in every workspace', async () => {
	const at = Date.now() + HOUR;
	const note = (id: string, body: string): ReminderNote => ({
		id,
		title: '',
		body,
		reminder: at,
		archived: false,
		trashed: false
	});
	const notes = ['Moved PIN', 'Removed PIN', 'Trashed', 'Deleted', 'Kept'].map((body) =>
		note(body, body)
	);
	let others = [note('Elsewhere PIN', 'Elsewhere PIN'), note('Elsewhere kept', 'Elsewhere kept')];
	const stopStore = reminderStore.attach({
		workspaces: () => [TEST_WORKSPACE, OTHER].map((id) => ({ id, name: id, syncKey: null })),
		loadNotes: async () => others,
		notesRead: () => true,
		reconcile: () => undefined,
		triggerSync: () => undefined,
		openNote: () => undefined,
		openWorkspace: async () => true
	});
	const stop = attachNativeApp();
	await reminderStore.activateProfile(TEST_WORKSPACE, notes);
	await vi.waitFor(() => expect(ios.pending.size).toBe(7));

	show('hidden');
	ios.display = 'denied';
	show('visible');
	await vi.waitFor(() => expect(notificationPermission()).toBe('denied'));
	const [moved, removed, trashed, , kept] = notes;
	reminderStore.sync(TEST_WORKSPACE, [
		{ ...moved, reminder: at + HOUR },
		{ ...removed, reminder: null },
		{ ...trashed, trashed: true },
		{ ...kept, body: 'Kept, renamed' }
	]);
	others = [{ ...others[0], reminder: null, secret: true }, others[1]];
	show('visible');
	await vi.waitFor(() => expect(held()).toEqual(['Elsewhere kept', 'Kept']));

	// Allowed again, the system is brought up to date: what was taken off is not taken as held.
	reminderStore.sync(TEST_WORKSPACE, notes);
	ios.display = 'granted';
	show('visible');
	await vi.waitFor(() =>
		expect(held()).toEqual(
			['Deleted', 'Elsewhere kept', 'Kept', 'Moved PIN', 'Removed PIN', 'Trashed'].sort()
		)
	);
	stop();
	stopStore();
});

it('takes off a hidden note’s text after its reminder was moved', async () => {
	ios.display = 'granted';
	const at = Date.now() + HOUR;
	const pin: ReminderNote = {
		id: 'pin',
		title: '',
		body: 'PIN 1234',
		reminder: at,
		archived: false,
		trashed: false
	};
	const stopStore = reminderStore.attach({
		workspaces: () => [{ id: TEST_WORKSPACE, name: 'Personal', syncKey: null }],
		loadNotes: async () => [],
		notesRead: () => true,
		reconcile: () => undefined,
		triggerSync: () => undefined,
		openNote: () => undefined,
		openWorkspace: async () => true
	});
	const stop = attachNativeApp();
	await reminderStore.activateProfile(TEST_WORKSPACE, [pin]);
	await vi.waitFor(() => expect(held()).toEqual(['PIN 1234']));

	ios.display = 'denied';
	show('visible');
	await vi.waitFor(() => expect(notificationPermission()).toBe('denied'));
	reminderStore.sync(TEST_WORKSPACE, [{ ...pin, reminder: at + HOUR }]);
	reminderStore.sync(TEST_WORKSPACE, [{ ...pin, reminder: at + HOUR, secret: true }]);
	await vi.waitFor(() => expect(held()).toEqual([]));
	stop();
	stopStore();
});
