import { goto } from '$app/navigation';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { composerStore } from '#lib/stores/composer.svelte.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import { reminderStore, type ReminderHost } from '#lib/stores/reminders.svelte.js';
import { TEST_WORKSPACE } from '../../tests/workspace';
import Layout from './+layout.svelte';

vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	afterNavigate: vi.fn(),
	beforeNavigate: vi.fn()
}));
vi.mock('$app/state', () => ({
	page: { url: new URL('https://scrapscache.com/'), state: {}, params: {}, route: { id: '/' } }
}));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));

const empty = createRawSnippet(() => ({ render: () => '<div></div>' }));

function openTitle(container: HTMLElement): HTMLTextAreaElement | null {
	return container.querySelector('textarea[placeholder="Title"]');
}

describe('opening a note from a reminder', () => {
	let host: ReminderHost | null = null;
	let booted: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		host = null;
		vi.spyOn(reminderStore, 'attach').mockImplementation((given) => {
			host = given;
			return () => {};
		});
		// The layout hands the loaded notes to the reminders once the store has booted.
		booted = vi.spyOn(reminderStore, 'activateProfile').mockResolvedValue();
		vi.spyOn(syncScheduler, 'flush').mockResolvedValue(false);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		notesStore.notes = [];
		notesStore.labels = [];
		uiStore.setView('notes');
	});

	it('saves the note being left when a reminder opens another note in the same workspace', async () => {
		const { container, unmount } = render(Layout, { props: { children: empty } });
		await waitFor(() => expect(host).not.toBeNull());
		await waitFor(() => expect(booted).toHaveBeenCalled());
		const left = notesStore.createNote({ title: 'Left', body: '', labels: [], reminder: null });
		const target = notesStore.createNote({
			title: 'Target',
			body: '',
			labels: [],
			reminder: Date.now() - 1
		});

		host!.openNote(TEST_WORKSPACE, left.id);
		await waitFor(() => expect(openTitle(container)?.value).toBe('Left'));
		await fireEvent.input(openTitle(container)!, { target: { value: 'Left, edited' } });

		const persist = vi.spyOn(notesStore.saving, 'persist');
		host!.openNote(TEST_WORKSPACE, target.id);
		await waitFor(() => expect(openTitle(container)?.value).toBe('Target'));

		// The note being left closes properly: its edit is journalled and written, not just unmounted.
		expect(persist).toHaveBeenCalledWith(left.id);
		expect(notesStore.notes.find((note) => note.id === left.id)?.title).toBe('Left, edited');
		unmount();
	});

	it('ignores the popstate from closing a note so a newly opened composer stays open (F11)', async () => {
		const originalHref = window.location.href;
		vi.mocked(goto).mockImplementation(async (url, opts) => {
			if (opts?.replaceState) history.replaceState(null, '', String(url));
			else history.pushState(null, '', String(url));
		});
		const backSpy = vi.spyOn(history, 'back').mockImplementation(() => {});
		const { container, unmount } = render(Layout, { props: { children: empty } });
		try {
			await waitFor(() => expect(host).not.toBeNull());
			await waitFor(() => expect(booted).toHaveBeenCalled());
			const note = notesStore.createNote({ title: 'First', body: '', labels: [], reminder: null });

			host!.openNote(TEST_WORKSPACE, note.id);
			await waitFor(() => expect(openTitle(container)?.value).toBe('First'));
			await waitFor(() => expect(window.location.hash).toContain(note.id));

			// Close the note (triggers history.back() while noteEntryLeaving awaits popstate).
			const closeBtn = container.querySelector<HTMLButtonElement>(
				'button[aria-label="Close note"]'
			);
			await fireEvent.click(closeBtn!);
			await waitFor(() => expect(backSpy).toHaveBeenCalled());

			// Open the composer BEFORE history.back()'s popstate lands.
			expect(composerStore.open()).toBe(true);
			await waitFor(() => expect(composerStore.writing).toBe(true));

			// Note-close popstate lands: composer must stay open.
			window.dispatchEvent(new PopStateEvent('popstate'));
			await Promise.resolve();
			expect(composerStore.writing).toBe(true);

			// A subsequent real Back popstate closes the composer.
			window.dispatchEvent(new PopStateEvent('popstate'));
			await waitFor(() => expect(composerStore.writing).toBe(false));
		} finally {
			unmount();
			vi.mocked(goto).mockReset();
			history.replaceState(null, '', originalHref);
		}
	});

	it('mounts the composer in the top bar (not main), names the label in a label view, and omits it on Archive', async () => {
		const { container, unmount } = render(Layout, { props: { children: empty } });
		try {
			await waitFor(() => expect(booted).toHaveBeenCalled());
			const header = container.querySelector('header')!;
			const main = container.querySelector('main')!;

			expect(header.querySelector('[data-note-composer]')).toBeTruthy();
			expect(main.querySelector('[data-note-composer]')).toBeNull();
			expect(header.querySelector('[data-note-composer] button')?.textContent?.trim()).toBe(
				'Take a note…'
			);

			notesStore.labels = [{ id: 'work', name: 'Work', createdAt: 1, updatedAt: 1 }];
			uiStore.setView('label', 'work');
			await waitFor(() =>
				expect(header.querySelector('[data-note-composer] button')?.textContent?.trim()).toBe(
					'Take a note in Work…'
				)
			);

			uiStore.setView('archive');
			await waitFor(() => expect(header.querySelector('[data-note-composer]')).toBeNull());
			expect(header.querySelector('[role="search"]')).toBeTruthy();
		} finally {
			unmount();
		}
	});
});
