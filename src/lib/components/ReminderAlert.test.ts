import { goto } from '$app/navigation';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tickAppClock } from '#lib/appClock.svelte.js';
import type { ReminderAlert as Alert } from '#lib/reminderNotify.js';
import { reminderStore, type ReminderHost } from '#lib/stores/reminders.svelte.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import ReminderAlert from './ReminderAlert.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

const NOON = new Date(2026, 9, 22, 12, 0).getTime();

function alerts(count: number): Alert[] {
	return Array.from({ length: count }, (_, index) => ({
		workspaceId: syncStore.activeId,
		wakeId: `wake-${index}`,
		noteId: `note-${index}`,
		reminder: NOON - (count - index) * 60_000,
		title: `Note ${index}`
	}));
}

const dismissButtons = () => screen.queryAllByRole('button', { name: 'Dismiss reminder' });

beforeEach(() => tickAppClock(NOON));

afterEach(() => {
	reminderStore.alerts = [];
	tickAppClock();
	uiStore.setView('notes');
	document.body.replaceChildren();
});

describe('ReminderAlert', () => {
	it('names the day by the running clock, so an alert left standing is not from today', async () => {
		reminderStore.alerts = alerts(1);
		render(ReminderAlert);
		expect(screen.getByText(/^Today, /)).toBeTruthy();

		tickAppClock(NOON + 86_400_000);
		await tick();

		expect(screen.queryByText(/^Today, /)).toBeNull();
		expect(screen.getByText(/^Oct 22, /)).toBeTruthy();
	});

	it('does not take focus from the note being written when its cross is pressed', async () => {
		reminderStore.alerts = alerts(1);
		render(ReminderAlert);

		// False: the press was prevented, so the browser leaves focus where it is.
		expect(await fireEvent.mouseDown(dismissButtons()[0])).toBe(false);
	});

	it('moves keyboard focus to the next alert, then back to what had it', async () => {
		const field = document.body.appendChild(document.createElement('textarea'));
		reminderStore.alerts = alerts(2);
		render(ReminderAlert);
		field.focus();

		const last = dismissButtons()[1];
		last.focus();
		await fireEvent.click(last);
		await waitFor(() => expect(document.activeElement).toBe(dismissButtons()[0]));

		await fireEvent.click(dismissButtons()[0]);
		await waitFor(() => expect(document.activeElement).toBe(field));
	});

	it('gives the three latest a card each and the rest one between them', async () => {
		reminderStore.alerts = alerts(17);
		render(ReminderAlert);
		const region = screen.getByRole('region', { name: 'Due reminders' });

		expect(dismissButtons()).toHaveLength(3);
		expect(within(region).getByText('Note 16')).toBeTruthy();
		expect(within(region).getByText('14 more due')).toBeTruthy();

		await fireEvent.click(screen.getByRole('button', { name: 'Dismiss the other reminders' }));
		expect(reminderStore.alerts.map((alert) => alert.title)).toEqual([
			'Note 14',
			'Note 15',
			'Note 16'
		]);
	});

	it('opens Reminders for the rest, which it lists', async () => {
		reminderStore.alerts = alerts(5);
		render(ReminderAlert);

		await fireEvent.click(screen.getByRole('button', { name: /2 more due/ }));

		await waitFor(() => expect(goto).toHaveBeenCalledWith('/reminders'));
		expect(uiStore.view).toBe('reminders');
		expect(reminderStore.alerts).toHaveLength(3);
	});

	describe('when the rest are not all of the open workspace', () => {
		const openWorkspace = vi.fn<(pid: string) => Promise<boolean>>();

		/** Three with a card, and `others` before them in a workspace that is not open. */
		function withOthers(others: number, here = 0): void {
			const all = alerts(3 + others + here);
			reminderStore.alerts = all.map((alert, index) =>
				index < others ? { ...alert, workspaceId: 'work' } : alert
			);
			reminderStore.host = { openWorkspace } as unknown as ReminderHost;
			render(ReminderAlert);
		}
		const titles = () => reminderStore.alerts.map((alert) => alert.title);

		beforeEach(() => {
			vi.mocked(goto).mockClear();
			openWorkspace.mockReset().mockResolvedValue(true);
			vi.spyOn(syncStore, 'profiles', 'get').mockReturnValue([
				{ id: 'work', name: 'Work', syncKey: '', createdAt: 0 }
			]);
		});
		afterEach(() => {
			reminderStore.host = null;
			vi.restoreAllMocks();
		});

		it('answers only what the open workspace lists', async () => {
			withOthers(1, 1);
			await fireEvent.click(screen.getByRole('button', { name: /2 more due/ }));
			await waitFor(() => expect(goto).toHaveBeenCalledWith('/reminders'));
			expect(openWorkspace).not.toHaveBeenCalled();
			expect(titles()).toEqual(['Note 0', 'Note 2', 'Note 3', 'Note 4']);
		});

		it('opens their workspace when only it can list them, and says which', async () => {
			withOthers(1);
			await fireEvent.click(
				screen.getByRole('button', { name: /1 more due\s+Open Reminders · Work/ })
			);
			await waitFor(() => expect(goto).toHaveBeenCalledWith('/reminders'));
			expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('work');
			expect(titles()).toEqual(['Note 1', 'Note 2', 'Note 3']);
		});

		it('answers nothing when that workspace could not be opened', async () => {
			openWorkspace.mockResolvedValue(false);
			withOthers(1);
			await fireEvent.click(screen.getByRole('button', { name: /1 more due/ }));
			await waitFor(() => expect(openWorkspace).toHaveBeenCalled());
			await tick();
			expect(titles()).toHaveLength(4);
			expect(goto).not.toHaveBeenCalled();
		});
	});

	it('keeps a reminder whose note has yet to sync, and lists every day', async () => {
		uiStore.reminderFilter = { from: '2026-10-25', to: null };
		reminderStore.alerts = alerts(5).map((alert, index) =>
			index === 0 ? { ...alert, noteId: '' } : alert
		);
		render(ReminderAlert);
		await fireEvent.click(screen.getByRole('button', { name: /2 more due/ }));
		await waitFor(() => expect(reminderStore.alerts).toHaveLength(4));
		expect(reminderStore.alerts[0].noteId).toBe('');
		expect(uiStore.reminderFilter).toBeNull();
	});
});
