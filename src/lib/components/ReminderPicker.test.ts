import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backLayers } from '#lib/backLayers.svelte.js';
import { createSyncIdentity } from '#lib/syncPairing.js';
import { useNotificationBackend } from '#lib/reminderNotify.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import ReminderPicker from './ReminderPicker.svelte';
import { forgetSyncStates } from '../../tests/syncing';

const editorActions = vi.hoisted(() => ({
	openNote: vi.fn(),
	startNewNote: vi.fn(),
	closeNote: vi.fn()
}));
vi.mock('#lib/editorContext.js', () => ({ useEditorActions: () => editorActions }));
const shell = vi.hoisted(() => ({ native: false }));
vi.mock('#lib/native.js', () => ({ isNativeApp: () => shell.native }));
const wake = vi.hoisted(() => ({ register: vi.fn(async () => false) }));
vi.mock('#lib/reminderWake.js', async (original) => ({
	...(await original<typeof import('#lib/reminderWake.js')>()),
	registerAllReminderDevices: wake.register
}));

const reminder = new Date(2026, 7, 12, 15, 30, 0, 0).getTime();

afterEach(() => {
	vi.useRealTimers();
});

describe('ReminderPicker date and time controls', () => {
	it('shows a 24-hour wheel and per-minute steps', () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		const hourOptions = screen
			.getByRole('listbox', { name: 'Hour' })
			.querySelectorAll('[role="option"]');
		expect(hourOptions).toHaveLength(24);
		expect(hourOptions[0].textContent).toBe('00');
		expect(hourOptions[23].textContent).toBe('23');
		expect(hourOptions[15].getAttribute('aria-selected')).toBe('true');
		expect(screen.queryByRole('listbox', { name: 'AM/PM' })).toBeNull();

		const minuteBox = screen.getByRole('listbox', { name: 'Minute' });
		const minuteOptions = minuteBox.querySelectorAll('[role="option"]');
		expect(minuteOptions).toHaveLength(60);
		expect(minuteOptions[0].textContent).toBe('00');
		expect(minuteOptions[1].textContent).toBe('01');
		expect(minuteOptions[59].textContent).toBe('59');
		expect(minuteOptions[30].getAttribute('aria-selected')).toBe('true');
	});

	it('opens a date picker when the date label is pressed', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		expect(screen.queryByRole('grid')).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));

		expect(screen.getByRole('grid')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'August 2026' })).toBeTruthy();
		expect(screen.queryByRole('listbox', { name: 'Minute' })).toBeNull();

		// The same button goes back to the time.
		const date = screen.getByRole('button', { name: 'Choose date' });
		expect(date.getAttribute('aria-expanded')).toBe('true');
		await fireEvent.click(date);
		expect(screen.queryByRole('grid')).toBeNull();
		expect(screen.getByRole('listbox', { name: 'Minute' })).toBeTruthy();
	});

	it('closes on the day already picked, keeping it and the focus', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		await fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));
		await fireEvent.click(within(screen.getByRole('grid')).getByText('12'));
		await tick();

		expect(screen.queryByRole('grid')).toBeNull();
		const date = screen.getByRole('button', { name: 'Choose date' });
		expect(date.textContent).toContain('12');
		expect(document.activeElement).toBe(date);
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
	});

	it('picks a day with Enter and brings up the month of a date set outside the calendar', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		await fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));
		await fireEvent.keyDown(within(screen.getByRole('grid')).getAllByText('31')[1], {
			key: 'Enter'
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Next day' }));

		expect(screen.getByRole('button', { name: 'September 2026' })).toBeTruthy();
	});

	it('leaves the caret in the typed time after the arrow keys were used in the calendar', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });
		const frame = () => new Promise((resolve) => setTimeout(resolve, 40));
		await fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));
		const day = within(screen.getByRole('grid')).getByText('12');
		day.focus();
		await fireEvent.keyDown(day, { key: 'ArrowDown' });
		await vi.waitFor(() => expect(document.activeElement?.textContent).toContain('19'));

		const field = screen.getByRole('textbox', { name: 'Type a date or time' });
		field.focus();
		await vi.waitFor(async () => {
			await fireEvent.input(field, { target: { value: '5 march 2027' } });
			expect(screen.getByRole('button', { name: 'March 2027' })).toBeTruthy();
		});
		await frame();

		expect(document.activeElement).toBe(field);
	});

	it('keeps day arrows independent of the date picker', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		await fireEvent.click(screen.getByRole('button', { name: 'Next day' }));

		expect(screen.getByRole('button', { name: 'Choose date' }).textContent).toContain('13');
		expect(screen.queryByRole('grid')).toBeNull();
	});

	it('changes the selected day from the date picker', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		await fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));
		await fireEvent.click(within(screen.getByRole('grid')).getByText('21'));

		expect(screen.queryByRole('grid')).toBeNull();
		expect(screen.getByRole('button', { name: 'Choose date' }).textContent).toContain('21');
	});

	it('jumps months from the month grid', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		await fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));
		await fireEvent.click(screen.getByRole('button', { name: 'August 2026' }));
		await fireEvent.click(screen.getByText('Oct'));

		expect(screen.getByRole('button', { name: 'October 2026' }).textContent).toContain('October');
		expect(screen.getByRole('grid')).toBeTruthy();
	});

	it('wraps the hour wheel from 23 to 00', async () => {
		const late = new Date(2026, 7, 12, 23, 30, 0, 0).getTime();
		render(ReminderPicker, { props: { reminder: late, onClose: () => {} } });

		await fireEvent.keyDown(screen.getByRole('listbox', { name: 'Hour' }), { key: 'ArrowDown' });

		expect(
			within(screen.getByRole('listbox', { name: 'Hour' }))
				.getByRole('option', { name: '00' })
				.getAttribute('aria-selected')
		).toBe('true');
	});

	it('wraps the minute wheel from 00 to 59', async () => {
		const onHour = new Date(2026, 7, 12, 15, 0, 0, 0).getTime();
		render(ReminderPicker, { props: { reminder: onHour, onClose: () => {} } });

		await fireEvent.keyDown(screen.getByRole('listbox', { name: 'Minute' }), { key: 'ArrowUp' });

		expect(
			within(screen.getByRole('listbox', { name: 'Minute' }))
				.getByRole('option', { name: '59' })
				.getAttribute('aria-selected')
		).toBe('true');
	});
});

