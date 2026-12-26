import { describe, expect, it, vi } from 'vitest';
import { LocalNotifications } from '@capacitor/local-notifications';
import { wakeNotificationId } from '#lib/model/index.js';
import type { UpcomingReminder } from '#lib/stores/reminders.svelte.js';
import {
	notificationsFor,
	PENDING_LIMIT,
	readExtra,
	removeDeliveredReminders,
	removeHiddenText,
	scheduleReminderNotifications,
	scheduleSignature,
	withdrawReminders
} from './localNotifications.js';

vi.mock('@capacitor/local-notifications', () => ({
	LocalNotifications: {
		removeDeliveredNotificationsById: vi.fn(async () => undefined),
		getDeliveredNotifications: vi.fn(),
		getPending: vi.fn(),
		cancel: vi.fn(async () => undefined),
		schedule: vi.fn(async () => undefined)
	}
}));

const at = Date.UTC(2030, 0, 7, 9, 0);
const reminder = (n: number): UpcomingReminder => ({
	workspaceId: 'w1',
	noteId: `note-${n}`,
	wakeId: `wake-${n}`,
	at: at + n * 60_000,
	title: `Note ${n}`
});

describe('notificationsFor', () => {
	it('names the note, says when, and keeps what a tap needs', () => {
		const [planned] = notificationsFor([reminder(1)]);
		expect(planned.id).toBe(wakeNotificationId('wake-1'));
		expect(planned.title).toBe('Note 1');
		expect(planned.schedule?.at?.getTime()).toBe(at + 60_000);
		expect(planned.extra).toEqual({
			workspaceId: 'w1',
			noteId: 'note-1',
			wakeId: 'wake-1',
			reminder: at + 60_000
		});
	});

	it('hands the system only as many as it keeps', () => {
		const many = Array.from({ length: PENDING_LIMIT + 10 }, (_, n) => reminder(n));
		expect(notificationsFor(many)).toHaveLength(PENDING_LIMIT);
	});
});

describe('scheduleSignature', () => {
	it('changes when a reminder moves, and not otherwise', () => {
		const same = scheduleSignature(notificationsFor([reminder(1), reminder(2)]));
		expect(scheduleSignature(notificationsFor([reminder(1), reminder(2)]))).toBe(same);
		const moved = { ...reminder(2), at: at + 5 * 60_000 };
		expect(scheduleSignature(notificationsFor([reminder(1), moved]))).not.toBe(same);
		// A renamed note must reach the system too, or it fires with the old title.
		const renamed = { ...reminder(2), title: 'Note 2, renamed' };
		expect(scheduleSignature(notificationsFor([reminder(1), renamed]))).not.toBe(same);
	});
});

describe('scheduleReminderNotifications', () => {
	it('takes off only what is no longer planned, so a stop on the way loses nothing', async () => {
		const held = notificationsFor([reminder(1), reminder(2)]);
		vi.mocked(LocalNotifications.getPending).mockResolvedValue({
			notifications: held.map(({ id, title, body }) => ({ id, title, body }))
		});

		await scheduleReminderNotifications([{ ...reminder(1), title: 'Renamed' }]);

		expect(LocalNotifications.cancel).toHaveBeenCalledExactlyOnceWith({
			notifications: [{ id: wakeNotificationId('wake-2') }]
		});
		expect(LocalNotifications.schedule).toHaveBeenCalledExactlyOnceWith({
			notifications: [expect.objectContaining({ id: held[0].id, title: 'Renamed' })]
		});
	});

	it('ends with the last schedule asked for, whichever the system answers first', async () => {
		const pending = new Map<number, string>();
		vi.mocked(LocalNotifications.getPending).mockImplementation(async () => ({
			notifications: [...pending].map(([id, title]) => ({ id, title, body: '' }))
		}));
		// The system takes longer over the first change than over the next.
		let slow = true;
		vi.mocked(LocalNotifications.schedule).mockImplementation(async ({ notifications }) => {
			const wait = slow ? 20 : 0;
			slow = false;
			await new Promise((resolve) => setTimeout(resolve, wait));
			for (const item of notifications) pending.set(item.id, item.title);
			return { notifications: [] };
		});
		const hidden = { ...reminder(5), title: 'Untitled note' };
		await scheduleReminderNotifications([hidden]);

		// Shown and hidden again before the system has taken the first of the two.
		slow = true;
		const shown = scheduleReminderNotifications([{ ...hidden, title: 'PIN 1234' }]);
		await Promise.all([shown, scheduleReminderNotifications([hidden])]);

		expect([...pending.values()]).toEqual(['Untitled note']);
	});
});

