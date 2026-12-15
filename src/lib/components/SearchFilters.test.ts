import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { NO_FILTERS } from '#lib/search.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import SearchFilters from './SearchFilters.svelte';
import NotesHomeView from './views/NotesHomeView.svelte';
import KanbanCardBody from './KanbanCardBody.svelte';

const navigation = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/navigation', () => navigation);

const startNewNote = vi.fn();
vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({ startNewNote, openNote: vi.fn(), closeNote: vi.fn() })
}));

function note(id: string, partial: Partial<Note> = {}): Note {
	return {
		id,
		title: id,
		body: 'tram 28',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: Date.now(),
		reminder: null,
		labels: [],
		...partial
	};
}

afterEach(() => {
	notesStore.notes = [];
	notesStore.labels = [];
	uiStore.setView('notes');
	startNewNote.mockClear();
	navigation.goto.mockClear();
});

/** Open a root filter button's menu and pick a radio item directly. */
async function pickRootRadio(trigger: string | RegExp, item: string) {
	await fireEvent.click(screen.getByRole('button', { name: trigger }));
	const option = await screen.findByRole('menuitemradio', { name: item });
	await fireEvent.pointerDown(option, { pointerType: 'mouse' });
	await fireEvent.click(option);
	await waitFor(() => expect(screen.queryByRole('menuitemradio', { name: item })).toBeNull());
}

/** Open Filters, open a submenu row, and pick a radio item; expects the whole menu tree to close. */
async function pickFilterSubmenuRadio(submenu: string, item: string) {
	await fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
	const filtersMenu = await screen.findByRole('menu', { name: 'Filters' });
	const triggerItem = within(filtersMenu).getByRole('menuitem', {
		name: new RegExp(`^${submenu}\\b`)
	});
	await fireEvent.pointerDown(triggerItem, { pointerType: 'mouse' });
	await fireEvent.click(triggerItem);
	const subMenu = await screen.findByRole('menu', { name: submenu });
	const option = within(subMenu).getByRole('menuitemradio', { name: item });
	await fireEvent.pointerDown(option, { pointerType: 'mouse' });
	await fireEvent.click(option);
	await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());
	expect(screen.queryByRole('menu', { name: submenu })).toBeNull();
}

function cardTitles(): string[] {
	return screen.getAllByRole('article').map((card) => card.querySelector('h3')?.textContent ?? '');
}

// The views show their empty copy only once the notes have been read.
beforeEach(() => {
	notesStore.loaded = true;
});
afterEach(() => {
	notesStore.loaded = false;
});

