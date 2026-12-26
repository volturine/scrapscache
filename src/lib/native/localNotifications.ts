// Reminders in the iPhone app: the system fires them, from a schedule the app
// keeps current. Nothing leaves the device; the titles are the notes' own.
import type { PluginListenerHandle } from '@capacitor/core';
import {
	LocalNotifications,
	type LocalNotificationSchema,
	type PermissionStatus
} from '@capacitor/local-notifications';
import { wakeNotificationId } from '#lib/model/index.js';
import type { UpcomingReminder } from '#lib/stores/reminders.svelte.js';
import { formatReminder } from '#lib/utils.js';

/** iOS keeps 64 pending notifications per app; later reminders wait for the next sync. */
export const PENDING_LIMIT = 60;

/** What tapping a notification hands back to the app. */
export type NotificationExtra = {
	workspaceId: string;
	noteId: string;
	wakeId: string;
	reminder: number;
};

export function notificationsFor(upcoming: UpcomingReminder[]): LocalNotificationSchema[] {
	return upcoming.slice(0, PENDING_LIMIT).map((item) => {
		const extra: NotificationExtra = {
			workspaceId: item.workspaceId,
			noteId: item.noteId,
			wakeId: item.wakeId,
			reminder: item.at
		};
		return {
			id: wakeNotificationId(item.wakeId),
			title: item.title,
			body: formatReminder(item.at),
			schedule: { at: new Date(item.at) },
			extra
		};
	});
}

/** Names a schedule, so one the system already holds is left alone; a renamed note is a new one. */
export function scheduleSignature(planned: LocalNotificationSchema[]): string {
	return planned
		.map((item) => `${item.id}@${item.schedule?.at?.getTime() ?? 0}:${item.title}`)
		.join('\n');
}

/** The signature of what the system holds; null while that is not known. */
let scheduled: string | null = null;
let changing: Promise<void> = Promise.resolve();

/** One change at a time: one overtaking another would leave older titles in the system. */
function inTurn(change: () => Promise<void>): Promise<void> {
	const turn = changing.then(change);
	changing = turn.catch(() => undefined);
	return turn;
}

/**
 * Replace the system's pending reminders with what is upcoming now. With nothing upcoming,
 * use `withdrawReminders`: the list is also empty before any notes are read.
 */
export function scheduleReminderNotifications(upcoming: UpcomingReminder[]): Promise<void> {
	return inTurn(async () => {
		const planned = notificationsFor(upcoming);
		const signature = scheduleSignature(planned);
		if (signature === scheduled) return;
		scheduled = null;
		const kept = new Set(planned.map((item) => item.id));
		const pending = await LocalNotifications.getPending();
		// Scheduling replaces one with the same id. Taking those off first would lose them if iOS
		// stops the app in between, which it may: this also runs as the app is left.
		const stale = pending.notifications.filter((item) => !kept.has(item.id));
		if (stale.length > 0) {
			await LocalNotifications.cancel({ notifications: stale.map((item) => ({ id: item.id })) });
		}
		await LocalNotifications.schedule({ notifications: planned });
		scheduled = signature;
	});
}

/**
 * Take off reminders the system holds from before, with none to put in their place. While
 * notifications are blocked it takes no new ones, but it may still fire those it holds once
 * they are allowed again, before the app is opened.
 * Each it holds is asked about by what it carries: its reminder may be moved or gone,
 * so it cannot be looked up among those still to come.
 */
export function withdrawReminders(
	outdated: (held: NotificationExtra, title: string) => boolean
): Promise<void> {
	return inTurn(async () => {
		const { notifications } = await LocalNotifications.getPending();
		const stale = notifications.filter((item) => {
			const extra = readExtra(item.extra);
			return extra !== null && outdated(extra, item.title);
		});
		if (!stale.length) return;
		scheduled = null;
		await LocalNotifications.cancel({ notifications: stale.map((item) => ({ id: item.id })) });
	});
}

/** Take reminders that were answered, here or on another device, out of Notification Center. */
export async function removeDeliveredReminders(wakeIds: ReadonlySet<string>): Promise<void> {
	if (!wakeIds.size) return;
	await LocalNotifications.removeDeliveredNotificationsById({
		ids: [...wakeIds].map(wakeNotificationId)
	});
}

/**
 * Take notifications that show text of a note hidden since out of Notification Center.
 * None goes up in their place: iOS would announce it as a new one, and the app is open.
 */
export async function removeHiddenText(
	workspaceId: string,
	titles: ReadonlyMap<string, string>
): Promise<void> {
	const { notifications } = await LocalNotifications.getDeliveredNotifications();
	const ids = notifications
		.filter((item) => {
			const extra = readExtra(item.extra);
			if (extra?.workspaceId !== workspaceId) return false;
			const title = titles.get(extra.noteId);
			return title !== undefined && title !== item.title;
		})
		.map((item) => item.id);
	if (ids.length) await LocalNotifications.removeDeliveredNotificationsById({ ids });
}

function permissionOf(status: PermissionStatus): NotificationPermission {
	if (status.display === 'granted') return 'granted';
	if (status.display === 'denied') return 'denied';
	return 'default';
}

let permission: NotificationPermission = 'default';

/** The answer last heard from the system; `refreshPermission` asks it again. */
export function currentPermission(): NotificationPermission {
	return permission;
}

export async function refreshPermission(): Promise<NotificationPermission> {
	permission = permissionOf(await LocalNotifications.checkPermissions());
	return permission;
}

export async function requestPermission(): Promise<NotificationPermission> {
	permission = permissionOf(await LocalNotifications.requestPermissions());
	return permission;
}

export function readExtra(value: unknown): NotificationExtra | null {
	if (!value || typeof value !== 'object') return null;
	const extra = value as Partial<NotificationExtra>;
	if (typeof extra.workspaceId !== 'string' || typeof extra.wakeId !== 'string') return null;
	if (typeof extra.noteId !== 'string' || typeof extra.reminder !== 'number') return null;
	return {
		workspaceId: extra.workspaceId,
		noteId: extra.noteId,
		wakeId: extra.wakeId,
		reminder: extra.reminder
	};
}

/** A tap on a reminder notification, with what it was about. */
export function onNotificationTap(
	handler: (extra: NotificationExtra) => void
): Promise<PluginListenerHandle> {
	return LocalNotifications.addListener('localNotificationActionPerformed', (action) => {
		const extra = readExtra(action.notification.extra);
		if (extra) handler(extra);
	});
}