describe('ReminderPicker mobile wheel controls', () => {
	it('switches between time wheels and date wheels on mobile', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {}, forceMode: 'mobile' } });

		// Initially shows time wheels
		expect(screen.getByRole('listbox', { name: 'Hour' })).toBeTruthy();
		expect(screen.getByRole('listbox', { name: 'Minute' })).toBeTruthy();
		expect(screen.queryByRole('listbox', { name: 'Day' })).toBeNull();
		expect(screen.queryByRole('grid')).toBeNull();

		// Clicking date button toggles to date wheels
		await fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));
		expect(screen.getByRole('listbox', { name: 'Day' })).toBeTruthy();
		expect(screen.getByRole('listbox', { name: 'Month' })).toBeTruthy();
		expect(screen.getByRole('listbox', { name: 'Year' })).toBeTruthy();
		expect(screen.queryByRole('listbox', { name: 'Hour' })).toBeNull();
		expect(screen.queryByRole('grid')).toBeNull();

		// Selecting a day on mobile wheel
		await fireEvent.click(
			within(screen.getByRole('listbox', { name: 'Day' })).getByRole('option', { name: '20' })
		);
		expect(screen.getByRole('button', { name: 'Choose date' }).textContent).toContain('20');

		// Clicking date button again toggles back to time wheels
		await fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));
		expect(screen.getByRole('listbox', { name: 'Hour' })).toBeTruthy();
		expect(screen.getByRole('listbox', { name: 'Minute' })).toBeTruthy();
		expect(screen.queryByRole('listbox', { name: 'Day' })).toBeNull();
	});
});

