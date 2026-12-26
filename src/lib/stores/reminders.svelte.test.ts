import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const wakeMocks = vi.hoisted(() => ({
	publish: vi.fn(),
	register: vi.fn(),
	registerAll: vi.fn(),
	fetch: vi.fn()
}));

vi.mock('#lib/reminderWake.js', () => ({
	publishReminderWakes: wakeMocks.publish,
	registerAllReminderDevices: wakeMocks.registerAll,
	registerReminderDevice: wakeMocks.register,
	fetchReminderWakes: wakeMocks.fetch
}));

import { ReminderStore, UPCOMING_LIMIT, type ReminderHost } from './reminders.svelte';
import { ReminderHistoryStore } from './reminderHistory';
import { reminderWakeId } from '#lib/model/index.js';
import type { ReminderNote } from '#lib/reminderNotify.js';
import { readReminderHistory } from '#lib/reminderHistory.js';
import {
	addFiredReminderKeys,
	deleteSyncState,
	getFiredReminderKeys,
	getSyncOutboxKeys
} from '#lib/db/idb.js';
import { TEST_WORKSPACE } from '../../tests/workspace';

const OTHER = 'reminders-other';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function note(partial: Partial<ReminderNote> = {}): ReminderNote {
	return {
		id: 'n1',
		title: 'Groceries',
		body: '',
		reminder: Date.now() - 1,
		archived: false,
		trashed: false,
		...partial
	};
}

/** The app shell, with `others` as the notes of workspaces that are not open. */
function testHost(
	options: { others?: Record<string, ReminderNote[]>; linked?: string[] } = {}
): ReminderHost & {
	opened: [string, string][];
	openedWorkspaces: string[];
	reconcile: ReturnType<typeof vi.fn<(pid: string) => void>>;
	triggerSync: ReturnType<typeof vi.fn<(pid: string) => void>>;
} {
	const others = options.others ?? {};
	const linked = new Set(options.linked ?? []);
	const opened: [string, string][] = [];
	const openedWorkspaces: string[] = [];
	return {
		opened,
		openedWorkspaces,
		workspaces: () =>
			[TEST_WORKSPACE, ...Object.keys(others)].map((id) => ({
				id,
				name: 'Personal',
				syncKey: linked.has(id) ? 'dummy-key' : null
			})),
		loadNotes: async (pid) => others[pid] ?? [],
		notesRead: () => true,
		reconcile: vi.fn<(pid: string) => void>(),
		triggerSync: vi.fn<(pid: string) => void>(),
		openNote: (pid, noteId) => opened.push([pid, noteId]),
		openWorkspace: async (pid) => openedWorkspaces.push(pid) > 0
	};
}

/** Each store gets its own history, as each page load does. */
function newStore() {
	const history = new ReminderHistoryStore();
	return { store: new ReminderStore(history), history };
}

async function settle(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 20));
}

beforeEach(() => {
	localStorage.clear();
	wakeMocks.publish.mockReset().mockResolvedValue([]);
	wakeMocks.register.mockReset().mockResolvedValue(false);
	wakeMocks.registerAll.mockReset().mockResolvedValue(false);
	wakeMocks.fetch.mockReset();
});

afterEach(() => {
	localStorage.clear();
});

/** What the browser shows, as its service worker lists it. */
function notificationsUp() {
	const up: { title: string; tag: string; data: unknown; close: () => void }[] = [];
	const registration = {
		active: {},
		getNotifications: async () => [...up],
		showNotification: async (title: string, options: { tag: string; data: unknown }) => {
			const shown = { title, ...options, close: () => void up.splice(up.indexOf(shown), 1) };
			up.push(shown);
		}
	};
	vi.stubGlobal('Notification', { permission: 'granted' });
	vi.stubGlobal('navigator', {
		serviceWorker: {
			getRegistration: async () => registration,
			getRegistrations: async () => [registration],
			addEventListener: () => undefined,
			removeEventListener: () => undefined
		}
	});
	return up;
}