describe('the filter buttons in the search field', () => {
	it('renders Label and Filters in order, narrows through submenus, shows active values, and clears everything together', async () => {
		notesStore.labels = [{ id: 'travel', name: 'Travel', createdAt: 1, updatedAt: 1 }];
		notesStore.notes = [
			note('Lisbon', { labels: ['travel'], color: 'blue', body: '[ ] tram 28' }),
			note('Porto', { color: 'blue' }),
			note('Madrid', { labels: ['travel'] })
		];
		render(SearchFilters, { props: { here: 'notes' } });
		render(NotesHomeView);

		const triggers = within(document.querySelector('[data-search-filters]') as HTMLElement)
			.getAllByRole('button')
			.map((btn) => btn.getAttribute('aria-label'));
		expect(triggers).toEqual(['Label', 'Filters']);

		// Filters work without typing any text.
		await pickRootRadio('Label', 'Travel');
		const labelBtn = screen.getByRole('button', { name: 'Label: Travel' });
		expect(labelBtn.getAttribute('title')).toBe('Label: Travel');
		expect(labelBtn.hasAttribute('data-set')).toBe(true);
		expect(cardTitles().sort()).toEqual(['Lisbon', 'Madrid']);

		await pickFilterSubmenuRadio('Colour', 'Blue');
		const filtersBtn1 = screen.getByRole('button', { name: 'Filters: 1 on' });
		expect(filtersBtn1.getAttribute('title')).toBe('Filters: 1 on');
		expect(filtersBtn1.hasAttribute('data-set')).toBe(true);
		expect(cardTitles()).toEqual(['Lisbon']);

		await pickFilterSubmenuRadio('Type', 'Checklist');
		const filtersBtn2 = screen.getByRole('button', { name: 'Filters: 2 on' });
		expect(filtersBtn2.hasAttribute('data-set')).toBe(true);
		expect(cardTitles()).toEqual(['Lisbon']);

		// Reopening Filters shows the current muted values on Colour and Type, and none on Search in.
		await fireEvent.click(filtersBtn2);
		const filtersMenu = await screen.findByRole('menu', { name: 'Filters' });
		expect(within(filtersMenu).getByRole('menuitem', { name: 'Colour Blue' })).toBeTruthy();
		expect(within(filtersMenu).getByRole('menuitem', { name: 'Type Checklist' })).toBeTruthy();
		expect(within(filtersMenu).getByRole('menuitem', { name: 'Edited' })).toBeTruthy();
		expect(within(filtersMenu).getByRole('menuitem', { name: 'Search in' })).toBeTruthy();

		// Clear filters resets Label, Colour, Type, Edited, and Reminder and closes the menu.
		const clearItem = within(filtersMenu).getByRole('menuitem', { name: 'Clear filters' });
		await fireEvent.pointerDown(clearItem, { pointerType: 'mouse' });
		await fireEvent.click(clearItem);
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());
		expect(cardTitles().sort()).toEqual(['Lisbon', 'Madrid', 'Porto']);
		expect(uiStore.searchFilters).toEqual(NO_FILTERS);
		expect(screen.getByRole('button', { name: 'Label' }).hasAttribute('data-set')).toBe(false);
		expect(screen.getByRole('button', { name: 'Filters' }).hasAttribute('data-set')).toBe(false);
	});

	it('clears a Label-only filter from Filters -> Clear filters', async () => {
		notesStore.labels = [{ id: 'travel', name: 'Travel', createdAt: 1, updatedAt: 1 }];
		notesStore.notes = [note('Lisbon', { labels: ['travel'] }), note('Porto')];
		render(SearchFilters, { props: { here: 'notes' } });
		render(NotesHomeView);

		await pickRootRadio('Label', 'Travel');
		expect(cardTitles()).toEqual(['Lisbon']);
		// Label is outside Filters, so Filters stays uncounted, yet Clear filters is offered.
		const filtersBtn = screen.getByRole('button', { name: 'Filters' });
		expect(filtersBtn.hasAttribute('data-set')).toBe(false);

		await fireEvent.click(filtersBtn);
		const clearItem = await screen.findByRole('menuitem', { name: 'Clear filters' });
		await fireEvent.pointerDown(clearItem, { pointerType: 'mouse' });
		await fireEvent.click(clearItem);
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());
		expect(uiStore.searchFilters).toEqual(NO_FILTERS);
		expect(cardTitles().sort()).toEqual(['Lisbon', 'Porto']);
	});

	it('says so when filters leave nothing with text or without text, and offers to clear them', async () => {
		notesStore.notes = [note('Lisbon', { color: 'red' })];
		render(SearchFilters, { props: { here: 'notes' } });
		render(NotesHomeView);

		// Filter with no typed text: "No notes match these filters" and no Create button.
		await pickFilterSubmenuRadio('Colour', 'Blue');
		expect(screen.getByText('No notes match these filters')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /^Create a note titled/ })).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
		expect(cardTitles()).toEqual(['Lisbon']);

		// Filter combined with typed text: includes the query and offers Clear filters and Create.
		uiStore.setView('notes', null, 'tram');
		await pickFilterSubmenuRadio('Colour', 'Blue');
		expect(screen.getByText('No notes match “tram” with these filters')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Create a note titled “tram”' })).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
		expect(cardTitles()).toEqual(['Lisbon']);
	});

	it('lists archived matches under active ones for "Notes and Archive", with or without text', async () => {
		notesStore.notes = [note('Lisbon'), note('Old trip', { archived: true })];
		render(SearchFilters, { props: { here: 'notes' } });
		render(NotesHomeView);
		expect(cardTitles()).toEqual(['Lisbon']);

		await pickFilterSubmenuRadio('Search in', 'Notes and Archive');
		const filtersBtn = screen.getByRole('button', { name: 'Filters: 1 on' });
		expect(filtersBtn.hasAttribute('data-set')).toBe(true);
		expect(screen.getByRole('heading', { name: 'In Archive' })).toBeTruthy();
		expect(cardTitles()).toEqual(['Lisbon', 'Old trip']);

		// Search in shows its muted value only for "Notes and Archive".
		await fireEvent.click(filtersBtn);
		const filtersMenu = await screen.findByRole('menu', { name: 'Filters' });
		expect(
			within(filtersMenu).getByRole('menuitem', { name: 'Search in Notes and Archive' })
		).toBeTruthy();
	});

	it('carries the query and filters to another place via Search in', async () => {
		notesStore.notes = [note('Lisbon', { color: 'blue' })];
		uiStore.setView('notes', null, 'tram');
		render(SearchFilters, { props: { here: 'notes' } });
		render(NotesHomeView);
		await pickFilterSubmenuRadio('Colour', 'Blue');

		await pickFilterSubmenuRadio('Search in', 'Trash');
		expect(navigation.goto).toHaveBeenCalledWith('/trash');
		expect(uiStore.view).toBe('trash');
		expect(uiStore.search).toBe('tram');
		expect(uiStore.searchFilters.color).toBe('blue');
	});

	it('keeps filters when text is cleared, and drops everything on clearSearch', async () => {
		notesStore.notes = [
			note('Lisbon', { color: 'blue', body: 'tram 28' }),
			note('Porto', { color: 'blue', body: 'river' }),
			note('Red', { color: 'red', body: 'tram 28' })
		];
		uiStore.setView('notes', null, 'tram');
		render(SearchFilters, { props: { here: 'notes' } });
		render(NotesHomeView);
		await pickFilterSubmenuRadio('Colour', 'Blue');
		expect(cardTitles()).toEqual(['Lisbon']);

		// Clearing typed text keeps the colour filter active.
		uiStore.setSearchInput('');
		await waitFor(() => expect(cardTitles().sort()).toEqual(['Lisbon', 'Porto']));
		expect(uiStore.searchFilters.color).toBe('blue');

		// clearSearch resets both text and filters.
		uiStore.clearSearch();
		await waitFor(() => expect(cardTitles().sort()).toEqual(['Lisbon', 'Porto', 'Red']));
		expect(uiStore.searchFilters).toEqual(NO_FILTERS);
	});

	it('closes on pick for Edited and Has a reminder, reports root open state only, marks submenu contents, and hides Search in on label view', async () => {
		const now = Date.now();
		const DAY = 86_400_000;
		notesStore.notes = [
			note('Recent reminded', { updatedAt: now - 2 * DAY, reminder: now + DAY }),
			note('Recent plain', { updatedAt: now - 2 * DAY, reminder: null }),
			note('Old reminded', { updatedAt: now - 20 * DAY, reminder: now + DAY })
		];
		const onOpenChange = vi.fn();
		const mounted = render(SearchFilters, { props: { here: 'notes', onOpenChange } });
		render(NotesHomeView);

		// Open Filters -> open Edited submenu: onOpenChange reports root open once, and both menus carry data-search-filter-menu.
		await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
		expect(onOpenChange).toHaveBeenCalledTimes(1);
		expect(onOpenChange).toHaveBeenLastCalledWith(true);
		const filtersMenu = await screen.findByRole('menu', { name: 'Filters' });
		expect(filtersMenu.hasAttribute('data-search-filter-menu')).toBe(true);
		expect(within(filtersMenu).queryByRole('menuitem', { name: 'Clear filters' })).toBeNull();

		const editedRow = within(filtersMenu).getByRole('menuitem', { name: 'Edited' });
		await fireEvent.pointerDown(editedRow, { pointerType: 'mouse' });
		await fireEvent.click(editedRow);
		const editedMenu = await screen.findByRole('menu', { name: 'Edited' });
		expect(editedMenu.hasAttribute('data-search-filter-menu')).toBe(true);
		// Opening a submenu does not toggle root open state.
		expect(onOpenChange).toHaveBeenCalledTimes(1);

		// Picking Edited -> Past week closes both submenu and parent menu and narrows the feed.
		const pastWeek = within(editedMenu).getByRole('menuitemradio', { name: 'Past week' });
		await fireEvent.pointerDown(pastWeek, { pointerType: 'mouse' });
		await fireEvent.click(pastWeek);
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());
		expect(screen.queryByRole('menu', { name: 'Edited' })).toBeNull();
		expect(onOpenChange).toHaveBeenLastCalledWith(false);
		expect(screen.getByRole('button', { name: 'Filters: 1 on' })).toBeTruthy();
		expect(cardTitles().sort()).toEqual(['Recent plain', 'Recent reminded']);

		// Toggling Has a reminder closes the menu and narrows further.
		await fireEvent.click(screen.getByRole('button', { name: 'Filters: 1 on' }));
		const filtersMenu2 = await screen.findByRole('menu', { name: 'Filters' });
		expect(within(filtersMenu2).getByRole('menuitem', { name: 'Edited Past week' })).toBeTruthy();
		const reminderItem = within(filtersMenu2).getByRole('menuitemcheckbox', {
			name: 'Has a reminder'
		});
		await fireEvent.pointerDown(reminderItem, { pointerType: 'mouse' });
		await fireEvent.click(reminderItem);
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());
		expect(screen.getByRole('button', { name: 'Filters: 2 on' })).toBeTruthy();
		expect(cardTitles()).toEqual(['Recent reminded']);

		// Clicking Clear filters resets filters and closes the menu.
		await fireEvent.click(screen.getByRole('button', { name: 'Filters: 2 on' }));
		const clearItem = await screen.findByRole('menuitem', { name: 'Clear filters' });
		await fireEvent.pointerDown(clearItem, { pointerType: 'mouse' });
		await fireEvent.click(clearItem);
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());
		expect(onOpenChange).toHaveBeenLastCalledWith(false);
		expect(uiStore.searchFilters).toEqual(NO_FILTERS);

		mounted.unmount();

		// Label view: two buttons, Filters menu has no "Search in" row.
		render(SearchFilters, { props: { here: 'label' } });
		const labelTriggers = within(document.querySelector('[data-search-filters]') as HTMLElement)
			.getAllByRole('button')
			.map((btn) => btn.getAttribute('aria-label'));
		expect(labelTriggers).toEqual(['Label', 'Filters']);
		await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
		const labelFiltersMenu = await screen.findByRole('menu', { name: 'Filters' });
		expect(within(labelFiltersMenu).getByRole('menuitem', { name: 'Colour' })).toBeTruthy();
		expect(within(labelFiltersMenu).getByRole('menuitem', { name: 'Type' })).toBeTruthy();
		expect(within(labelFiltersMenu).getByRole('menuitem', { name: 'Edited' })).toBeTruthy();
		expect(within(labelFiltersMenu).queryByRole('menuitem', { name: /^Search in/ })).toBeNull();
	});

	it('supports keyboard opening of Filters and submenus (Enter/Space/ArrowDown, ArrowRight, ArrowLeft)', async () => {
		render(SearchFilters, { props: { here: 'notes' } });
		const filtersBtn = screen.getByRole('button', { name: 'Filters' });

		// ArrowDown opens Filters with first item (Colour) highlighted; ArrowRight opens Colour submenu; ArrowLeft closes it back to Filters.
		filtersBtn.focus();
		await fireEvent.keyDown(filtersBtn, { key: 'ArrowDown' });
		const filtersMenu = await screen.findByRole('menu', { name: 'Filters' });
		await waitFor(() =>
			expect(
				within(filtersMenu)
					.getByRole('menuitem', { name: 'Colour' })
					.hasAttribute('data-highlighted')
			).toBe(true)
		);
		await fireEvent.keyDown(filtersMenu, { key: 'ArrowRight' });
		const colourMenu = await screen.findByRole('menu', { name: 'Colour' });
		expect(colourMenu).toBeTruthy();

		await fireEvent.keyDown(colourMenu, { key: 'ArrowLeft' });
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Colour' })).toBeNull());
		expect(screen.getByRole('menu', { name: 'Filters' })).toBeTruthy();

		// Escape closes Filters back to the trigger button.
		await fireEvent.keyDown(filtersMenu, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());

		// Enter and Space also open Filters.
		await fireEvent.keyDown(filtersBtn, { key: 'Enter' });
		const openedByEnter = await screen.findByRole('menu', { name: 'Filters' });
		await fireEvent.keyDown(openedByEnter, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());

		await fireEvent.keyDown(filtersBtn, { key: ' ' });
		expect(await screen.findByRole('menu', { name: 'Filters' })).toBeTruthy();
	});
});

