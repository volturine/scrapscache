import { NOTIFICATION_BACKEND_EVENT, useNotificationBackend } from '#lib/reminderNotify.js';
import { reminderStore } from '#lib/stores/reminders.svelte.js';
import { onAppLink } from './appLinks.js';
import {
	currentPermission,
	onNotificationTap,
	refreshPermission,
	removeDeliveredReminders,
	removeHiddenText,
	requestPermission,
	scheduleReminderNotifications,
	withdrawReminders
} from './localNotifications.js';
import { onRemotePush, registerRemotePush } from './remotePush.js';
import { attachNativeStatusBar } from './statusBar.js';
import { attachReservedRegions } from './reservedRegions.js';

/**
 * What the iPhone app adds to the shell once it is on screen: the status bar
 * follows the theme and leaves the folded Duo's side, the rail keeps under what
 * iOS draws in that side's column, the system fires reminders from the store's
 * schedule and drops the ones answered since, and a link to a note or a pairing
 * that iOS opens here is followed. The relay pushes the reminders the schedule
 * does not hold yet, once it knows which it does.
 */
export function attachNativeApp(): () => void {
	const stopStatusBar = attachNativeStatusBar();
	const stopReservedRegions = attachReservedRegions();
	const withdraw = () => withdrawReminders((held, title) => reminderStore.outdated(held, title));
	const schedule = () => {
		if (currentPermission() !== 'granted') {
			// Nothing to schedule, and nowhere to register; a workspace unlinked
			// since the phone registered is still one to take it off.
			void registerRemotePush(null);
			if (currentPermission() === 'denied') void withdraw().catch(() => undefined);
			return;
		}
		const upcoming = reminderStore.upcoming();
		// Nothing upcoming may only mean that no notes are read yet.
		void (upcoming.length ? scheduleReminderNotifications(upcoming) : withdraw())
			.then(() => registerRemotePush(upcoming))
			.catch(() => undefined);
	};
	useNotificationBackend({
		permission: currentPermission,
		request: async () => {
			const granted = await requestPermission();
			schedule();
			return granted;
		},
		close: removeDeliveredReminders,
		removeHiddenText
	});
	// iOS says nothing when notifications are allowed or blocked in its Settings app,
	// so the answer is asked for again each time the app comes back.
	const refresh = async () => {
		const before = currentPermission();
		if ((await refreshPermission()) !== before) {
			window.dispatchEvent(new Event(NOTIFICATION_BACKEND_EVENT));
		}
		schedule();
	};
	const onVisibility = () => {
		// On the way out, a title typed since the last schedule goes with its reminder.
		if (document.visibilityState === 'hidden') schedule();
		else void refresh().catch(() => undefined);
	};
	document.addEventListener('visibilitychange', onVisibility);
	void refresh().catch(() => undefined);
	const stopUpcoming = reminderStore.watchUpcoming(schedule);
	const tap = onNotificationTap((extra) => reminderStore.openFromSystem(extra));
	const link = onAppLink();
	const push = onRemotePush(() => void reminderStore.syncAllRemoteWakes());
	return () => {
		stopStatusBar();
		stopReservedRegions();
		stopUpcoming();
		document.removeEventListener('visibilitychange', onVisibility);
		useNotificationBackend(null);
		void tap.then((handle) => handle.remove()).catch(() => undefined);
		void link.then((handle) => handle.remove()).catch(() => undefined);
		void push.then((handle) => handle.remove()).catch(() => undefined);
	};
}