describe('ReminderPicker remaining time', () => {
	it('keeps the 31st when the month wheel is turned past a shorter month', async () => {
		render(ReminderPicker, {
			props: {
				reminder: new Date(2027, 0, 31, 9).getTime(),
				onClose: () => {},
				forceMode: 'mobile'
			}
		});
		const date = screen.getByRole('button', { name: 'Choose date' });
		await fireEvent.click(date);
		const month = screen.getByRole('listbox', { name: 'Month' });

		await fireEvent.wheel(month, { deltaY: 36 });
		expect(date.textContent).toContain('Feb 28');
		await fireEvent.wheel(month, { deltaY: 36 });
		expect(date.textContent).toContain('Mar 31');
	});

	it('shows time left and only the closed-app alerts note', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 7, 12, 14, 30, 0, 0));
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		expect(screen.getByText('in 1 hour')).toBeTruthy();
		expect(screen.queryByText(/Notifies on this device/)).toBeNull();
		// jsdom has no push support, which no setting can fix.
		expect(
			screen.getByText("This browser can't show alerts while the app is closed.")
		).toBeTruthy();
	});

	it('keeps cancel on the left with remove, and save on the right after edit', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		const remove = screen.getByRole('button', { name: 'Remove' });
		const cancel = screen.getByRole('button', { name: 'Cancel' });
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
		expect(remove.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		await fireEvent.click(
			within(screen.getByRole('listbox', { name: 'Hour' })).getByRole('option', { name: '16' })
		);

		const save = screen.getByRole('button', { name: 'Save' });
		expect(cancel.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('opens the calendar inside the same date-time panel', async () => {
		const { container } = render(ReminderPicker, { props: { reminder, onClose: () => {} } });
		const panel = container.querySelector('[data-schedule-panel]');
		expect(panel).toBeTruthy();
		expect(panel?.querySelector('[aria-label=\"Hour\"]')).toBeTruthy();

		await fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));

		expect(panel?.querySelector('[role=\"grid\"]')).toBeTruthy();
		expect(screen.queryByRole('listbox', { name: 'Hour' })).toBeNull();
	});

	it('updates remaining time when the hour changes', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 7, 12, 14, 30, 0, 0));
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		await fireEvent.click(
			within(screen.getByRole('listbox', { name: 'Hour' })).getByRole('option', { name: '16' })
		);

		expect(screen.getByText('in 2 hours')).toBeTruthy();
	});

	it('counts down while the picker stays open', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 7, 12, 14, 29, 0, 0));
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		expect(screen.getByText('in 1 hour 1 minute')).toBeTruthy();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(screen.getByText('in 1 hour')).toBeTruthy();
	});
});

