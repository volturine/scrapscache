import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NO_FILTERS } from '#lib/search.js';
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
		uiStore.setView('notes');
		composerStore.writing = false;
		composerStore.draftId = null;
		closeNote.mockClear();
	});

	it('replaces the magnifier with Clear search when typing on a view without a composer, and restores focus and magnifier on clear', async () => {
		render(Topbar);
		const landmark = screen.getByRole('search');
		const field = within(landmark).getByRole('searchbox', {
			name: 'Search notes'
		}) as HTMLInputElement;
		expect(landmark.querySelector('[data-search-mark]')?.tagName).toBe('SPAN');

		await fireEvent.input(field, { target: { value: 'milk' } });
		const clear = within(landmark).getByRole('button', { name: 'Clear search' });
		expect(clear.hasAttribute('data-search-mark')).toBe(true);
		expect(landmark.querySelectorAll('[data-search-mark]').length).toBe(1);
		expect(
			within(landmark).queryByRole('button', { name: 'Search notes, labels and actions' })
		).toBeNull();

		const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		clear.dispatchEvent(mouseDown);
		expect(mouseDown.defaultPrevented).toBe(true);

		clear.focus();
		await fireEvent.click(clear);

		expect(field.value).toBe('');
		expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
		expect(landmark.querySelector('[data-search-mark]')?.tagName).toBe('SPAN');
		expect(
			within(landmark).getByRole('button', { name: 'Search notes, labels and actions' })
		).toBeTruthy();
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

	it('enters search mode on Search click, hides the note bar and hint, shows at most three icons, and exits via Close search or Escape with focus restored', async () => {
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
		// The close button stands where the Search button was; the field holds Label, Filters, and the magnifier.
		expect(
			within(landmark)
				.getAllByRole('button')
				.map((btn) => btn.getAttribute('aria-label'))
		).toEqual(['Label', 'Filters']);
		expect(landmark.querySelector('[data-search-mark]')?.tagName).toBe('SPAN');
		expect(landmark.querySelectorAll('svg').length).toBe(3);
		expect(within(landmark).queryByRole('button', { name: 'Clear search' })).toBeNull();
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

			// With a query, losing focus keeps search mode so filters stay usable.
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

	it('shows Label and Filters in search mode and on Archive, but omits them on Kanban and Reminders', () => {
		uiStore.setView('archive');
		const archive = render(Topbar);
		expect(
			within(screen.getByRole('search'))
				.getAllByRole('button')
				.map((btn) => btn.getAttribute('aria-label'))
		).toEqual(['Search notes, labels and actions', 'Label', 'Filters']);
		expect(screen.getByRole('search').querySelectorAll('svg').length).toBe(3);
		archive.unmount();

		uiStore.setView('kanban');
		const kanban = render(Topbar);
		expect(
			within(screen.getByRole('search'))
				.getAllByRole('button')
				.map((btn) => btn.getAttribute('aria-label'))
		).toEqual(['Search notes, labels and actions']);
		kanban.unmount();

		uiStore.setView('reminders', null, 'call');
		const reminders = render(Topbar, { props: { composer: notesComposer } });
		expect(within(screen.getByRole('search')).queryByRole('button', { name: 'Label' })).toBeNull();
		expect(
			within(screen.getByRole('search')).queryByRole('button', { name: 'Filters' })
		).toBeNull();
		reminders.unmount();
	});

	it('keeps search mode after blur when a filter is active with no text, and clears filters on Close search and Ctrl+/', async () => {
		const outside = document.createElement('button');
		outside.textContent = 'Outside';
		document.body.append(outside);
		try {
			render(Topbar, { props: { composer: notesComposer } });

			await fireEvent.click(screen.getByRole('button', { name: 'Search notes' }));
			const field = screen.getByRole('searchbox', { name: 'Search notes' });
			uiStore.setSearchFilter('color', 'green');

			// Blurring with no text keeps search mode because a filter is on.
			outside.focus();
			await fireEvent.focusOut(field, { relatedTarget: outside });
			expect(screen.getByRole('search')).toBeTruthy();
			expect(screen.getByRole('button', { name: 'Filters: 1 on' })).toBeTruthy();

			// Close search clears filters, returns note bar, and focuses Search notes.
			await fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
			await waitFor(() => expect(screen.queryByRole('search')).toBeNull());
			expect(uiStore.searchFilters).toEqual(NO_FILTERS);
			expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Search notes' }));

			// Ctrl+/ clears filters too even when no text was typed.
			uiStore.setSearchFilter('color', 'blue');
			await waitFor(() => expect(screen.getByRole('search')).toBeTruthy());
			await fireEvent.keyDown(window, { key: '/', ctrlKey: true });
			await waitFor(() => expect(screen.queryByRole('search')).toBeNull());
			expect(uiStore.searchFilters).toEqual(NO_FILTERS);
		} finally {
			outside.remove();
		}
	});

	it('shows Clear search in the magnifier slot on the plain field when a filter is set with no text, and clears it on click', async () => {
		uiStore.setView('archive', null, '', { ...NO_FILTERS, color: 'green' });
		render(Topbar);

		const landmark = screen.getByRole('search');
		const field = within(landmark).getByRole('searchbox', { name: 'Search notes' });
		expect(
			within(landmark)
				.getAllByRole('button')
				.map((btn) => btn.getAttribute('aria-label'))
		).toEqual(['Label', 'Filters: 1 on', 'Clear search']);
		expect(landmark.querySelectorAll('svg').length).toBe(3);

		const clear = within(landmark).getByRole('button', { name: 'Clear search' });
		expect(clear.hasAttribute('data-search-mark')).toBe(true);
		expect(
			within(landmark).queryByRole('button', { name: 'Search notes, labels and actions' })
		).toBeNull();

		await fireEvent.click(clear);
		expect(uiStore.searchFilters).toEqual(NO_FILTERS);
		expect(within(landmark).queryByRole('button', { name: 'Clear search' })).toBeNull();
		expect(landmark.querySelector('[data-search-mark]')?.tagName).toBe('SPAN');
		expect(
			within(landmark).getByRole('button', { name: 'Search notes, labels and actions' })
		).toBeTruthy();
		expect(document.activeElement).toBe(field);
	});

	it('keeps empty search open across mousedown/blur anywhere in the Filters panel, and exits on two Escapes', async () => {
		render(Topbar, { props: { composer: notesComposer } });
		await fireEvent.click(screen.getByRole('button', { name: 'Search notes' }));
		const field = screen.getByRole('searchbox', { name: 'Search notes' });
		const labelBtn = screen.getByRole('button', { name: 'Label' });
		const filtersBtn = screen.getByRole('button', { name: 'Filters' });

		// Pressing Label or Filters prevents mousedown default so Safari does not blur the input first.
		for (const trigger of [labelBtn, filtersBtn]) {
			const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
			trigger.dispatchEvent(mouseDown);
			expect(mouseDown.defaultPrevented).toBe(true);
		}

		// Opening Filters and pressing anywhere inside the panel prevents mousedown default and keeps empty search open across focusout.
		await fireEvent.click(filtersBtn);
		const filtersPanel = await screen.findByRole('menu', { name: 'Filters' });
		await fireEvent.focusOut(field, { relatedTarget: filtersPanel });
		expect(screen.getByRole('search')).toBeTruthy();

		const greenSwatch = within(filtersPanel).getByRole('menuitemcheckbox', { name: 'Green' });
		const checklistSeg = within(filtersPanel).getByRole('menuitemcheckbox', { name: 'Checklist' });
		const reminderRow = within(filtersPanel).getByRole('menuitemcheckbox', {
			name: 'Has a reminder'
		});
		const archiveToggle = within(filtersPanel).getByRole('menuitemcheckbox', {
			name: 'Include archived'
		});
		for (const target of [filtersPanel, greenSwatch, checklistSeg, reminderRow, archiveToggle]) {
			const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
			target.dispatchEvent(down);
			expect(down.defaultPrevented).toBe(true);
		}

		// Selecting Green shows Clear (also preventing mousedown), and clicking Green again returns to empty search still open.
		await fireEvent.pointerDown(greenSwatch, { pointerType: 'mouse' });
		await fireEvent.click(greenSwatch);
		const clearItem = within(filtersPanel).getByRole('menuitem', { name: 'Clear filters' });
		const clearDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		clearItem.dispatchEvent(clearDown);
		expect(clearDown.defaultPrevented).toBe(true);
		await fireEvent.pointerDown(greenSwatch, { pointerType: 'mouse' });
		await fireEvent.click(greenSwatch);
		expect(screen.getByRole('search')).toBeTruthy();
		expect(screen.getByRole('menu', { name: 'Filters' })).toBe(filtersPanel);

		// First Escape closes the panel; second Escape closes search.
		await fireEvent.keyDown(filtersPanel, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());
		expect(screen.getByRole('search')).toBeTruthy();

		filtersBtn.focus();
		await fireEvent.keyDown(filtersBtn, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('search')).toBeNull());
	});
});