describe('a search that found nothing', () => {
	it('offers the query as the title of a new note, and clears the search', async () => {
		notesStore.notes = [note('Quiet', { body: 'nothing' })];
		uiStore.setView('notes', null, 'retro');
		render(NotesHomeView);

		await fireEvent.click(screen.getByRole('button', { name: 'Create a note titled “retro”' }));

		expect(startNewNote).toHaveBeenCalledWith({ title: 'retro' });
		expect(uiStore.search).toBe('');
	});
});

describe('why a card matched', () => {
	it('is marked in its title, body and labels', async () => {
		notesStore.labels = [{ id: 'tram', name: 'Trams', createdAt: 1, updatedAt: 1 }];
		notesStore.notes = [
			note('Tram day', { body: 'Tram 28 early, then tram 15', labels: ['tram'] })
		];
		uiStore.setView('notes', null, 'tram');
		render(NotesHomeView);

		const card = screen.getByRole('article');
		const marks = [...card.querySelectorAll('mark')].map((mark) => mark.textContent);
		expect(marks).toEqual(['Tram', 'Tram', 'tram', 'Tram']);
		expect(card.querySelector('h3')?.textContent).toBe('Tram day');
	});

	it('is marked across token boundaries in Markdown and in code', async () => {
		notesStore.notes = [
			note('Code', { body: '```bash\necho"Trip"\n```' }),
			note('Bold', { body: 'see **Tram** 28' })
		];
		uiStore.setView('notes', null, 'o"Tr');
		render(NotesHomeView);
		const code = screen
			.getAllByRole('article')
			.find((card) => card.querySelector('h3')?.textContent === 'Code')!;
		// The tokenizer splits the line into echo and "Trip"; the match spans both.
		expect([...code.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual([
			'o',
			'"Tr'
		]);

		uiStore.search = '**Tram**';
		await waitFor(() => {
			const bold = screen
				.getAllByRole('article')
				.find((card) => card.querySelector('h3')?.textContent === 'Bold')!;
			expect([...bold.querySelectorAll('mark')].map((mark) => mark.textContent).join('')).toBe(
				'**Tram**'
			);
		});
	});

	it('is marked in a Kanban card found by its label alone', async () => {
		notesStore.labels = [{ id: 'tram', name: 'Trams', createdAt: 1, updatedAt: 1 }];
		notesStore.notes = [note('Lisbon', { body: 'a day out', labels: ['tram'] })];
		uiStore.setView('kanban', null, 'tram');
		const { container } = render(KanbanCardBody, { props: { note: notesStore.notes[0] } });
		expect([...container.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual([
			'Tram'
		]);
	});

	it('is not marked once the search is cleared', async () => {
		notesStore.notes = [note('Tram day')];
		uiStore.setView('notes', null, 'tram');
		render(NotesHomeView);
		expect(screen.getByRole('article').querySelector('mark')).not.toBeNull();

		uiStore.clearSearch();
		await waitFor(() => expect(screen.getByRole('article').querySelector('mark')).toBeNull());
	});
});