describe('ReminderPicker closed-app alerts', () => {
	const localId = 'local-alerts';
	const syncedWorkspace = () => ({
		id: 'synced-alerts',
		name: 'Synced',
		syncKey: createSyncIdentity().syncKey,
		createdAt: 2
	});

	/** A browser that can take closed-app alerts at all. */
	function supportPush(permission: NotificationPermission = 'default') {
		vi.stubGlobal('Notification', { permission, requestPermission: vi.fn() });
		vi.stubGlobal('PushManager', function PushManager() {});
		Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true });
	}

	beforeEach(() => {
		forgetSyncStates();
		syncStore.activateLocalWorkspace(localId);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		Reflect.deleteProperty(navigator, 'serviceWorker');
		syncStore.activateLocalWorkspace(localId);
		uiStore.syncOpen = false;
		editorActions.closeNote.mockClear();
	});

	it('says alerts need Sync and opens Sync settings, closing the note, when Sync is off', async () => {
		supportPush();
		const onClose = vi.fn();
		render(ReminderPicker, { props: { reminder, onClose } });

		expect(screen.getByText(/Closed-app alerts need Sync on this device/)).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Open Sync settings' }));

		expect(onClose).toHaveBeenCalledOnce();
		expect(editorActions.closeNote).toHaveBeenCalledOnce();
		expect(uiStore.syncOpen).toBe(true);
	});

	it('follows Sync being turned on and off while it is open', async () => {
		supportPush();
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		syncStore.activateProfile(syncedWorkspace());
		await tick();
		expect(screen.queryByText(/Closed-app alerts/)).toBeNull();
		expect(screen.queryByRole('button', { name: 'Open Sync settings' })).toBeNull();

		syncStore.activateLocalWorkspace(localId);
		await tick();
		expect(screen.getByText(/Closed-app alerts need Sync on this device/)).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Open Sync settings' })).toBeTruthy();
	});

	it('sends a retired sync key to Sync settings', () => {
		supportPush();
		syncStore.activateProfile(syncedWorkspace());
		syncStore.keyRetired = true;
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		expect(
			screen.getByText(/Closed-app alerts are off until this workspace gets a new sync key/)
		).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Open Sync settings' })).toBeTruthy();
	});

	it('says how to unblock notifications once Sync is on', () => {
		supportPush('denied');
		syncStore.activateProfile(syncedWorkspace());
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		expect(
			screen.getByText('Blocked in the browser. Allow notifications for this site in its settings.')
		).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Open Sync settings' })).toBeNull();
	});

	describe('in the iPhone app', () => {
		/** The app's own notifications: no service worker, no push, no Sync needed. */
		function nativeApp(permission: NotificationPermission) {
			shell.native = true;
			useNotificationBackend({
				permission: () => permission,
				request: async () => permission,
				close: async () => undefined,
				removeHiddenText: async () => undefined
			});
		}

		afterEach(() => {
			shell.native = false;
			useNotificationBackend(null);
		});

		it('says nothing: the system shows a reminder set here with the app closed', () => {
			nativeApp('granted');
			render(ReminderPicker, { props: { reminder, onClose: () => {} } });

			expect(screen.queryByText(/while the app is closed/)).toBeNull();
			expect(screen.queryByText(/Closed-app alerts/)).toBeNull();
			expect(screen.queryByRole('button', { name: 'Open Sync settings' })).toBeNull();
		});

		it('sets the reminder and closes while the permission prompt is still open', async () => {
			shell.native = true;
			const request = vi.fn(() => new Promise<NotificationPermission>(() => {}));
			useNotificationBackend({
				permission: () => 'default',
				request,
				close: async () => undefined,
				removeHiddenText: async () => undefined
			});
			const onApply = vi.fn();
			const onClose = vi.fn();
			render(ReminderPicker, { props: { reminder: null, onClose, onApply } });

			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

			expect(request).toHaveBeenCalledOnce();
			expect(onApply).toHaveBeenCalledOnce();
			expect(onApply.mock.calls[0][0]).toBeGreaterThan(Date.now());
			expect(onClose).toHaveBeenCalledOnce();
		});

		it('says how to unblock notifications the phone blocks', () => {
			nativeApp('denied');
			render(ReminderPicker, { props: { reminder, onClose: () => {} } });

			expect(screen.getByText(/Blocked for this app/)).toBeTruthy();
			expect(screen.queryByRole('button', { name: 'Open Sync settings' })).toBeNull();
		});
	});

	it('has the workspace publish again when notifications are allowed after its sync ran', async () => {
		let answer = (_: NotificationPermission) => {};
		supportPush();
		vi.stubGlobal('Notification', {
			permission: 'default',
			requestPermission: () => new Promise<NotificationPermission>((resolve) => (answer = resolve))
		});
		const profile = syncedWorkspace();
		syncStore.activateProfile(profile);
		wake.register.mockResolvedValueOnce(true);
		const request = vi.spyOn(syncScheduler, 'request').mockResolvedValue(true);
		try {
			render(ReminderPicker, { props: { reminder: null, onClose: () => {}, onApply: () => {} } });
			await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
			await tick();
			expect(request).not.toHaveBeenCalled();

			answer('granted');
			await vi.waitFor(() => expect(request).toHaveBeenCalledExactlyOnceWith(profile.id));
		} finally {
			request.mockRestore();
		}
	});

	it('says when the browser cannot alert a closed app, where Sync would not help', () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		expect(
			screen.getByText("This browser can't show alerts while the app is closed.")
		).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Open Sync settings' })).toBeNull();
	});

	it('says nothing when alerts can reach this device', () => {
		supportPush('granted');
		syncStore.activateProfile(syncedWorkspace());
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		expect(screen.queryByText(/alerts/)).toBeNull();
	});
});

