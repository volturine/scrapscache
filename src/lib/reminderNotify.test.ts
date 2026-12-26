import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	closeReminderNotifications,
	dueReminders,
	nextReminderAt,
	reminderPreview,
	removeHiddenText,
	requestReminderPermission,
	showReminderNotification,
	unfiredDueReminders
} from './reminderNotify';
import { reminderWakeId, type ReminderRepeat } from '#lib/model/index.js';

function note(
	partial: Partial<{
		id: string;
		title: string;
		body: string;
		reminder: number | null;
		repeat: ReminderRepeat;
		secret: boolean;
		archived: boolean;
		trashed: boolean;
	}> = {}
) {
	return {
		id: '550e8400-e29b-41d4-a716-446655440000',
		title: 'Groceries',
		body: '',
		reminder: 100,
		archived: false,
		trashed: false,
		...partial
	};
}

describe('reminderPreview', () => {
	it('uses title, body fallback, and an untitled fallback', () => {
		expect(reminderPreview({ title: ' Buy milk ', body: 'ignored' })).toBe('Buy milk');
		expect(reminderPreview({ title: '', body: '\n[ ] Pick up oat milk\nmore' })).toBe(
			'Pick up oat milk'
		);
		expect(reminderPreview({ title: '', body: '   \n[ ]   ' })).toBe('Untitled note');
	});

	it('says nothing of the text of a note whose preview is hidden', () => {
		expect(reminderPreview({ title: '', body: 'PIN 1234', secret: true })).toBe('Untitled note');
		expect(reminderPreview({ title: 'Bank', body: 'PIN 1234', secret: true })).toBe('Bank');
	});

	it('strips markdown bullet markers from body previews', () => {
		expect(reminderPreview({ title: '', body: '- Oat milk' })).toBe('Oat milk');
		expect(reminderPreview({ title: '', body: '  * Oat milk' })).toBe('Oat milk');
		expect(reminderPreview({ title: '', body: '+ [ ] Oat milk' })).toBe('Oat milk');
		expect(reminderPreview({ title: '', body: 'plain - text' })).toBe('plain - text');
	});
});

describe('reminder scheduling', () => {
	const now = 1_000;

	it('detects due reminders and skips a fired wake id', () => {
		const due = note({ reminder: now });
		const wakeId = reminderWakeId(due.id, now);
		expect(dueReminders([due], now)).toEqual([{ note: due, at: now, wakeId }]);
		expect(unfiredDueReminders([due], [wakeId], now)).toEqual([]);
		expect(unfiredDueReminders([due], [], now)).toEqual([{ note: due, at: now, wakeId }]);
	});

	it('takes a repeat as due once, at its latest time, and fires each time once', () => {
		const DAY = 86_400_000;
		const first = Date.UTC(2026, 9, 20, 9);
		const daily = note({ reminder: first, repeat: { unit: 'day', every: 1, zone: 'UTC' } });
		const later = first + 2 * DAY + 60_000;
		const latest = first + 2 * DAY;
		const wakeId = reminderWakeId(daily.id, latest);
		expect(dueReminders([daily], later)).toEqual([{ note: daily, at: latest, wakeId }]);
		expect(unfiredDueReminders([daily], [wakeId], later)).toEqual([]);
		// The next day it is due again, under a new wake id.
		expect(unfiredDueReminders([daily], [wakeId], later + DAY)).toHaveLength(1);
		expect(nextReminderAt([daily], later)).toBe(latest + DAY);
	});

	it('finds the soonest future reminder', () => {
		expect(
			nextReminderAt(
				[note({ id: 'a', reminder: now + 50 }), note({ id: 'b', reminder: now + 10 })],
				now
			)
		).toBe(now + 10);
		expect(nextReminderAt([note({ reminder: now })], now)).toBeNull();
	});
});

