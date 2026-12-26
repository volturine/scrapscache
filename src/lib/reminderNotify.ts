// Local reminder display. The relay receives only opaque wake ids and timestamps.
import {
	reminderDueAt,
	reminderNextAt,
	reminderWakeId,
	type ReminderRepeat
} from '#lib/model/index.js';
import { formatReminder } from './utils';
import { plainLine } from './noteLine.js';

export type ReminderNote = {
	id: string;
	title: string;
	body: string;
	/** The preview is hidden: the text stays out of alerts and off the lock screen. */
	secret?: boolean;
	reminder: number | null;
	repeat?: ReminderRepeat | null;
	archived: boolean;
	trashed: boolean;
};

export type ReminderAlert = {
	/** The workspace the note is in, which need not be the open one. */
	workspaceId: string;
	wakeId: string;
	noteId: string;
	reminder: number;
	title: string;
};

export function reminderPreview(note: Pick<ReminderNote, 'title' | 'body' | 'secret'>): string {
	const title = note.title.trim();
	if (title) return title;
	if (note.secret) return 'Untitled note';
	for (const raw of (note.body ?? '').split('\n')) {
		const line = plainLine(raw);
		if (line) return line.slice(0, 80);
	}
	return 'Untitled note';
}

/** A note whose reminder is due, at the time it was due. */
export type DueReminder = { note: ReminderNote; at: number; wakeId: string };

/**
 * Each note's latest due time. A repeat missed several times is due once, for
 * the latest; the ones before it are not shown.
 */
export function dueReminders(notes: ReminderNote[], now: number): DueReminder[] {
	return notes.flatMap((note) => {
		if (note.archived || note.trashed) return [];
		const at = reminderDueAt(note, now);
		return at == null ? [] : [{ note, at, wakeId: reminderWakeId(note.id, at) }];
	});
}

export function nextReminderAt(notes: ReminderNote[], now: number): number | null {
	let next: number | null = null;
	for (const note of notes) {
		if (note.archived || note.trashed) continue;
		const at = reminderNextAt(note, now);
		if (at != null && (next == null || at < next)) next = at;
	}
	return next;
}

export function unfiredDueReminders(
	notes: ReminderNote[],
	fired: Iterable<string>,
	now: number
): DueReminder[] {
	const seen = fired instanceof Set ? fired : new Set(fired);
	return dueReminders(notes, now).filter((due) => !seen.has(due.wakeId));
}

/** How the iPhone app asks the system, which has no Notification API in its web view. */
export type NotificationBackend = {
	permission(): NotificationPermission;
	request(): Promise<NotificationPermission>;
	/** Take down what the system still shows for these reminders. */
	close(wakeIds: ReadonlySet<string>): Promise<void>;
	/** Take down what the system still shows for these notes under a title other than theirs now. */
	removeHiddenText(workspaceId: string, titles: ReadonlyMap<string, string>): Promise<void>;
};

let backend: NotificationBackend | null = null;

/** Fired on `window` when the backend changes, so a settings row rendered earlier asks again. */
export const NOTIFICATION_BACKEND_EVENT = 'scrapscache:notification-backend';

export function useNotificationBackend(next: NotificationBackend | null): void {
	backend = next;
	if (typeof window !== 'undefined') window.dispatchEvent(new Event(NOTIFICATION_BACKEND_EVENT));
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
	if (backend) return backend.permission();
	if (typeof Notification === 'undefined') return 'unsupported';
	return Notification.permission;
}

export async function requestReminderPermission(): Promise<NotificationPermission | 'unsupported'> {
	if (backend) return backend.request();
	if (typeof Notification === 'undefined') return 'unsupported';
	if (Notification.permission !== 'default') return Notification.permission;
	try {
		return await Notification.requestPermission();
	} catch {
		return 'denied';
	}
}

/** Notifications this window has asked for that are not up yet. */
const showing = new Set<Promise<unknown>>();
/** A browser that never answers holds up nothing else for longer than this. */
const SHOWING_MS = 1_000;

function show(
	registration: ServiceWorkerRegistration,
	title: string,
	options: NotificationOptions
): Promise<void> {
	const shown = registration.showNotification(title, options);
	const slow = new Promise((resolve) => setTimeout(resolve, SHOWING_MS));
	const settled: Promise<unknown> = Promise.race([shown, slow])
		.catch(() => undefined)
		.finally(() => showing.delete(settled));
	showing.add(settled);
	return shown;
}

/**
 * Chrome forgets a notification that is still going up while they are listed: it can
 * then be neither found nor clicked. So none may be listed until those are up.
 */