describe('ReminderPicker typed time', () => {
	const now = new Date(2026, 9, 21, 11, 15);
	let saved: string[];

	function useLanguages(...codes: Parameters<typeof uiStore.toggleReminderLanguage>[0][]) {
		// Toggling appends, so re-adding each in turn leaves them in this order.
		for (const code of codes) {
			if (uiStore.reminderLanguages.includes(code)) uiStore.toggleReminderLanguage(code);
			if (!uiStore.reminderLanguages.includes(code)) uiStore.toggleReminderLanguage(code);
		}
		for (const code of [...uiStore.reminderLanguages]) {
			if (!codes.includes(code)) uiStore.toggleReminderLanguage(code);
		}
	}

	function selectedOption(name: string) {
		return screen.getByRole('listbox', { name }).querySelector('[aria-selected="true"]')
			?.textContent;
	}

	async function type(text: string) {
		const field = screen.getByRole('textbox', { name: 'Type a date or time' });
		await fireEvent.input(field, { target: { value: text } });
		return field;
	}

	beforeEach(() => {
		saved = [...uiStore.reminderLanguages];
		vi.useFakeTimers({ now, toFake: ['Date'] });
		useLanguages('en');
	});

	afterEach(() => {
		useLanguages(...(saved as Parameters<typeof useLanguages>));
	});

	it('reads a typed time, moves the wheels to it and saves it with Enter', async () => {
		vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() });
		const onApply = vi.fn();
		render(ReminderPicker, { props: { reminder: null, onClose: () => {}, onApply } });

		const field = await type('tomorrow 9am');

		expect(await screen.findByText(/^Thu, Oct 22, 9:00/)).toBeTruthy();
		expect(selectedOption('Hour')).toBe('09');
		expect(selectedOption('Minute')).toBe('00');
		await fireEvent.keyDown(field, { key: 'Enter' });
		await vi.waitFor(() =>
			expect(onApply).toHaveBeenCalledWith(new Date(2026, 9, 22, 9, 0).getTime(), null)
		);
		vi.unstubAllGlobals();
	});

	it('reads a typed repeat and saves its first time with it', async () => {
		vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() });
		const onApply = vi.fn();
		render(ReminderPicker, { props: { reminder: null, onClose: () => {}, onApply } });

		const field = await type('every monday at 9');

		expect(
			await screen.findByText(/^Mon, Oct 26, 9:00.*, then every week on Monday$/)
		).toBeTruthy();
		expect(screen.getByRole('button', { name: /Every week on Monday/ })).toBeTruthy();
		// The date shown is the Monday, so this is a ready-made repeat and nothing opens.
		expect(screen.getByRole('button', { name: 'Choose date' }).textContent).toContain('Oct 26');
		expect(screen.queryByRole('group', { name: 'Custom repeat' })).toBeNull();
		await fireEvent.keyDown(field, { key: 'Enter' });
		await vi.waitFor(() =>
			expect(onApply).toHaveBeenCalledWith(new Date(2026, 9, 26, 9, 0).getTime(), {
				unit: 'week',
				every: 1,
				weekdays: [1],
				zone: Intl.DateTimeFormat().resolvedOptions().timeZone
			})
		);
		vi.unstubAllGlobals();
	});

	it('keeps the wheels’ time when only a day is typed', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		await type('friday');

		expect(await screen.findByText(/^Fri, Oct 23, 3:30/)).toBeTruthy();
		expect(selectedOption('Hour')).toBe('15');
		expect(selectedOption('Minute')).toBe('30');
	});

	it('says which part of a sentence it read', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		await type('call mum tomorrow at 3pm');

		expect(await screen.findByText('· from “tomorrow at 3pm”')).toBeTruthy();
	});

	it('says when it cannot read the text and puts the wheels back', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		await type('tomorrow 9am');
		await screen.findByText(/^Thu, Oct 22, 9:00/);
		await type('when I get home');

		expect(await screen.findByText('No date or time in that. Try “tomorrow 9am”.')).toBeTruthy();
		expect(selectedOption('Hour')).toBe('15');
		expect(screen.getByRole('button', { name: 'Choose date' }).textContent).toContain('12');
	});

	it('clears the typed time when a date is picked below', async () => {
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		const field = await type('tomorrow 9am');
		await screen.findByText(/^Thu, Oct 22, 9:00/);
		await fireEvent.click(screen.getByRole('button', { name: 'Next day' }));

		expect((field as HTMLInputElement).value).toBe('');
		expect(screen.queryByText(/^Thu, Oct 22, 9:00/)).toBeNull();
		expect(screen.getByRole('button', { name: 'Choose date' }).textContent).toContain('23');
	});

	it('reads the languages picked in Settings', async () => {
		useLanguages('sk', 'en');
		render(ReminderPicker, { props: { reminder, onClose: () => {} } });

		expect(
			screen.getByRole('textbox', { name: 'Type a date or time' }).getAttribute('placeholder')
		).toBe('Type a time, like “zajtra o 9”');
		await type('v piatok večer');

		expect(await screen.findByText(/^Fri, Oct 23, 6:00/)).toBeTruthy();
		expect(selectedOption('Hour')).toBe('18');
	});

	it('takes focus on a desktop but leaves a phone keyboard down', () => {
		const desktop = render(ReminderPicker, {
			props: { reminder, onClose: () => {}, forceMode: 'desktop' }
		});
		expect(desktop.component.initialFocus()).toBe(
			screen.getByRole('textbox', { name: 'Type a date or time' })
		);
		desktop.unmount();

		const phone = render(ReminderPicker, {
			props: { reminder, onClose: () => {}, forceMode: 'mobile' }
		});
		expect(phone.component.initialFocus()?.tagName).toBe('BUTTON');
	});

	it('leaves a tablet keyboard down too', () => {
		const mouseMatchMedia = window.matchMedia;
		window.matchMedia = (query: string) => ({
			...mouseMatchMedia(query),
			matches: query === '(pointer: coarse)'
		});
		try {
			const tablet = render(ReminderPicker, {
				props: { reminder, onClose: () => {}, forceMode: 'desktop' }
			});
			expect(tablet.component.initialFocus()?.tagName).toBe('BUTTON');
		} finally {
			window.matchMedia = mouseMatchMedia;
		}
	});
});