describe('system notifications', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('requests permission only while it is still default', async () => {
		const requestPermission = vi.fn().mockResolvedValue('granted');
		vi.stubGlobal('Notification', { permission: 'default', requestPermission });
		await expect(requestReminderPermission()).resolves.toBe('granted');
		expect(requestPermission).toHaveBeenCalledOnce();
	});

	it('uses the wake id as the notification dedupe tag', async () => {
		const show = vi.fn().mockResolvedValue(undefined);
		vi.stubGlobal('Notification', { permission: 'granted' });
		vi.stubGlobal('navigator', {
			serviceWorker: { getRegistration: async () => ({ active: {}, showNotification: show }) }
		});
		const wakeId = reminderWakeId('n1', 1);
		await expect(
			showReminderNotification({
				workspaceId: 'home',
				wakeId,
				noteId: 'n1',
				reminder: 1,
				title: 'Groceries'
			})
		).resolves.toBe(true);
		expect(show).toHaveBeenCalledWith(
			'Groceries',
			expect.objectContaining({
				tag: `scrapscache-reminder:${wakeId}`,
				data: { type: 'reminder', noteId: 'n1', wakeId, workspaceId: 'home', reminder: 1 }
			})
		);
	});

	it('falls back to a page notification without waiting for a worker to control the page', async () => {
		const shown: string[] = [];
		class PageNotification {
			static permission = 'granted';
			onclick: (() => void) | null = null;
			constructor(title: string) {
				shown.push(title);
			}
			close() {}
		}
		vi.stubGlobal('Notification', PageNotification);
		// Nothing registered: `ready` stays pending for the life of the page.
		vi.stubGlobal('navigator', {
			serviceWorker: { ready: new Promise(() => undefined), getRegistration: async () => undefined }
		});
		const timeout = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 200));
		const result = showReminderNotification({
			workspaceId: 'home',
			wakeId: reminderWakeId('n1', 1),
			noteId: 'n1',
			reminder: 1,
			title: 'Groceries'
		});
		await expect(Promise.race([result, timeout])).resolves.toBe(true);
		expect(shown).toEqual(['Groceries']);
	});

	it('uses the page notification while a registered worker is still installing', async () => {
		const shown: string[] = [];
		class PageNotification {
			static permission = 'granted';
			constructor(title: string) {
				shown.push(title);
			}
			close() {}
		}
		vi.stubGlobal('Notification', PageNotification);
		const show = vi.fn();
		vi.stubGlobal('navigator', {
			serviceWorker: {
				ready: new Promise(() => undefined),
				getRegistration: async () => ({ active: null, showNotification: show })
			}
		});
		await expect(
			showReminderNotification({
				workspaceId: 'home',
				wakeId: reminderWakeId('n1', 1),
				noteId: 'n1',
				reminder: 1,
				title: 'Groceries'
			})
		).resolves.toBe(true);
		expect(show).not.toHaveBeenCalled();
		expect(shown).toEqual(['Groceries']);
	});

	it('does not show a system notification without permission', async () => {
		vi.stubGlobal('Notification', { permission: 'denied' });
		await expect(
			showReminderNotification({
				workspaceId: 'home',
				wakeId: reminderWakeId('n1', 1),
				noteId: 'n1',
				reminder: 1,
				title: 'Groceries'
			})
		).resolves.toBe(false);
	});
});