async function allShown(): Promise<void> {
	while (showing.size) await Promise.all(showing);
}

/** What this page showed without a worker: no registration lists those. */
const shownByPage = new Set<{ notification: Notification; alert: ReminderAlert }>();

export async function showReminderNotification(
	alert: ReminderAlert,
	onClick?: () => void
): Promise<boolean> {
	if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
	const payload: NotificationOptions = {
		body: formatReminder(alert.reminder),
		tag: `scrapscache-reminder:${alert.wakeId}`,
		icon: '/icon-192.png',
		data: {
			type: 'reminder',
			noteId: alert.noteId,
			wakeId: alert.wakeId,
			workspaceId: alert.workspaceId,
			reminder: alert.reminder
		}
	};
	try {
		// `ready` never settles while no worker is active (development, a first
		// visit still installing), so ask for the registration as it is now.
		const registration = await navigator.serviceWorker?.getRegistration();
		if (registration?.active) {
			await show(registration, alert.title, payload);
			return true;
		}
		const notification = new Notification(alert.title, payload);
		const shown = { notification, alert };
		shownByPage.add(shown);
		notification.onclose = () => shownByPage.delete(shown);
		notification.onclick = () => {
			onClick?.();
			notification.close();
			window.focus();
		};
		return true;
	} catch {
		return false;
	}
}

/** Every reminder notification still up, whichever of the app's workers showed it. */
async function shownNotifications(): Promise<
	{
		registration: ServiceWorkerRegistration;
		notification: Notification;
		data: Record<string, unknown>;
	}[]
> {
	if (typeof navigator === 'undefined' || !navigator.serviceWorker) return [];
	const registrations = await navigator.serviceWorker.getRegistrations();
	await allShown();
	const shown = await Promise.all(
		registrations.map(async (registration) =>
			(await registration.getNotifications().catch(() => [])).map((notification) => ({
				registration,
				notification,
				data: (notification.data ?? {}) as Record<string, unknown>
			}))
		)
	);
	return shown.flat().filter(({ data }) => data.type === 'reminder');
}

/** Take down system notifications for reminders that were dismissed elsewhere. */
export async function closeReminderNotifications(wakeIds: ReadonlySet<string>): Promise<void> {
	if (!wakeIds.size) return;
	if (backend) return backend.close(wakeIds).catch(() => undefined);
	for (const { notification, alert } of shownByPage) {
		if (wakeIds.has(alert.wakeId)) notification.close();
	}
	try {
		for (const { notification, data } of await shownNotifications()) {
			if (typeof data.wakeId === 'string' && wakeIds.has(data.wakeId)) notification.close();
		}
	} catch {
		/* Notifications stay up; the user can still dismiss them. */
	}
}

/**
 * A notification that went up before its note's preview was hidden still shows the
 * text: one that names the note as it may be named now takes its place. One the page
 * showed without a worker only goes.
 */
export async function removeHiddenText(workspaceId: string, notes: ReminderNote[]): Promise<void> {
	const titles = new Map(
		notes.filter((note) => note.secret).map((note) => [note.id, reminderPreview(note)])
	);
	if (!titles.size) return;
	for (const { notification, alert } of shownByPage) {
		const title = alert.workspaceId === workspaceId && titles.get(alert.noteId);
		if (title && title !== alert.title) notification.close();
	}
	try {
		if (backend) return await backend.removeHiddenText(workspaceId, titles);
		for (const { registration, notification, data } of await shownNotifications()) {
			const title = data.workspaceId === workspaceId && titles.get(String(data.noteId));
			if (!title || title === notification.title) continue;
			await show(registration, title, {
				body: notification.body,
				tag: notification.tag,
				icon: notification.icon,
				data,
				silent: true
			}).catch(() => undefined);
			await allShown();
			// The tag has the new one replace it. Where it did not, or none could be shown,
			// the text goes all the same.
			for (const left of await registration.getNotifications({ tag: notification.tag })) {
				if (left.title !== title) left.close();
			}
		}
	} catch {
		/* The system would not say what it shows, or no longer allows a notification. */
	}
}

/**
 * What to do about notifications the user blocked. An installed app has no
 * browser UI or site settings; its block lives in the device's settings for it.
 */
export function notificationsBlockedHint(installedApp: boolean): string {
	return installedApp
		? "Blocked for this app. Allow notifications for Scraps Cache in the app's settings or your device's notification settings."
		: 'Blocked in the browser. Allow notifications for this site in its settings.';
}
