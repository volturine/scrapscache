import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backLayers } from '#lib/backLayers.svelte.js';
import { isApplePlatform } from '#lib/platform.js';
import { NO_FILTERS } from '#lib/search.js';
import { composerStore } from '#lib/stores/composer.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
const closeNote = vi.fn(async () => {
	await composerStore.finish();
});
const startNewNote = vi.fn();
vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({ startNewNote, openNote: vi.fn(), closeNote })
}));

import Topbar from './Topbar.svelte';

const notesComposer = { labels: [], reminderDay: null, placeholder: 'Take a note…' };

describe('Topbar search', () => {
	afterEach(() => {
		uiStore.setView('notes');
		uiStore.paletteOpen = false;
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

		const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
		clear.dispatchEvent(mouseDown);
		expect(mouseDown.defaultPrevented).toBe(true);

		clear.focus();
		await fireEvent.click(clear);

		expect(field.value).toBe('');
		expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
		expect(landmark.querySelector('[data-search-mark]')?.tagName).toBe('SPAN');
		expect(document.activeElement).toBe(field);
	});

	it('names the plain search field, puts it in a search landmark, and renders no palette button when no composer is present', () => {
		render(Topbar);

		const landmark = screen.getByRole('search');
		const field = within(landmark).getByRole('searchbox', { name: 'Search notes' });
		expect(field.getAttribute('placeholder')).toBe('Search');
		expect(
			within(landmark).queryByRole('button', { name: 'Search notes, labels and actions' })
		).toBeNull();
	});

	it('opens the command palette with Cmd/Ctrl+K when the plain search field is shown', async () => {
		render(Topbar);
		expect(screen.getByRole('search')).toBeTruthy();
		expect(uiStore.paletteOpen).toBe(false);

		const mod = isApplePlatform() ? { metaKey: true } : { ctrlKey: true };
		await fireEvent.keyDown(window, { key: 'k', ...mod });

		expect(uiStore.paletteOpen).toBe(true);
		await screen.findByRole('combobox', { name: 'Search notes, labels and actions' });
	});

	it('takes the shortcut from a keyboard without Latin letters, and leaves it to an open dialog', async () => {
		render(Topbar);
		const mod = isApplePlatform() ? { metaKey: true } : { ctrlKey: true };
		const press = () => fireEvent.keyDown(window, { key: 'л', code: 'KeyK', ...mod });

		const close = vi.fn();
		const removeDialog = backLayers.open({ name: 'dialog', close });
		// Prevented all the same: the browser would open its own search with it.
		expect(await press()).toBe(false);
		expect(uiStore.paletteOpen).toBe(false);
		removeDialog();

		const removeMenu = backLayers.open({ name: 'menu', close });
		await press();
		expect(close).toHaveBeenCalledOnce();
		expect(uiStore.paletteOpen).toBe(true);
		removeMenu();
	});

	it('leaves Ctrl+/ to an open dialog, a drawing too, but not to an open note', async () => {
		render(Topbar);
		startNewNote.mockClear();
		const press = () => fireEvent.keyDown(window, { key: '/', ctrlKey: true });
		const removeNote = backLayers.open({ name: 'note', close() {} });
		for (const name of ['dialog', 'palette'] as const) {
			const remove = backLayers.open({ name, close() {} });
			await press();
			expect(startNewNote).not.toHaveBeenCalled();
			remove();
		}
		await press();
		expect(startNewNote).toHaveBeenCalledOnce();
		removeNote();
	});

	it('leaves both shortcuts to a dialog with a menu open in it', async () => {
		render(Topbar);
		startNewNote.mockClear();
		const closeMenu = vi.fn();
		const removeDialog = backLayers.open({ name: 'dialog', close() {} });
		const removeMenu = backLayers.open({ name: 'menu', close: closeMenu });
		const mod = isApplePlatform() ? { metaKey: true } : { ctrlKey: true };
		await fireEvent.keyDown(window, { key: 'k', ...mod });
		await fireEvent.keyDown(window, { key: '/', ctrlKey: true });
		removeMenu();
		removeDialog();
		expect(closeMenu).not.toHaveBeenCalled();
		expect(uiStore.paletteOpen).toBe(false);
		expect(startNewNote).not.toHaveBeenCalled();
	});

	it('keeps an empty search open when the window is left', async () => {
		render(Topbar, { props: { composer: notesComposer } });
		await fireEvent.click(screen.getByRole('button', { name: 'Search notes' }), { detail: 1 });
		const field = screen.getByRole('searchbox', { name: 'Search notes' });
		await waitFor(() => expect(document.activeElement).toBe(field));
		// A window that loses focus says so to the field, which stays the page's active element.
		await fireEvent.focusOut(field, { relatedTarget: null });
		expect(screen.getByRole('search')).toBeTruthy();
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

	it('enters search mode on Search click, hides the note bar, shows at most three icons, and exits via Close search or Escape with focus restored', async () => {
		render(Topbar, { props: { composer: notesComposer } });

		await fireEvent.click(screen.getByRole('button', { name: 'Search notes' }));

		const landmark = screen.getByRole('search');
		const field = within(landmark).getByRole('searchbox', { name: 'Search notes' });
		await waitFor(() => expect(document.activeElement).toBe(field));
		expect(document.querySelector('[data-note-composer]')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Search notes' })).toBeNull();

		await fireEvent.input(field, { target: { value: 'groceries' } });
		// The close button stands where the Search button was; the field holds Label, Filters, and Clear search.
		expect(
			within(landmark)
				.getAllByRole('button')
				.map((btn) => btn.getAttribute('aria-label'))
		).toEqual(['Label', 'Filters', 'Clear search']);
		expect(landmark.querySelectorAll('svg').length).toBe(3);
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

	it.each(['notes', 'label', 'archive', 'trash', 'kanban', 'reminders'] as const)(
		'has the same field on %s: Label, Filters and the magnifier',
		async (view) => {
			uiStore.setView(view);
			const docked = view === 'notes' || view === 'label' || view === 'reminders';
			render(Topbar, { props: { composer: docked ? notesComposer : null } });
			if (docked) await fireEvent.click(screen.getByRole('button', { name: 'Search notes' }));

			const landmark = screen.getByRole('search');
			expect(
				within(landmark)
					.getAllByRole('button')
					.map((btn) => btn.getAttribute('aria-label'))
			).toEqual(['Label', 'Filters']);
			expect(landmark.querySelector('[data-search-mark]')?.tagName).toBe('SPAN');
		}
	);

	it('keeps search mode after blur when a filter is active with no text, clears filters on Close search, and starts a note on Ctrl+/', async () => {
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

			// Ctrl+/ asks for a new note with the search still on: the note takes after the notes on show.
			uiStore.setSearchFilter('color', 'blue');
			await waitFor(() => expect(screen.getByRole('search')).toBeTruthy());
			await fireEvent.keyDown(window, { key: '/', ctrlKey: true });
			expect(startNewNote).toHaveBeenCalledTimes(1);
			expect(uiStore.searchFilters.color).toBe('blue');
		} finally {
			outside.remove();
		}
	});

	it('shows Clear search in the magnifier slot on the plain field when a filter is set with no text, and clears it on click', async () => {
		uiStore.setView('archive');
		uiStore.searchFilters = { ...NO_FILTERS, color: 'green' };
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

		await fireEvent.click(clear);
		expect(uiStore.searchFilters).toEqual(NO_FILTERS);
		expect(within(landmark).queryByRole('button', { name: 'Clear search' })).toBeNull();
		expect(landmark.querySelector('[data-search-mark]')?.tagName).toBe('SPAN');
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
		for (const target of [filtersPanel, greenSwatch, checklistSeg, reminderRow]) {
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
