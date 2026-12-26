import { render, waitFor } from '@testing-library/svelte';
import { createRawSnippet, tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { reminderStore } from '#lib/stores/reminders.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import Layout from './+layout.svelte';

vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	afterNavigate: vi.fn(),
	beforeNavigate: vi.fn()
}));
vi.mock('$app/state', () => ({
	page: { url: new URL('https://scrapscache.com/'), state: {}, params: {}, route: { id: '/' } },
	navigating: { complete: null }
}));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));

const empty = createRawSnippet(() => ({ render: () => '<div></div>' }));
const HOUR = 3_600_000;

/** The reminders this window still waits for, by note. */
function awaited(): string[] {
	return reminderStore.upcoming().map((item) => item.title);
}

describe('the reminders a window watches', () => {
	beforeEach(() => {
		vi.spyOn(syncScheduler, 'flush').mockResolvedValue(false);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		notesStore.notes = [];
		reminderStore.alerts = [];
	});

	it('follow a note made with one, archived or trashed, without a picker in between', async () => {
		const activated = vi.spyOn(reminderStore, 'activateProfile');
		const { unmount } = render(Layout, { props: { children: empty } });
		await waitFor(() => expect(activated).toHaveBeenCalled());
		await reminderStore.whenReady();
		notesStore.notes = [];

		const tea = notesStore.createNote({ title: 'Tea', reminder: Date.now() + HOUR });
		await waitFor(() => expect(awaited()).toEqual(['Tea']));

		// A note written since replaces the list; the changes after it still count.
		notesStore.createNote({ title: 'Other' });
		const rent = notesStore.createNote({ title: 'Rent', reminder: Date.now() + 2 * HOUR });
		notesStore.trashNotes([tea.id]);
		await waitFor(() => expect(awaited()).toEqual(['Rent']));

		notesStore.archiveNotes([rent.id]);
		await waitFor(() => expect(awaited()).toEqual([]));
		unmount();
	});

	it('are not read again for text typed in a note', async () => {
		const activated = vi.spyOn(reminderStore, 'activateProfile');
		const { unmount } = render(Layout, { props: { children: empty } });
		await waitFor(() => expect(activated).toHaveBeenCalled());
		await reminderStore.whenReady();
		const note = notesStore.createNote({ title: 'Tea', reminder: Date.now() + HOUR });
		await waitFor(() => expect(awaited()).toContain('Tea'));

		const sync = vi.spyOn(reminderStore, 'sync');
		notesStore.updateNote(note.id, { body: 'milk' });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(sync).not.toHaveBeenCalled();
		unmount();
	});

	it('hear of a preview hidden, also after the reminder itself was taken off', async () => {
		const activated = vi.spyOn(reminderStore, 'activateProfile');
		const { unmount } = render(Layout, { props: { children: empty } });
		await waitFor(() => expect(activated).toHaveBeenCalled());
		await reminderStore.whenReady();
		notesStore.notes = [];
		const note = notesStore.createNote({ body: 'PIN 1234', reminder: Date.now() + HOUR });
		await waitFor(() => expect(awaited()).toEqual(['PIN 1234']));

		notesStore.toggleSecret(note.id);
		await waitFor(() => expect(awaited()).toEqual(['Untitled note']));

		notesStore.toggleSecret(note.id);
		notesStore.setReminder(note.id, null);
		await waitFor(() => expect(awaited()).toEqual([]));
		const sync = vi.spyOn(reminderStore, 'sync');
		notesStore.toggleSecret(note.id);
		await waitFor(() => expect(sync).toHaveBeenCalled());
		unmount();
	});

	it('leave an alert on screen while the open workspace is loaded again', async () => {
		const activated = vi.spyOn(reminderStore, 'activateProfile');
		const { unmount } = render(Layout, { props: { children: empty } });
		await waitFor(() => expect(activated).toHaveBeenCalled());
		await reminderStore.whenReady();
		notesStore.createNote({ title: 'Pills', reminder: Date.now() - 5 });
		const shown = () => reminderStore.alerts.map((alert) => alert.title);
		await waitFor(() => expect(shown()).toContain('Pills'));
		await notesStore.waitForPendingProfileWrites();

		await notesStore.reloadForProfile();
		await reminderStore.whenReady();
		await tick();
		expect(notesStore.notes.some((note) => note.title === 'Pills')).toBe(true);
		expect(shown()).toContain('Pills');
		unmount();
	});
});