describe('withdrawReminders', () => {
	it('takes off those said to be outdated by what they carry, and asks for no change else', async () => {
		const held = notificationsFor([reminder(1), reminder(2)]);
		vi.mocked(LocalNotifications.getPending).mockResolvedValue({
			notifications: held.map(({ id, title, body, extra }) => ({ id, title, body, extra }))
		});
		const cancel = vi.mocked(LocalNotifications.cancel).mockClear();

		const outdated = vi.fn((item: { noteId: string }) => item.noteId === 'note-1');
		await withdrawReminders(outdated);
		expect(outdated).toHaveBeenCalledWith(held[0].extra, 'Note 1');
		expect(cancel).toHaveBeenCalledExactlyOnceWith({ notifications: [{ id: held[0].id }] });

		// The plugin rejects an empty list.
		cancel.mockClear();
		await withdrawReminders(() => false);
		expect(cancel).not.toHaveBeenCalled();
	});
});

describe('removeHiddenText', () => {
	it('removes what Notification Center shows of a note hidden since', async () => {
		const up = notificationsFor([
			{ ...reminder(1), title: 'PIN 1234' },
			{ ...reminder(2), title: 'Untitled note' },
			reminder(3)
		]);
		vi.mocked(LocalNotifications.getDeliveredNotifications).mockResolvedValue({
			notifications: up.map(({ id, title, body, extra }) => ({ id, title, body, extra }))
		});
		const remove = vi.mocked(LocalNotifications.removeDeliveredNotificationsById);
		remove.mockClear();

		const titles = new Map([
			['note-1', 'Untitled note'],
			['note-2', 'Untitled note']
		]);
		await removeHiddenText('another', titles);
		expect(remove).not.toHaveBeenCalled();
		await removeHiddenText('w1', titles);
		expect(remove).toHaveBeenCalledExactlyOnceWith({ ids: [up[0].id] });
	});
});

describe('readExtra', () => {
	it('takes back what was handed over, and nothing else', () => {
		const extra = { workspaceId: 'w1', noteId: 'n1', wakeId: 'k1', reminder: at };
		expect(readExtra(extra)).toEqual(extra);
		expect(readExtra({ ...extra, reminder: 'soon' })).toBeNull();
		expect(readExtra(null)).toBeNull();
		expect(readExtra('x')).toBeNull();
	});
});

describe('removeDeliveredReminders', () => {
	it('removes the notifications of the answered reminders, by the ids they were scheduled under', async () => {
		const remove = vi.mocked(LocalNotifications.removeDeliveredNotificationsById);
		remove.mockClear();
		await removeDeliveredReminders(new Set(['wake-1', 'wake-2']));
		expect(remove).toHaveBeenCalledExactlyOnceWith({
			ids: [wakeNotificationId('wake-1'), wakeNotificationId('wake-2')]
		});
		expect(notificationsFor([reminder(1)])[0].id).toBe(wakeNotificationId('wake-1'));
	});

	it('asks the system nothing when no reminder was answered', async () => {
		const remove = vi.mocked(LocalNotifications.removeDeliveredNotificationsById);
		remove.mockClear();
		await removeDeliveredReminders(new Set());
		expect(remove).not.toHaveBeenCalled();
	});
});
