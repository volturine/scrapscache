import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const wakeMocks = vi.hoisted(() => ({
	publish: vi.fn(),
	register: vi.fn(),
	fetch: vi.fn()
}));

vi.mock('#lib/reminderWake.js', () => ({
	publishReminderWakes: wakeMocks.publish,
	registerAllReminderDevices: wakeMocks.register,
	fetchReminderWakes: wakeMocks.fetch
}));

import { ReminderStore, UPCOMING_LIMIT, type ReminderHost } from './reminders.svelte';
import { ReminderHistoryStore } from './reminderHistory';
import { reminderWakeId } from '#lib/model/index.js';
import type { ReminderNote } from '#lib/reminderNotify.js';
import { TEST_WORKSPACE } from '../../tests/workspace';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function note(partial: Partial<ReminderNote> = {}): ReminderNote {
	return {
		id: 'n1',
		title: 'Groceries',
		body: '',
		reminder: Date.now() + HOUR,
		archived: false,
		trashed: false,
		...partial
	};
}

function host(): ReminderHost & { opened: [string, string][]; openedWorkspaces: string[] } {
	const opened: [string, string][] = [];
	const openedWorkspaces: string[] = [];
	return {
		opened,
		openedWorkspaces,
		workspaces: () => [{ id: TEST_WORKSPACE, name: 'Personal', syncKey: null }],
		loadNotes: async () => [],
		notesRead: () => true,
		reconcile: vi.fn(),
		triggerSync: vi.fn(),
		openNote: (pid, noteId) => opened.push([pid, noteId]),
		openWorkspace: async (pid) => openedWorkspaces.push(pid) > 0
	};
}

beforeEach(() => {
	localStorage.clear();
	wakeMocks.publish.mockReset().mockResolvedValue([]);
	wakeMocks.register.mockReset().mockResolvedValue(false);
});

afterEach(() => {
	localStorage.clear();
});

describe('ReminderStore.upcoming', () => {
	it('lists what is still to come, soonest first, with a repeat at each of its times', async () => {
		const store = new ReminderStore(new ReminderHistoryStore());
		const now = Date.now();
		const later = note({ id: 'later', title: 'Dentist', reminder: now + 2 * DAY });
		const daily = note({
			id: 'daily',
			title: 'Stretch',
			reminder: now + HOUR,
			repeat: { every: 1, unit: 'day', zone: 'UTC' }
		});
		const gone = note({ id: 'gone', reminder: now - HOUR });
		const shelved = note({ id: 'shelved', reminder: now + HOUR, archived: true });
		await store.activateProfile(TEST_WORKSPACE, [later, daily, gone, shelved]);

		const upcoming = store.upcoming(now, now + 3 * DAY);
		expect(upcoming.map((item) => [item.noteId, item.at])).toEqual([
			['daily', now + HOUR],
			['daily', now + HOUR + DAY],
			['later', now + 2 * DAY],
			['daily', now + HOUR + 2 * DAY]
		]);
		expect(upcoming[0]).toMatchObject({
			workspaceId: TEST_WORKSPACE,
			title: 'Stretch',
			wakeId: reminderWakeId('daily', now + HOUR)
		});
	});

	it('hands the system only so many', async () => {
		const store = new ReminderStore(new ReminderHistoryStore());
		const now = Date.now();
		const notes = Array.from({ length: UPCOMING_LIMIT + 5 }, (_, n) =>
			note({ id: `n${n}`, reminder: now + (n + 1) * HOUR })
		);
		await store.activateProfile(TEST_WORKSPACE, notes);
		expect(store.upcoming(now)).toHaveLength(UPCOMING_LIMIT);
	});

	it('tells its watcher at once and again when the notes change', async () => {
		const store = new ReminderStore(new ReminderHistoryStore());
		const now = Date.now();
		await store.activateProfile(TEST_WORKSPACE, [note({ reminder: now + HOUR })]);
		const heard: number[][] = [];
		const stop = store.watchUpcoming((list) => heard.push(list.map((item) => item.at)));
		expect(heard).toEqual([[now + HOUR]]);

		store.sync(TEST_WORKSPACE, [note({ reminder: now + 2 * HOUR })]);
		expect(heard.at(-1)).toEqual([now + 2 * HOUR]);

		stop();
		store.sync(TEST_WORKSPACE, [note({ reminder: now + 3 * HOUR })]);
		expect(heard.at(-1)).toEqual([now + 2 * HOUR]);
	});

	it('opens the note a tapped system notification was about, or its workspace', async () => {
		const store = new ReminderStore(new ReminderHistoryStore());
		const shell = host();
		const stop = store.attach(shell);
		const at = Date.now() + HOUR;
		await store.activateProfile(TEST_WORKSPACE, [note({ reminder: at })]);

		store.openFromSystem({
			workspaceId: TEST_WORKSPACE,
			noteId: 'n1',
			wakeId: reminderWakeId('n1', at),
			reminder: at
		});
		expect(shell.opened).toEqual([[TEST_WORKSPACE, 'n1']]);

		store.openFromSystem({ workspaceId: TEST_WORKSPACE, noteId: '', wakeId: 'w', reminder: at });
		expect(shell.openedWorkspaces).toEqual([TEST_WORKSPACE]);
		stop();
	});
});