describe('closing reminders across workspace subscriptions', () => {
	it('closes matching notifications in the root and workspace registrations', async () => {
		const root = { data: { type: 'reminder', wakeId: 'handled' }, close: vi.fn() };
		const workspace = { data: { type: 'reminder', wakeId: 'handled' }, close: vi.fn() };
		const other = { data: { type: 'reminder', wakeId: 'unhandled' }, close: vi.fn() };
		vi.stubGlobal('navigator', {
			serviceWorker: {
				getRegistrations: async () => [
					{ getNotifications: async () => [root] },
					{ getNotifications: async () => [workspace, other] }
				]
			}
		});
		try {
			await closeReminderNotifications(new Set(['handled']));
			expect(root.close).toHaveBeenCalledOnce();
			expect(workspace.close).toHaveBeenCalledOnce();
			expect(other.close).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('lists nothing while a notification is still going up, which Chrome would forget', async () => {
		let up = () => {};
		const getNotifications = vi.fn(async () => []);
		const registration = {
			active: {},
			getNotifications,
			showNotification: () => new Promise<void>((resolve) => (up = resolve))
		};
		vi.stubGlobal('Notification', { permission: 'granted' });
		vi.stubGlobal('navigator', {
			serviceWorker: {
				getRegistration: async () => registration,
				getRegistrations: async () => [registration]
			}
		});
		try {
			const shown = showReminderNotification({
				workspaceId: 'home',
				wakeId: 'wake',
				noteId: 'n1',
				reminder: 1,
				title: 'Groceries'
			});
			const closing = closeReminderNotifications(new Set(['another']));
			await new Promise((resolve) => setTimeout(resolve, 10));
			expect(getNotifications).not.toHaveBeenCalled();
			up();
			await Promise.all([shown, closing]);
			expect(getNotifications).toHaveBeenCalledOnce();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('leaves it to the iPhone app, which shows reminders without a service worker', async () => {
		const { useNotificationBackend } = await import('./reminderNotify');
		const close = vi.fn(async () => undefined);
		useNotificationBackend({
			permission: () => 'granted',
			request: async () => 'granted',
			close,
			removeHiddenText: async () => undefined
		});
		try {
			await closeReminderNotifications(new Set());
			expect(close).not.toHaveBeenCalled();
			const handled = new Set(['handled']);
			await closeReminderNotifications(handled);
			expect(close).toHaveBeenCalledExactlyOnceWith(handled);
			// The system refusing must not fail the sync that learned of the answer.
			close.mockRejectedValueOnce(new Error('no notification center'));
			await expect(closeReminderNotifications(handled)).resolves.toBeUndefined();
		} finally {
			useNotificationBackend(null);
		}
	});
});

describe('a notification the page shows itself, without an active worker', () => {
	let up: PageNotification[] = [];
	class PageNotification {
		static permission = 'granted';
		onclick: (() => void) | null = null;
		onclose: (() => void) | null = null;
		readonly tag: string;
		constructor(
			readonly title: string,
			{ tag = '' }: NotificationOptions
		) {
			this.tag = tag;
			const replaced = up.find((item) => item.tag === tag);
			up.push(this);
			// A browser says so only once the new one is made.
			if (replaced) queueMicrotask(() => replaced.close());
		}
		close() {
			up = up.filter((item) => item !== this);
			this.onclose?.();
		}
	}

	async function showPin(noteId: string, workspaceId = 'home') {
		await showReminderNotification({
			workspaceId,
			wakeId: `wake-${noteId}`,
			noteId,
			reminder: 1,
			title: 'PIN 1234'
		});
	}

	beforeEach(() => {
		up = [];
		vi.stubGlobal('Notification', PageNotification);
		vi.stubGlobal('navigator', {
			serviceWorker: { getRegistration: async () => undefined, getRegistrations: async () => [] }
		});
	});
	afterEach(() => vi.unstubAllGlobals());

	it('goes once the preview of its note is hidden', async () => {
		await showPin('n1');
		await showPin('n2');
		const hidden = note({ id: 'n1', title: '', body: 'PIN 1234', secret: true });
		await removeHiddenText('another', [hidden]);
		expect(up).toHaveLength(2);
		await removeHiddenText('home', [hidden]);
		expect(up).toHaveLength(1);
		// One named without its text stays.
		await removeHiddenText('home', [note({ id: 'n2', title: 'PIN 1234', secret: true })]);
		expect(up).toHaveLength(1);
	});

	it('goes too when it took the place of the same note in another workspace', async () => {
		await showPin('n1', 'copy');
		await showPin('n1');
		expect(up).toHaveLength(1);
		await removeHiddenText('home', [note({ id: 'n1', title: '', body: 'PIN 1234', secret: true })]);
		expect(up).toEqual([]);
	});

	it('goes once its reminder was answered elsewhere', async () => {
		await showPin('n1');
		await showPin('n2');
		await closeReminderNotifications(new Set(['wake-n1']));
		expect(up).toHaveLength(1);
		await closeReminderNotifications(new Set(['wake-n2']));
		expect(up).toEqual([]);
	});
});