describe('ReminderPicker repeat', () => {
	const now = new Date(2026, 9, 21, 11, 15);
	const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

	beforeEach(() => {
		vi.useFakeTimers({ now, toFake: ['Date'] });
		vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	async function chooseRepeat(name: string) {
		await fireEvent.click(screen.getByRole('button', { name: /Does not repeat|Every|Custom/ }));
		await fireEvent.click(await screen.findByRole('menuitemradio', { name }));
	}

	it('offers repeats named for the picked day and says what will happen', async () => {
		const onApply = vi.fn();
		render(ReminderPicker, { props: { reminder: null, onClose: () => {}, onApply } });

		await fireEvent.click(screen.getByRole('button', { name: /Does not repeat/ }));
		const names = (await screen.findAllByRole('menuitemradio')).map((item) =>
			item.textContent?.trim()
		);
		expect(names).toEqual([
			'Does not repeat',
			'Every day',
			'Every weekday',
			'Every week on Wednesday',
			'Every month on the 21st',
			'Every year on October 21',
			'Custom…'
		]);
		await fireEvent.click(screen.getByRole('menuitemradio', { name: 'Every day' }));

		expect(screen.getByText(/, then every day$/)).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await vi.waitFor(() =>
			expect(onApply).toHaveBeenCalledWith(new Date(2026, 9, 21, 12, 0).getTime(), {
				unit: 'day',
				every: 1,
				zone
			})
		);
	});

	it('is a layer of its own while the menu is open, so Back closes the menu alone', async () => {
		render(ReminderPicker, { props: { reminder: null, onClose: () => {} } });
		await fireEvent.click(screen.getByRole('button', { name: /Does not repeat/ }));
		await screen.findAllByRole('menuitemradio');
		await vi.waitFor(() => expect(backLayers.top?.name).toBe('menu'));

		backLayers.top!.close();
		await vi.waitFor(() => expect(screen.queryByRole('menuitemradio')).toBeNull());
		expect(backLayers.top).toBeUndefined();
	});

	it('keeps a repeat picked below when the typed time is corrected or cleared', async () => {
		render(ReminderPicker, { props: { reminder: null, onClose: () => {} } });
		const field = screen.getByRole('textbox', { name: 'Type a date or time' });
		const type = (value: string) => fireEvent.input(field, { target: { value } });
		await type('tomorrow 9am');
		await screen.findByText(/^Thu, Oct 22, 9:00/);

		await chooseRepeat('Every week on Thursday');
		await type('tomorrow 9pm');
		expect(screen.getByRole('button', { name: /Every week on Thursday/ })).toBeTruthy();

		// So does one put together from the custom controls.
		await chooseRepeat('Custom…');
		await fireEvent.click(screen.getByRole('button', { name: 'Friday' }));
		await fireEvent.input(screen.getByRole('spinbutton'), {
			target: { value: '2', valueAsNumber: 2 }
		});
		await type('tomorrow 8pm');
		expect(
			screen.getByRole('button', { name: /Every 2 weeks on Thursday and Friday/ })
		).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Months' }));
		await type('');
		expect(screen.getByRole('button', { name: /Every 2 months/ })).toBeTruthy();

		// A repeat in the text still says it for itself.
		await type('every day at 9');
		expect(screen.getByRole('button', { name: /Every day/ })).toBeTruthy();
	});

	it('builds a custom repeat: every few weeks on the days picked', async () => {
		const onApply = vi.fn();
		render(ReminderPicker, { props: { reminder: null, onClose: () => {}, onApply } });

		await chooseRepeat('Custom…');
		const custom = screen.getByRole('group', { name: 'Custom repeat' });
		await fireEvent.input(within(custom).getByRole('spinbutton'), {
			target: { value: '2', valueAsNumber: 2 }
		});
		expect(within(custom).getByRole('button', { name: 'Weeks' }).getAttribute('aria-pressed')).toBe(
			'true'
		);
		await fireEvent.click(within(custom).getByRole('button', { name: 'Monday' }));
		// The last day left cannot be taken away.
		await fireEvent.click(within(custom).getByRole('button', { name: 'Wednesday' }));
		await fireEvent.click(within(custom).getByRole('button', { name: 'Monday' }));
		expect(
			within(custom).getByRole('button', { name: 'Monday' }).getAttribute('aria-pressed')
		).toBe('true');

		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		// Picked on a Wednesday: the first Monday of the repeat is the coming one.
		await vi.waitFor(() =>
			expect(onApply).toHaveBeenCalledWith(new Date(2026, 9, 26, 12, 0).getTime(), {
				unit: 'week',
				every: 2,
				weekdays: [1],
				zone
			})
		);
	});

	it('opens a repeating reminder at its next time, and can stop it repeating', async () => {
		const onApply = vi.fn();
		const first = new Date(2026, 9, 1, 9, 0).getTime();
		render(ReminderPicker, {
			props: {
				reminder: first,
				repeat: { unit: 'day', every: 1, zone },
				onClose: () => {},
				onApply
			}
		});

		expect(screen.getByRole('button', { name: 'Choose date' }).textContent).toContain('22');
		expect(screen.getByText('Active')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

		await chooseRepeat('Does not repeat');
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await vi.waitFor(() =>
			expect(onApply).toHaveBeenCalledWith(new Date(2026, 9, 22, 9, 0).getTime(), null)
		);
	});

	it('keeps a repeat on the 31st when only its hour changes in a shorter month', async () => {
		vi.setSystemTime(new Date(2026, 1, 10, 11, 15));
		const onApply = vi.fn();
		render(ReminderPicker, {
			props: {
				reminder: new Date(2026, 0, 31, 9, 0).getTime(),
				repeat: { unit: 'month', every: 1, zone },
				onClose: () => {},
				onApply
			}
		});

		expect(screen.getByRole('button', { name: 'Choose date' }).textContent).toContain('Feb 28');
		expect(screen.getByRole('button', { name: 'Every month on the 31st' })).toBeTruthy();
		expect(screen.getByText('Active')).toBeTruthy();
		await fireEvent.click(
			within(screen.getByRole('listbox', { name: 'Hour' })).getByRole('option', { name: '10' })
		);
		await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

		expect(onApply).toHaveBeenCalledWith(new Date(2026, 1, 28, 10, 0).getTime(), {
			unit: 'month',
			every: 1,
			day: 31,
			zone
		});
	});

	it('repeats on the day picked instead of the one it kept', async () => {
		vi.setSystemTime(new Date(2026, 1, 10, 11, 15));
		render(ReminderPicker, {
			props: {
				reminder: new Date(2026, 0, 31, 9, 0).getTime(),
				repeat: { unit: 'month', every: 1, zone },
				onClose: () => {}
			}
		});

		await fireEvent.click(screen.getByRole('button', { name: 'Previous day' }));

		expect(screen.getByRole('button', { name: 'Every month on the 27th' })).toBeTruthy();
	});

	it('keeps the picked weekdays when Week is pressed again or come back to', async () => {
		render(ReminderPicker, { props: { reminder: null, onClose: () => {} } });
		await chooseRepeat('Custom…');
		const custom = within(screen.getByRole('group', { name: 'Custom repeat' }));
		const pressed = () =>
			within(screen.getByRole('group', { name: 'On these days' }))
				.getAllByRole('button', { pressed: true })
				.map((day) => day.getAttribute('aria-label'));

		await fireEvent.click(custom.getByRole('button', { name: 'Monday' }));
		await fireEvent.click(custom.getByRole('button', { name: 'Week' }));
		expect(pressed()).toEqual(['Monday', 'Wednesday']);

		await fireEvent.click(custom.getByRole('button', { name: 'Month' }));
		await fireEvent.click(custom.getByRole('button', { name: 'Week' }));
		expect(pressed()).toEqual(['Monday', 'Wednesday']);
	});

	it('shows the number of weeks it uses once Every is left', async () => {
		render(ReminderPicker, { props: { reminder: null, onClose: () => {} } });
		await chooseRepeat('Custom…');
		const every = screen.getByRole<HTMLInputElement>('spinbutton');

		for (const typed of ['0', '1.5', '']) {
			await fireEvent.input(every, { target: { value: typed } });
			expect(every.value).toBe(typed);
			await fireEvent.change(every);
			expect(every.value).toBe('1');
		}
	});
});

describe('ReminderPicker on a device that folds or turns', () => {
	it('keeps focus in the dialog when the calendar gives way to the date wheels', async () => {
		const view = render(ReminderPicker, {
			props: { reminder, onClose: () => {}, forceMode: 'desktop' }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));
		within(screen.getByRole('grid')).getByText('12').focus();

		await view.rerender({ forceMode: 'mobile' });
		await tick();

		expect(screen.getByRole('listbox', { name: 'Day' })).toBeTruthy();
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Choose date' }));
	});
});