describe('ReminderStore', () => {
	it('raises an in-app alert when system notifications are unavailable', async () => {
		const { store } = newStore();
		await store.activateProfile(TEST_WORKSPACE, [note({ reminder: 100 })]);
		await vi.waitFor(() =>
			expect(store.alerts).toEqual([
				expect.objectContaining({ noteId: 'n1', title: 'Groceries', workspaceId: TEST_WORKSPACE })
			])
		);
	});

	it('keeps local reminder delivery active when relay device registration fails', async () => {
		const showNotification = vi.fn(async () => undefined);
		vi.stubGlobal('Notification', { permission: 'granted' });
		vi.stubGlobal('navigator', {
			serviceWorker: { getRegistration: async () => ({ active: {}, showNotification }) }
		});
		const due = note({ id: 'registration-failed', reminder: Date.now() - 1 });
		const wakeId = reminderWakeId(due.id, due.reminder as number);
		wakeMocks.publish.mockResolvedValue([{ id: wakeId, fireAt: due.reminder }]);
		wakeMocks.register.mockResolvedValue(false);
		const { store } = newStore();
		await store.activateProfile(TEST_WORKSPACE, []);

		store.sync(TEST_WORKSPACE, [due]);
		store.publish(TEST_WORKSPACE, [due]);

		await vi.waitFor(() => expect(showNotification).toHaveBeenCalledOnce());
		expect(wakeMocks.publish).toHaveBeenCalledWith(TEST_WORKSPACE, [due]);
		expect(wakeMocks.register).toHaveBeenCalledOnce();
	});

	it.each([
		['is late', true, 20_000],
		['cannot come, as the device is offline', false, 1_000]
	])('shows a reminder itself when its push %s', async (_name, online, after) => {
		vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
		const up = notificationsUp();
		const soon = note({ id: `late-${online}`, reminder: Date.now() + 500 });
		const wakeId = reminderWakeId(soon.id, soon.reminder as number);
		wakeMocks.publish.mockResolvedValue([{ id: wakeId, fireAt: soon.reminder }]);
		wakeMocks.register.mockResolvedValue(true);
		const { store } = newStore();
		await store.activateProfile(TEST_WORKSPACE, [soon]);
		store.publish(TEST_WORKSPACE, [soon]);
		await settle();

		vi.setSystemTime(Date.now() + 1_000);
		store.sync(TEST_WORKSPACE, [soon]);
		await settle();
		expect(up).toEqual([]);

		vi.stubGlobal('navigator', { ...navigator, onLine: online });
		vi.setSystemTime(Date.now() + after);
		store.sync(TEST_WORKSPACE, [soon]);
		await vi.waitFor(() => expect(up).toHaveLength(1));
	});

	it('shows a reminder whose push never comes as soon as its time for that is over', async () => {
		const realTimeout = setTimeout;
		const settled = () => new Promise((resolve) => realTimeout(resolve, 20));
		vi.useFakeTimers({
			toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
		});
		const up = notificationsUp();
		const soon = note({ id: 'no-push', reminder: Date.now() + 500 });
		const wakeId = reminderWakeId(soon.id, soon.reminder as number);
		wakeMocks.publish.mockResolvedValue([{ id: wakeId, fireAt: soon.reminder }]);
		wakeMocks.register.mockResolvedValue(true);
		const { store } = newStore();
		const activated = store.activateProfile(TEST_WORKSPACE, [soon]);
		await settled();
		await activated;
		store.publish(TEST_WORKSPACE, [soon]);
		await settled();

		// Nothing else wakes the window: no sync, no clock, no focus.
		await vi.advanceTimersByTimeAsync(15_000);
		await settled();
		expect(up).toEqual([]);
		await vi.advanceTimersByTimeAsync(1_000);
		await settled();
		expect(up).toHaveLength(1);
	});

	it('shows an alert in every window when the system may show none', async () => {
		const due = note({ id: 'two-windows', reminder: Date.now() - 1 });
		const windows = [newStore().store, newStore().store];
		for (const store of windows) await store.activateProfile(TEST_WORKSPACE, []);
		for (const store of windows) {
			store.sync(TEST_WORKSPACE, [due]);
			await settle();
			expect(store.alerts).toHaveLength(1);
		}
	});

	it('leaves a reminder alone that its push showed', async () => {
		const up = notificationsUp();
		const { store } = newStore();
		await store.activateProfile(TEST_WORKSPACE, []);
		const due = note({ id: 'pushed', reminder: Date.now() - 1 });
		await addFiredReminderKeys(TEST_WORKSPACE, [reminderWakeId(due.id, due.reminder as number)]);
		store.sync(TEST_WORKSPACE, [due]);
		await settle();
		expect(up).toEqual([]);
		expect(store.alerts).toEqual([]);
	});

	it('does not re-alert a reminder the user already dismissed', async () => {
		const { store } = newStore();
		const due = note({ reminder: 100 });
		await store.activateProfile(TEST_WORKSPACE, [due]);
		await vi.waitFor(() => expect(store.alerts).toHaveLength(1));
		store.dismiss(reminderWakeId(due.id, 100));
		store.sync(TEST_WORKSPACE, [due]);
		expect(store.alerts).toEqual([]);
	});

	it('takes the notes handed over while the ledger was still being read', async () => {
		const { store } = newStore();
		const loading = store.activateProfile(TEST_WORKSPACE, []);
		store.sync(TEST_WORKSPACE, [note({ id: 'made-meanwhile' })]);
		await loading;
		await vi.waitFor(() => expect(store.alerts).toHaveLength(1));
	});

	it('keeps what the relay took while the ledger was read again', async () => {
		vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
		const up = notificationsUp();
		const soon = note({ id: 'armed-meanwhile', reminder: Date.now() + 500 });
		const wakeId = reminderWakeId(soon.id, soon.reminder as number);
		wakeMocks.publish.mockResolvedValue([{ id: wakeId, fireAt: soon.reminder }]);
		wakeMocks.register.mockResolvedValue(true);
		const { store } = newStore();
		await store.activateProfile(TEST_WORKSPACE, [soon]);
		const detach = store.attach(testHost());
		await settle();

		window.dispatchEvent(new Event('focus'));
		store.publish(TEST_WORKSPACE, [soon]);
		await settle();
		vi.setSystemTime(Date.now() + 1_000);
		store.sync(TEST_WORKSPACE, [soon]);
		await settle();
		expect(up).toEqual([]);
		detach();
	});

	it('leaves the reminders of the workspace being left alone', async () => {
		const { store } = newStore();
		await store.activateProfile(TEST_WORKSPACE, [note({ id: 'kept' })]);
		await vi.waitFor(() => expect(store.alerts).toHaveLength(1));
		// The list empties while the next workspace loads.
		store.sync(OTHER, []);
		expect(store.alerts).toHaveLength(1);
	});

	it('shows a repeat once, at its latest time', async () => {
		const zone = 'UTC';
		const day = 86_400_000;
		const vitamins = note({
			id: 'vitamins',
			reminder: Date.now() - 1,
			repeat: { unit: 'day', every: 1, zone }
		});
		const first = vitamins.reminder!;
		const { store } = newStore();
		await store.activateProfile(TEST_WORKSPACE, [vitamins]);
		await vi.waitFor(() => expect(store.alerts).toHaveLength(1));

		vi.useFakeTimers({ toFake: ['Date'], now: first + day + 1 });
		try {
			store.sync(TEST_WORKSPACE, [vitamins]);
			await vi.waitFor(() =>
				expect(store.alerts.map((alert) => alert.reminder)).toEqual([first + day])
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not replay an in-app alert after reload using only local device state', async () => {
		const due = note({ id: 'local-reload-reminder', reminder: 100 });
		const first = newStore().store;
		await first.activateProfile(TEST_WORKSPACE, [due]);
		await vi.waitFor(() => expect(first.alerts).toHaveLength(1));

		await deleteSyncState(TEST_WORKSPACE, 'scrapscache-fired-reminders');
		const reloaded = new ReminderStore(new ReminderHistoryStore());
		await reloaded.activateProfile(TEST_WORKSPACE, [due]);
		await settle();

		expect(reloaded.alerts).toEqual([]);
	});

	it('claims a system notification once it is displayed and does not replay it after reload', async () => {
		const deliveredWithFiredKeys: string[][] = [];
		const showNotification = vi.fn(async () => {
			deliveredWithFiredKeys.push(await getFiredReminderKeys(TEST_WORKSPACE));
		});
		vi.stubGlobal('Notification', { permission: 'granted' });
		vi.stubGlobal('navigator', {
			serviceWorker: { getRegistration: async () => ({ active: {}, showNotification }) }
		});

		const due = note({ id: 'reload-reminder', reminder: 100 });
		const wakeId = reminderWakeId(due.id, due.reminder as number);
		await newStore().store.activateProfile(TEST_WORKSPACE, [due]);
		await vi.waitFor(() => expect(showNotification).toHaveBeenCalledOnce());

		// The claim follows the display: a display that never happens claims nothing.
		expect(deliveredWithFiredKeys).toEqual([[]]);
		await vi.waitFor(async () =>
			expect(await getFiredReminderKeys(TEST_WORKSPACE)).toEqual([wakeId])
		);
		await vi.waitFor(async () =>
			expect((await readReminderHistory(TEST_WORKSPACE)).map((entry) => entry.id)).toEqual([wakeId])
		);

		await newStore().store.activateProfile(TEST_WORKSPACE, [due]);
		await settle();
		expect(showNotification).toHaveBeenCalledOnce();
	});

	it('does not claim a reminder whose system notification never shows', async () => {
		vi.stubGlobal('Notification', { permission: 'granted' });
		vi.stubGlobal('navigator', {
			serviceWorker: {
				getRegistration: async () => ({
					active: {},
					showNotification: () => new Promise(() => undefined)
				})
			}
		});

		const due = note({ id: 'hung-reminder', reminder: 100 });
		const { store } = newStore();
		await store.activateProfile(TEST_WORKSPACE, [due]);
		await settle();

		expect(await getFiredReminderKeys(TEST_WORKSPACE)).toEqual([]);
		expect(await readReminderHistory(TEST_WORKSPACE)).toEqual([]);
		expect(store.alerts).toEqual([]);
	});

	it('claims an in-app alert only once it is on screen', async () => {
		const due = note({ id: 'fallback-reminder', reminder: 100 });
		const wakeId = reminderWakeId(due.id, due.reminder as number);
		const { store } = newStore();
		await store.activateProfile(TEST_WORKSPACE, [due]);
		await vi.waitFor(() => expect(store.alerts).toHaveLength(1));
		await vi.waitFor(async () =>
			expect(await getFiredReminderKeys(TEST_WORKSPACE)).toEqual([wakeId])
		);
	});

	it('opens the note in its workspace and clears the alert', async () => {
		const { store } = newStore();
		const host = testHost();
		const stop = store.attach(host);
		const due = note({ reminder: 100 });
		await store.activateProfile(TEST_WORKSPACE, [due]);
		await vi.waitFor(() => expect(store.alerts).toHaveLength(1));
		store.open(reminderWakeId(due.id, 100));
		expect(host.opened).toEqual([[TEST_WORKSPACE, 'n1']]);
		expect(store.alerts).toEqual([]);
		stop();
	});

	it('fires a later reminder after the scheduled time', async () => {
		const now = Date.now();
		const { store } = newStore();
		await store.activateProfile(TEST_WORKSPACE, [note({ reminder: now + 5_000 })]);
		expect(store.alerts).toEqual([]);
		vi.useFakeTimers({ now });
		store.sync(TEST_WORKSPACE, [note({ reminder: now + 5_000 })]);
		await vi.advanceTimersByTimeAsync(5_000);
		await vi.waitFor(() => expect(store.alerts[0]?.noteId).toBe('n1'));
		// The fire is also written to the synced history; that write runs on the fake clock.
		await vi.runAllTimersAsync();
	});

	it('takes the text out of an alert already on screen once its note is hidden', async () => {
		const { store } = newStore();
		const due = note({ title: '', body: 'PIN 1234', reminder: 100 });
		await store.activateProfile(TEST_WORKSPACE, [due]);
		await vi.waitFor(() => expect(store.alerts.map((alert) => alert.title)).toEqual(['PIN 1234']));

		store.sync(TEST_WORKSPACE, [{ ...due, secret: true }]);
		expect(store.alerts.map((alert) => alert.title)).toEqual(['Untitled note']);

		// A window shown again hands over what it held before it reads the change.
		store.sync(TEST_WORKSPACE, [due]);
		expect(store.alerts.map((alert) => alert.title)).toEqual(['Untitled note']);
	});

	it('takes the text out of a system notification already up once its note is hidden', async () => {
		const due = note({ id: 'shown', title: '', body: 'PIN 1234', reminder: 100 });
		const up = notificationsUp();
		const { store } = newStore();
		await store.activateProfile(TEST_WORKSPACE, [due]);
		await vi.waitFor(() => expect(up.map((item) => item.title)).toEqual(['PIN 1234']));

		store.sync(TEST_WORKSPACE, [{ ...due, secret: true }]);
		await vi.waitFor(() => expect(up.map((item) => item.title)).toEqual(['Untitled note']));
		expect(up[0]).toMatchObject({ data: { noteId: 'shown', workspaceId: TEST_WORKSPACE } });
	});

	it('leaves a notification alone when an older copy of its hidden note is handed over', async () => {
		const up = notificationsUp();
		const held = note({ id: 'shown', title: 'PIN 1234', secret: true, reminder: 100 });
		const { store } = newStore();
		const stop = store.attach({ ...testHost(), loadNotes: async () => [] });
		await store.activateProfile(TEST_WORKSPACE, [held]);
		await vi.waitFor(() => expect(up).toHaveLength(1));

		// Another window renamed the note, and the notification with it.
		up[0].title = 'Bank';
		window.dispatchEvent(new Event('focus'));
		await settle();
		expect(up.map((item) => item.title)).toEqual(['Bank']);
		stop();
	});

	it('claims fired reminders independently for each workspace', async () => {
		const { store } = newStore();
		const internals = store as unknown as {
			claimFired(alert: { workspaceId: string; wakeId: string; noteId: string }): Promise<void>;
		};
		await store.activateProfile('reminders-a', []);
		const claim = (workspaceId: string) =>
			internals.claimFired({ workspaceId, wakeId: 'shared-wake', noteId: 'n1' });
		await claim('reminders-a');
		expect(await getFiredReminderKeys('reminders-a')).toEqual(['shared-wake']);
		expect(await getFiredReminderKeys('reminders-b')).toEqual([]);

		await store.activateProfile('reminders-b', []);
		await claim('reminders-b');
		expect(await getFiredReminderKeys('reminders-b')).toEqual(['shared-wake']);
	});

	describe('every workspace on the device', () => {
		it('alerts a due reminder from a workspace that is not open, and opens it there', async () => {
			const { store } = newStore();
			const elsewhere = note({ id: 'elsewhere', title: 'Dentist', reminder: 100 });
			const host = testHost({ others: { [OTHER]: [elsewhere] } });
			const stop = store.attach(host);
			await store.activateProfile(TEST_WORKSPACE, []);
			await vi.waitFor(() =>
				expect(store.alerts).toEqual([
					expect.objectContaining({ noteId: 'elsewhere', workspaceId: OTHER })
				])
			);

			store.open(reminderWakeId('elsewhere', 100));

			expect(host.opened).toEqual([[OTHER, 'elsewhere']]);
			stop();
		});

		it("records a reminder in its own workspace's history and outbox", async () => {
			const { store } = newStore();
			const elsewhere = note({ id: 'elsewhere', reminder: 100 });
			const wakeId = reminderWakeId('elsewhere', 100);
			const stop = store.attach(testHost({ others: { [OTHER]: [elsewhere] } }));
			await store.activateProfile(TEST_WORKSPACE, []);
			await vi.waitFor(() => expect(store.alerts).toHaveLength(1));

			store.dismiss(wakeId);

			await vi.waitFor(async () =>
				expect(await readReminderHistory(OTHER)).toEqual([
					expect.objectContaining({
						id: wakeId,
						noteId: 'elsewhere',
						dismissedAt: expect.any(Number)
					})
				])
			);
			expect(await getSyncOutboxKeys(OTHER)).toEqual([]);
			expect(await readReminderHistory(TEST_WORKSPACE)).toEqual([]);
			expect(await getFiredReminderKeys(OTHER)).toEqual([wakeId]);
			stop();
		});

		it('asks a synced workspace that is not open about a reminder it missed', async () => {
			const { store } = newStore();
			const missed = note({ id: 'missed', reminder: Date.now() - 10 * 60_000 });
			const host = testHost({ others: { [OTHER]: [missed] }, linked: [OTHER] });
			const stop = store.attach(host);
			await store.activateProfile(TEST_WORKSPACE, []);
			await vi.waitFor(() => expect(host.reconcile).toHaveBeenCalledWith(OTHER));
			expect(store.alerts).toEqual([]);

			store.receiptsSettled(OTHER);

			await vi.waitFor(() =>
				expect(store.alerts).toEqual([expect.objectContaining({ workspaceId: OTHER })])
			);
			stop();
		});
	});

	describe('synced history', () => {
		it('never names one workspace for the entries of another while it moves', async () => {
			const history = new ReminderHistoryStore();
			await history.hydrate(TEST_WORKSPACE);
			const entry = { id: reminderWakeId('n1', 100), noteId: 'n1', firedAt: 100 };
			history.recordFired(TEST_WORKSPACE, [entry]);
			await history.waitForPendingWrites();
			const heard = vi.fn();
			history.subscribe(heard);

			const moving = history.hydrate(OTHER);
			for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
			history.forgetNotes(OTHER, { gone: 1 });
			await moving;
			await history.waitForPendingWrites();

			expect(heard).not.toHaveBeenCalledWith([entry], OTHER);
			expect(history.ids()).toEqual([]);
		});

		it('records a reminder it shows and the user dismissing it', async () => {
			const { store, history } = newStore();
			const due = note({ reminder: 100 });
			const wakeId = reminderWakeId(due.id, 100);
			await history.hydrate(TEST_WORKSPACE);
			await store.activateProfile(TEST_WORKSPACE, [due]);
			await vi.waitFor(() => expect(store.alerts).toHaveLength(1));
			await vi.waitFor(() => expect(history.get(wakeId)?.firedAt).toBeGreaterThan(0));

			store.dismiss(wakeId);
			expect(history.get(wakeId)?.dismissedAt).toBeGreaterThan(0);
			expect(history.get(wakeId)?.noteId).toBe(due.id);
		});

		it('does not show a reminder another device already showed', async () => {
			const { store, history } = newStore();
			await history.hydrate(TEST_WORKSPACE);
			const due = note({ reminder: 100 });
			await history.receive(
				TEST_WORKSPACE,
				'',
				[
					{
						kind: 'handled',
						noteId: due.id,
						entries: [{ id: reminderWakeId(due.id, 100), noteId: due.id, firedAt: 150 }]
					}
				],
				[],
				0
			);
			await store.activateProfile(TEST_WORKSPACE, [due]);
			await settle();
			expect(store.alerts).toEqual([]);
		});

		it('takes down an alert another device dismissed', async () => {
			const { store, history } = newStore();
			await history.hydrate(TEST_WORKSPACE);
			const due = note({ reminder: 100 });
			const wakeId = reminderWakeId(due.id, 100);
			await store.activateProfile(TEST_WORKSPACE, [due]);
			await vi.waitFor(() => expect(store.alerts).toHaveLength(1));

			await history.receive(
				TEST_WORKSPACE,
				'',
				[
					{
						kind: 'handled',
						noteId: due.id,
						entries: [{ id: wakeId, noteId: due.id, firedAt: 150, dismissedAt: 200 }]
					}
				],
				[],
				0
			);
			expect(store.alerts).toEqual([]);
			await vi.waitFor(async () =>
				expect(await getFiredReminderKeys(TEST_WORKSPACE)).toContain(wakeId)
			);
		});

		it('holds a reminder missed here until a receipt exchange settles, then shows it if nobody handled it', async () => {
			const { store } = newStore();
			const host = testHost({ linked: [TEST_WORKSPACE] });
			const stop = store.attach(host);
			const missed = note({ reminder: Date.now() - 10 * 60_000 });
			await store.activateProfile(TEST_WORKSPACE, [missed]);
			await settle();
			expect(store.alerts).toEqual([]);
			expect(host.reconcile).toHaveBeenCalledOnce();

			store.sync(TEST_WORKSPACE, [missed]);
			expect(host.reconcile).toHaveBeenCalledOnce();

			store.receiptsSettled(TEST_WORKSPACE);
			await vi.waitFor(() => expect(store.alerts).toHaveLength(1));
			stop();
		});

		it('drops a held reminder the receipt channel reports as handled elsewhere', async () => {
			const { store, history } = newStore();
			await history.hydrate(TEST_WORKSPACE);
			const stop = store.attach(testHost({ linked: [TEST_WORKSPACE] }));
			const missed = note({ reminder: Date.now() - 10 * 60_000 });
			await store.activateProfile(TEST_WORKSPACE, [missed]);

			await history.receive(
				TEST_WORKSPACE,
				'',
				[
					{
						kind: 'handled',
						noteId: missed.id,
						entries: [
							{
								id: reminderWakeId(missed.id, missed.reminder!),
								noteId: missed.id,
								firedAt: 1
							}
						]
					}
				],
				[],
				0
			);
			store.receiptsSettled(TEST_WORKSPACE);
			await settle();
			expect(store.alerts).toEqual([]);
			stop();
		});

		it('shows a reminder on time without waiting for the cloud', async () => {
			const { store } = newStore();
			const host = testHost({ linked: [TEST_WORKSPACE] });
			const stop = store.attach(host);
			await store.activateProfile(TEST_WORKSPACE, [note({ reminder: Date.now() - 1 })]);
			await vi.waitFor(() => expect(store.alerts).toHaveLength(1));
			expect(host.reconcile).not.toHaveBeenCalled();
			stop();
		});
	});

	describe('cross-device unsynced reminder wakes', () => {
		const dueTime = () => Date.now() - 1000;

		async function showRemoteWake(store: ReminderStore, wakeId: string, fireAt: number) {
			wakeMocks.fetch.mockResolvedValue([{ id: wakeId, fireAt }]);
			await store.activateProfile(TEST_WORKSPACE, []);
			await store.syncRemoteWakes(TEST_WORKSPACE);
			await vi.waitFor(() => expect(store.alerts).toHaveLength(1));
		}

		it('alerts for a due wake whose note has not synced, and keeps the alert until it does', async () => {
			const { store } = newStore();
			const host = testHost({ linked: [TEST_WORKSPACE] });
			const stop = store.attach(host);
			const fireAt = dueTime();
			const arrived = note({ id: 'remote-note-1', reminder: fireAt });
			const wakeId = reminderWakeId(arrived.id, fireAt);

			await showRemoteWake(store, wakeId, fireAt);
			expect(store.alerts[0]).toMatchObject({ wakeId, noteId: '', title: 'Reminder (Personal)' });
			expect(host.triggerSync).toHaveBeenCalledWith(TEST_WORKSPACE);

			// Other notes arriving first, as a pull usually delivers them, leave the alert alone.
			store.sync(TEST_WORKSPACE, [note({ id: 'unrelated', reminder: null })]);
			expect(store.alerts).toHaveLength(1);

			store.sync(TEST_WORKSPACE, [arrived]);
			expect(store.alerts[0]).toMatchObject({
				wakeId,
				noteId: 'remote-note-1',
				title: 'Groceries'
			});

			store.open(wakeId);
			expect(host.opened).toContainEqual([TEST_WORKSPACE, 'remote-note-1']);
			stop();
		});

		it('opens the workspace to pull the note when an alert has none yet', async () => {
			const { store } = newStore();
			const host = testHost({ linked: [TEST_WORKSPACE] });
			const stop = store.attach(host);
			const fireAt = dueTime();
			const wakeId = reminderWakeId('unsynced-note', fireAt);
			await showRemoteWake(store, wakeId, fireAt);

			store.open(wakeId);
			expect(host.openedWorkspaces).toEqual([TEST_WORKSPACE]);
			expect(host.opened).toEqual([]);
			expect(store.alerts).toHaveLength(0);
			stop();
		});

		it('drops an alert whose note arrives archived or trashed', async () => {
			const { store } = newStore();
			const stop = store.attach(testHost({ linked: [TEST_WORKSPACE] }));
			const fireAt = dueTime();
			const arrived = note({ id: 'remote-note-1', reminder: fireAt, trashed: true });
			await showRemoteWake(store, reminderWakeId(arrived.id, fireAt), fireAt);

			store.sync(TEST_WORKSPACE, [arrived]);
			expect(store.alerts).toHaveLength(0);
			stop();
		});

		it.each([{ archived: true }, { trashed: true }])(
			'ignores a stale relay wake for a note held here as %o',
			async (state) => {
				const { store } = newStore();
				const host = testHost({ linked: [TEST_WORKSPACE] });
				const stop = store.attach(host);
				const fireAt = dueTime();
				const held = note({ id: 'held-note', reminder: fireAt, ...state });
				wakeMocks.fetch.mockResolvedValue([{ id: reminderWakeId(held.id, fireAt), fireAt }]);

				await store.activateProfile(TEST_WORKSPACE, [held]);
				await store.syncRemoteWakes(TEST_WORKSPACE);
				await settle();
				expect(store.alerts).toHaveLength(0);
				expect(host.triggerSync).not.toHaveBeenCalled();
				stop();
			}
		);

		it.each([
			['moved', [note({ id: 'held-note', reminder: Date.now() + 3_600_000 })]],
			['taken off', [note({ id: 'held-note', reminder: null })]],
			['deleted', []]
		])('says nothing at the old time of a reminder %s here', async (_name, now) => {
			const { store } = newStore();
			const host = testHost({ linked: [TEST_WORKSPACE] });
			const stop = store.attach(host);
			const fireAt = Date.now() + 100;
			const held = note({ id: 'held-note', reminder: fireAt });
			const wake = { id: reminderWakeId(held.id, fireAt), fireAt };
			wakeMocks.fetch.mockResolvedValue([wake]);
			await store.activateProfile(TEST_WORKSPACE, [held]);
			await store.syncRemoteWakes(TEST_WORKSPACE);
			store.sync(TEST_WORKSPACE, now);
			expect(store.upcoming().map((item) => item.wakeId)).not.toContain(wake.id);
			await new Promise((resolve) => setTimeout(resolve, 150));
			await store.syncRemoteWakes(TEST_WORKSPACE);
			await settle();
			expect(store.alerts).toEqual([]);
			expect(host.triggerSync).not.toHaveBeenCalled();
			stop();
		});

		it('gives the push of a note not here yet its time as well', async () => {
			vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
			const { store } = newStore();
			const fireAt = Date.now() - 1_000;
			const wake = { id: reminderWakeId('unsynced-note', fireAt), fireAt };
			wakeMocks.fetch.mockResolvedValue([wake]);
			wakeMocks.publish.mockResolvedValue([wake]);
			wakeMocks.register.mockResolvedValue(true);
			await store.activateProfile(TEST_WORKSPACE, []);
			store.publish(TEST_WORKSPACE, []);
			await settle();
			const stop = store.attach(testHost({ linked: [TEST_WORKSPACE] }));
			await store.syncRemoteWakes(TEST_WORKSPACE);
			await settle();
			expect(store.alerts).toEqual([]);

			vi.setSystemTime(Date.now() + 20_000);
			await store.syncRemoteWakes(TEST_WORKSPACE);
			await vi.waitFor(() => expect(store.alerts).toHaveLength(1));
			stop();
		});

		it('joins a fetch already in flight', async () => {
			const { store } = newStore();
			const stop = store.attach(testHost({ linked: [TEST_WORKSPACE] }));
			wakeMocks.fetch.mockClear();
			wakeMocks.fetch.mockResolvedValue([]);
			await store.activateProfile(TEST_WORKSPACE, []);
			await Promise.all([
				store.syncRemoteWakes(TEST_WORKSPACE),
				store.syncRemoteWakes(TEST_WORKSPACE)
			]);
			expect(wakeMocks.fetch).toHaveBeenCalledTimes(1);
			stop();
		});
	});

	it('re-reads what another window saved, and asks the relay only after a sync', async () => {
		vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
		wakeMocks.fetch.mockResolvedValue([]);
		const others: Record<string, ReminderNote[]> = { [OTHER]: [] };
		const { store } = newStore();
		const stop = store.attach(testHost({ others, linked: [OTHER] }));
		await store.activateProfile(TEST_WORKSPACE, []);
		await settle();
		wakeMocks.fetch.mockClear();
		const window_ = new BroadcastChannel('scrapscache-sync-channel');

		others[OTHER] = [note({ title: 'Saved there', reminder: Date.now() + 60_000 })];
		window_.postMessage({ type: 'saved', pid: OTHER });
		await vi.waitFor(() =>
			expect(store.upcoming().map((item) => item.title)).toContain('Saved there')
		);
		expect(wakeMocks.fetch).not.toHaveBeenCalled();

		window_.postMessage({ type: 'local-sync-complete', pid: OTHER });
		await vi.waitFor(() => expect(wakeMocks.fetch).toHaveBeenCalledTimes(1));
		window_.close();
		stop();
		vi.restoreAllMocks();
	});

	describe('a hidden window', () => {
		function hide(): void {
			vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
		}

		it('does not notify a reminder that another window has since removed', async () => {
			hide();
			const { store } = newStore();
			// Storage holds the note without its reminder; this window still has the old copy.
			const host = testHost({ others: { [TEST_WORKSPACE]: [note({ reminder: null })] } });
			const stop = store.attach(host);
			await store.activateProfile(TEST_WORKSPACE, [note({ reminder: 100 })]);
			await settle();
			expect(store.alerts).toEqual([]);
			expect(await getFiredReminderKeys(TEST_WORKSPACE)).toEqual([]);
			stop();
		});

		it('still notifies a reminder that storage confirms', async () => {
			hide();
			const { store } = newStore();
			const due = note({ reminder: 100 });
			const stop = store.attach(testHost({ others: { [TEST_WORKSPACE]: [due] } }));
			await store.activateProfile(TEST_WORKSPACE, [due]);
			await vi.waitFor(() =>
				expect(store.alerts).toEqual([expect.objectContaining({ noteId: 'n1' })])
			);
			stop();
		});

		/** The titles this window puts on the lock screen for `held`, with `loadNotes` as storage. */
		async function notifiedTitles(
			held: ReminderNote,
			loadNotes: ReminderHost['loadNotes']
		): Promise<string[]> {
			hide();
			const up = notificationsUp();
			const { store } = newStore();
			const stop = store.attach({ ...testHost(), loadNotes });
			await store.activateProfile(TEST_WORKSPACE, [held]);
			await vi.waitFor(() => expect(up).toHaveLength(1));
			stop();
			return up.map((item) => item.title);
		}

		it('says nothing of a note whose preview another window has since hidden', async () => {
			const held = note({ title: '', body: 'PIN 1234', reminder: 100 });
			expect(await notifiedTitles(held, async () => [{ ...held, secret: true }])).toEqual([
				'Untitled note'
			]);
		});

		it('does not put back the title it holds for a note another window has renamed', async () => {
			hide();
			const up = notificationsUp();
			const held = note({ title: 'PIN 1234', secret: true, reminder: 100 });
			const { store } = newStore();
			const stop = store.attach({
				...testHost(),
				loadNotes: async () => [{ ...held, title: 'Bank' }]
			});
			await store.activateProfile(TEST_WORKSPACE, [held]);
			await vi.waitFor(() => expect(up).toHaveLength(1));
			await settle();
			expect(up.map((item) => item.title)).toEqual(['Bank']);
			stop();
		});

		it('says nothing of the text when storage cannot tell whether it is hidden', async () => {
			const held = note({ title: '', body: 'PIN 1234', reminder: 100 });
			expect(await notifiedTitles(held, () => Promise.reject(new Error('no read')))).toEqual([
				'Untitled note'
			]);
		});

		/** Reads of `OTHER` after another window reports syncing it. */
		async function readsAfterOtherWindowSynced(): Promise<number> {
			const { store } = newStore();
			const host = testHost({ others: { [OTHER]: [] } });
			const loadNotes = vi.spyOn(host, 'loadNotes');
			const stop = store.attach(host);
			await store.activateProfile(TEST_WORKSPACE, []);
			await settle();
			loadNotes.mockClear();
			const other = new BroadcastChannel('scrapscache-sync-channel');
			other.postMessage({ type: 'local-sync-complete', pid: OTHER });
			await settle();
			other.close();
			stop();
			return loadNotes.mock.calls.filter(([pid]) => pid === OTHER).length;
		}

		it("leaves re-reading another window's sync until it is shown", async () => {
			hide();
			expect(await readsAfterOtherWindowSynced()).toBe(0);
		});

		it("re-reads another window's sync at once while visible", async () => {
			expect(await readsAfterOtherWindowSynced()).toBe(1);
		});
	});
});

describe('ReminderStore.upcoming', () => {
	it('lists what is still to come, soonest first, with a repeat at each of its times', async () => {
		const store = newStore().store;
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
		const store = newStore().store;
		const now = Date.now();
		const notes = Array.from({ length: UPCOMING_LIMIT + 5 }, (_, n) =>
			note({ id: `n${n}`, reminder: now + (n + 1) * HOUR })
		);
		await store.activateProfile(TEST_WORKSPACE, notes);
		expect(store.upcoming(now)).toHaveLength(UPCOMING_LIMIT);
	});

	it('tells its watcher at once and again when the notes change', async () => {
		const store = newStore().store;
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
		const store = newStore().store;
		const shell = testHost();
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
		const store = newStore().store;
		stop = store.attach({ ...testHost(), ...shell });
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

		wakeMocks.fetch.mockResolvedValue([{ id: wake.wakeId, fireAt: at }]);
		await store.syncRemoteWakes(TEST_WORKSPACE);
		expect(store.outdated(wake, 'Reminder (Personal)')).toBe(false);

		wakeMocks.fetch.mockResolvedValue([]);
		await store.syncRemoteWakes(TEST_WORKSPACE);
		expect(store.outdated(wake, 'Reminder (Personal)')).toBe(true);

		// Here now, and hidden: what the system holds never had its text.
		store.sync(TEST_WORKSPACE, [note({ reminder: at, secret: true })]);
		expect(store.outdated(wake, 'Reminder (Personal)')).toBe(false);
	});
});
