import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { composerStore } from '#lib/stores/composer.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
const closeNote = vi.fn(async () => {
	await composerStore.finish();
});
vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({ startNewNote: vi.fn(), openNote: vi.fn(), closeNote })
}));

import Topbar from './Topbar.svelte';

const notesComposer = { labels: [], reminderDay: null, placeholder: 'Take a note…' };

describe('Topbar search', () => {
	afterEach(() => {
		uiStore.clearSearch();
		composerStore.writing = false;
		composerStore.draftId = null;
		closeNote.mockClear();
	});

	it('returns focus to the field when the search is cleared on a view without a composer', async () => {
		render(Topbar);
		const field = screen.getByRole('searchbox', { name: 'Search notes' }) as HTMLInputElement;
		await fireEvent.input(field, { target: { value: 'milk' } });
		const clear = screen.getByRole('button', { name: 'Clear search' });
		clear.focus();

		await fireEvent.click(clear);

		expect(field.value).toBe('');
		expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
		expect(document.activeElement).toBe(field);
	});

	it('names the plain search field, puts it in a search landmark, and shows the palette hint when no composer is present', () => {
		render(Topbar);

		const landmark = screen.getByRole('search');
		const field = within(landmark).getByRole('searchbox', { name: 'Search notes' });
		expect(field.getAttribute('placeholder')).toBe('Search');
		expect(
			within(landmark).getByRole('button', { name: 'Search notes, labels and actions' })
		).toBeTruthy();
	});

	it('renders the note bar and Search button in the top row when a composer is provided', () => {
		render(Topbar, { props: { composer: notesComposer } });
		const header = document.querySelector('header')!;

		expect(header.querySelector('[data-note-composer]')).toBeTruthy();
		expect(screen.queryByRole('search')).toBeNull();
		expect(screen.getByRole('button', { name: 'Search notes' })).toBeTruthy();

		// Tab order in the row: toggle → prompt → checklist → drawing → photo → Search → sync → settings.
		const labels = [...header.querySelectorAll('button')].map(
			(btn) => btn.getAttribute('aria-label') ?? btn.textContent?.trim()
		);
		expect(labels).toEqual([
			'Toggle sidebar',
			'Take a note…',
			'New checklist',
			'New drawing',
			'New photo note',
			'Search notes',
			'Sync settings',
			'Settings'
		]);
	});

	it('enters search mode on Search click, hides the note bar and hint, and exits via Close search or Escape with focus restored', async () => {
		render(Topbar, { props: { composer: notesComposer } });

		await fireEvent.click(screen.getByRole('button', { name: 'Search notes' }));

		const landmark = screen.getByRole('search');
		const field = within(landmark).getByRole('searchbox', { name: 'Search notes' });
		await waitFor(() => expect(document.activeElement).toBe(field));
		expect(document.querySelector('[data-note-composer]')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Search notes' })).toBeNull();
		expect(
			within(landmark).queryByRole('button', { name: 'Search notes, labels and actions' })
		).toBeNull();

		await fireEvent.input(field, { target: { value: 'groceries' } });
		// The close button stands where the Search button was, not inside the field.
		expect(within(landmark).queryByRole('button')).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: 'Close search' }));

		await waitFor(() => expect(screen.queryByRole('search')).toBeNull());
		expect(uiStore.searchInput).toBe('');
		expect(document.querySelector('[data-note-composer]')).toBeTruthy();
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Search notes' }));

		// Re-open and exit with Escape.
		await fireEvent.click(screen.getByRole('button', { name: 'Search notes' }));
		const fieldAgain = screen.getByRole('searchbox', { name: 'Search notes' });
		await waitFor(() => expect(document.activeElement).toBe(fieldAgain));
		await fireEvent.input(fieldAgain, { target: { value: 'milk' } });
		await fireEvent.keyDown(fieldAgain, { key: 'Escape' });

		await waitFor(() => expect(screen.queryByRole('search')).toBeNull());
		expect(uiStore.searchInput).toBe('');
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Search notes' }));
	});

	it('leaves search mode on blur when empty without moving focus, and keeps it when a query is present', async () => {
		const outside = document.createElement('button');
		outside.textContent = 'Outside';
		document.body.append(outside);
		try {
			render(Topbar, { props: { composer: notesComposer } });

			await fireEvent.click(screen.getByRole('button', { name: 'Search notes' }));
			const emptyField = screen.getByRole('searchbox', { name: 'Search notes' });
			await waitFor(() => expect(document.activeElement).toBe(emptyField));

			outside.focus();
			await fireEvent.focusOut(emptyField, { relatedTarget: outside });
			await waitFor(() => expect(screen.queryByRole('search')).toBeNull());
			expect(document.activeElement).toBe(outside);

			// With a query, losing focus keeps search mode so filter chips stay usable.
			await fireEvent.click(screen.getByRole('button', { name: 'Search notes' }));
			const activeField = screen.getByRole('searchbox', { name: 'Search notes' });
			await fireEvent.input(activeField, { target: { value: 'retro' } });
			outside.focus();
			await fireEvent.focusOut(activeField, { relatedTarget: outside });

			expect(screen.getByRole('search')).toBeTruthy();
			expect(
				(screen.getByRole('searchbox', { name: 'Search notes' }) as HTMLInputElement).value
			).toBe('retro');
		} finally {
			outside.remove();
		}
	});

	it('shows the search field immediately when a query is already set by navigation', () => {
		uiStore.setSearchInput('restored');
		render(Topbar, { props: { composer: notesComposer } });

		const field = screen.getByRole('searchbox', { name: 'Search notes' }) as HTMLInputElement;
		expect(field.value).toBe('restored');
		expect(screen.getByRole('button', { name: 'Close search' })).toBeTruthy();
		expect(document.querySelector('[data-note-composer]')).toBeNull();
	});

	it('does not call closeNote when pressing inside the composer, but calls it on presses elsewhere in the header and when starting search while writing', async () => {
		render(Topbar, { props: { composer: notesComposer } });
		const header = document.querySelector('header')!;
		const prompt = screen.getByRole('button', { name: 'Take a note…' });

		await fireEvent.pointerDown(prompt);
		expect(closeNote).not.toHaveBeenCalled();

		// Open the composer and press inside the open sheet: still must not call closeNote.
		await fireEvent.click(prompt);
		const title = screen.getByPlaceholderText('Title');
		await fireEvent.pointerDown(title);
		expect(closeNote).not.toHaveBeenCalled();

		// Pressing elsewhere on the header calls closeNote.
		await fireEvent.pointerDown(header);
		expect(closeNote).toHaveBeenCalledTimes(1);

		// Re-open the composer and start search via keyboard click (no pointerdown): closes composer first.
		await waitFor(() => expect(screen.getByRole('button', { name: 'Take a note…' })).toBeTruthy());
		await fireEvent.click(screen.getByRole('button', { name: 'Take a note…' }));
		await waitFor(() => expect(composerStore.writing).toBe(true));
		closeNote.mockClear();

		await fireEvent.click(screen.getByRole('button', { name: 'Search notes' }));
		await waitFor(() => expect(screen.getByRole('search')).toBeTruthy());
		expect(closeNote).toHaveBeenCalledTimes(1);
		expect(composerStore.writing).toBe(false);
	});
});