describe('ReminderStore.outdated', () => {
	const at = Date.now() + HOUR;
	const held = (partial: Partial<{ workspaceId: string; noteId: string; at: number }> = {}) => {
		const { workspaceId = TEST_WORKSPACE, noteId = 'n1' } = partial;
		const reminder = partial.at ?? at;
		return { workspaceId, noteId, reminder, wakeId: reminderWakeId(noteId || 'n1', reminder) };
	};
	let stop = () => {};
	afterEach(() => stop());

	async function open(notes: ReminderNote[], shell: Partial<ReminderHost> = {}) {
		const store = new ReminderStore(new ReminderHistoryStore());
		stop = store.attach({ ...host(), ...shell });
		await store.activateProfile(TEST_WORKSPACE, notes);
		return store;
	}

	it('is one moved, taken off, or whose note is put away or gone', async () => {
		const store = await open([note({ reminder: at })]);
		expect(store.outdated(held(), 'Groceries')).toBe(false);
		for (const notes of [
			[note({ reminder: at + HOUR })],
			[note({ reminder: null })],
			[note({ reminder: at, archived: true })],
			[note({ reminder: at, trashed: true })],
			[]
		]) {
			store.sync(TEST_WORKSPACE, notes);
			expect(store.outdated(held(), 'Groceries')).toBe(true);
		}
	});

	it('is one that names a hidden note by its text, and none that is merely renamed', async () => {
		const store = await open([note({ title: '', body: 'PIN 1234', reminder: at })]);
		expect(store.outdated(held(), 'An older line')).toBe(false);
		store.sync(TEST_WORKSPACE, [note({ title: '', body: 'PIN 1234', reminder: at, secret: true })]);
		expect(store.outdated(held(), 'PIN 1234')).toBe(true);
		expect(store.outdated(held(), 'Untitled note')).toBe(false);
	});

	it('is none that is right but further ahead than the system is handed', async () => {
		const far = Date.now() + 90 * DAY;
		const store = await open([note({ reminder: far })]);
		expect(store.upcoming()).toEqual([]);
		expect(store.outdated(held({ at: far }), 'Groceries')).toBe(false);
	});

	it('is none while the notes, the workspaces or the other workspace are not read', async () => {
		const other = 'outdated-other';
		let known = [TEST_WORKSPACE, other];
		let read = false;
		const store = await open([], {
			workspaces: () => known.map((id) => ({ id, name: id, syncKey: null })),
			loadNotes: async () => Promise.reject(new Error('closed')),
			notesRead: () => read
		});
		expect(store.outdated(held(), 'Groceries')).toBe(false);
		read = true;
		store.sync(TEST_WORKSPACE, []);
		expect(store.outdated(held(), 'Groceries')).toBe(true);
		expect(store.outdated(held({ workspaceId: other }), 'Groceries')).toBe(false);
		known = [];
		expect(store.outdated(held({ workspaceId: other }), 'Groceries')).toBe(false);
		known = [TEST_WORKSPACE];
		expect(store.outdated(held({ workspaceId: other }), 'Groceries')).toBe(true);
	});

	it('is none of a workspace left before its notes were all read', async () => {
		const other = 'outdated-next';
		let read = false;
		const store = await open([], {
			workspaces: () => [TEST_WORKSPACE, other].map((id) => ({ id, name: id, syncKey: null })),
			loadNotes: async () => Promise.reject(new Error('closed')),
			notesRead: () => read
		});
		read = true;
		await store.activateProfile(other, []);
		expect(store.outdated(held(), 'Groceries')).toBe(false);
	});

	it('for a note not synced yet, is one the relay no longer names', async () => {
		const store = await open([], {
			workspaces: () => [{ id: TEST_WORKSPACE, name: 'Personal', syncKey: 'dummy-key' }]
		});
		wakeMocks.fetch.mockResolvedValue(null);
		await store.syncRemoteWakes(TEST_WORKSPACE);
		const wake = held({ noteId: '' });
		expect(store.outdated(wake, 'Reminder (Personal)')).toBe(false);

		wakeMocks.fetch.mockResolvedValue({ revision: 1, wakes: [{ id: wake.wakeId, fireAt: at }] });
		await store.syncRemoteWakes(TEST_WORKSPACE);
		expect(store.outdated(wake, 'Reminder (Personal)')).toBe(false);

		wakeMocks.fetch.mockResolvedValue({ revision: 2, wakes: [] });
		await store.syncRemoteWakes(TEST_WORKSPACE);
		expect(store.outdated(wake, 'Reminder (Personal)')).toBe(true);

		// Here now, and hidden: what the system holds never had its text.
		store.sync(TEST_WORKSPACE, [note({ reminder: at, secret: true })]);
		expect(store.outdated(wake, 'Reminder (Personal)')).toBe(false);
	});
});
