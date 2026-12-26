import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTE_COLOR_NAMES, NOTE_COLOR_ORDER, type Note } from '#lib/types.js';
import { EDITED_NAMES, NO_FILTERS, SEARCH_EDITED, SEARCH_TYPES, TYPE_NAMES } from '#lib/search.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import SearchFilters from './SearchFilters.svelte';
import SearchResults from './SearchResults.svelte';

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
});

/** Open a root filter button's menu and pick a radio item directly (e.g. Label). */
async function pickRootRadio(trigger: string | RegExp, item: string) {
	await fireEvent.click(screen.getByRole('button', { name: trigger }));
	const option = await screen.findByRole('menuitemradio', { name: item });
	await fireEvent.pointerDown(option, { pointerType: 'mouse' });
	await fireEvent.click(option);
	await waitFor(() => expect(screen.queryByRole('menuitemradio', { name: item })).toBeNull());
}

/** Open the Filters panel and return its menu element. */
async function openFiltersPanel(): Promise<HTMLElement> {
	await fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
	return screen.findByRole('menu', { name: 'Filters' });
}

/** Press a menu item inside the open Filters panel. */
async function pressItem(item: HTMLElement) {
	await fireEvent.pointerDown(item, { pointerType: 'mouse' });
	await fireEvent.click(item);
}

function cardTitles(): string[] {
	return screen
		.queryAllByRole('article')
		.map((card) => card.querySelector('h3')?.textContent ?? '');
}

// The views show their empty copy only once the notes have been read.
beforeEach(() => {
	notesStore.loaded = true;
});
afterEach(() => {
	notesStore.loaded = false;
});

describe('SearchFilters label menu', () => {
	beforeEach(() => {
		notesStore.labels = [
			{ id: 'home', name: 'Home', createdAt: 1, updatedAt: 1 },
			{ id: 'work', name: 'Work', createdAt: 1, updatedAt: 1 }
		];
	});
	afterEach(() => (notesStore.loaded = false));

	it('is walked with the arrow keys, from Any label on', async () => {
		render(SearchFilters);
		await fireEvent.click(screen.getByRole('button', { name: 'Label' }));
		const menu = await screen.findByRole('menu', { name: 'Filter by label' });
		const highlighted = () => menu.querySelector('[data-highlighted]')?.textContent?.trim();
		for (const name of ['Any label', 'Home', 'Work']) {
			await fireEvent.keyDown(menu, { key: 'ArrowDown' });
			await waitFor(() => expect(highlighted()).toBe(name));
		}
		await fireEvent.keyDown(menu, { key: 'Enter' });
		await waitFor(() => expect(uiStore.searchFilters.label).toBe('work'));
	});

	it('drops the filter of a label that is deleted', async () => {
		notesStore.loaded = true;
		uiStore.setSearchFilter('label', 'work');
		uiStore.setSearchFilter('color', 'blue');
		render(SearchFilters);
		expect(screen.getByRole('button', { name: 'Label: Work' })).toBeTruthy();
		notesStore.labels = notesStore.labels.filter((label) => label.id !== 'work');
		await waitFor(() => expect(uiStore.searchFilters).toEqual({ ...NO_FILTERS, color: 'blue' }));
	});
});

describe('the filter buttons in the search field', () => {
	it('renders Label and Filters in order, narrows in one open panel, toggles off on second press, and clears everything together', async () => {
		notesStore.labels = [{ id: 'travel', name: 'Travel', createdAt: 1, updatedAt: 1 }];
		notesStore.notes = [
			note('Lisbon', { labels: ['travel'], color: 'blue', body: '[ ] tram 28' }),
			note('Porto', { color: 'blue' }),
			note('Madrid', { labels: ['travel'] })
		];
		render(SearchFilters);
		render(SearchResults);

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

		// Open Filters panel: single panel with Colour swatches, Type, Edited, Has a reminder.
		const panel = await openFiltersPanel();
		expect(within(panel).queryByRole('menuitemcheckbox', { name: 'Include archived' })).toBeNull();
		const colorGroup = within(panel).getByRole('group', { name: 'Colour' });
		expect(within(colorGroup).getAllByRole('menuitemcheckbox')).toHaveLength(
			NOTE_COLOR_ORDER.length
		);
		expect(within(colorGroup).queryByRole('menuitemcheckbox', { name: 'Any colour' })).toBeNull();

		// Picking Blue narrows at once and keeps the panel open.
		const blue = within(colorGroup).getByRole('menuitemcheckbox', { name: 'Blue' });
		expect(blue.getAttribute('title')).toBe('Blue');
		await pressItem(blue);
		expect(screen.getByRole('menu', { name: 'Filters' })).toBe(panel);
		expect(blue.getAttribute('aria-checked')).toBe('true');
		expect(blue.getAttribute('data-state')).toBe('checked');
		const filtersBtn1 = screen.getByRole('button', { name: 'Filters: 1 on' });
		expect(filtersBtn1.getAttribute('title')).toBe('Filters: 1 on');
		expect(filtersBtn1.hasAttribute('data-set')).toBe(true);
		expect(cardTitles()).toEqual(['Lisbon']);

		// Picking Checklist in the same visit narrows further and stays open.
		const typeGroup = within(panel).getByRole('group', { name: 'Type' });
		const checklist = within(typeGroup).getByRole('menuitemcheckbox', { name: 'Checklist' });
		await pressItem(checklist);
		expect(screen.getByRole('menu', { name: 'Filters' })).toBe(panel);
		expect(checklist.getAttribute('aria-checked')).toBe('true');
		expect(checklist.getAttribute('data-state')).toBe('checked');
		expect(screen.getByRole('button', { name: 'Filters: 2 on' }).hasAttribute('data-set')).toBe(
			true
		);
		expect(cardTitles()).toEqual(['Lisbon']);

		// Pressing a chosen colour or type again toggles it off while keeping the panel open.
		await pressItem(checklist);
		expect(checklist.getAttribute('aria-checked')).toBe('false');
		expect(checklist.getAttribute('data-state')).toBe('unchecked');
		expect(screen.getByRole('button', { name: 'Filters: 1 on' })).toBeTruthy();

		await pressItem(blue);
		expect(blue.getAttribute('aria-checked')).toBe('false');
		expect(blue.getAttribute('data-state')).toBe('unchecked');
		expect(screen.getByRole('button', { name: 'Filters' }).hasAttribute('data-set')).toBe(false);
		expect(cardTitles().sort()).toEqual(['Lisbon', 'Madrid']);

		// Re-select Blue and Checklist, then Clear in the heading resets everything (including Label) and stays open.
		await pressItem(blue);
		await pressItem(checklist);
		const clearItem = within(panel).getByRole('menuitem', { name: 'Clear filters' });
		expect(clearItem.textContent?.trim()).toBe('Clear');
		await pressItem(clearItem);
		expect(screen.getByRole('menu', { name: 'Filters' })).toBe(panel);
		expect(within(panel).queryByRole('menuitem', { name: 'Clear filters' })).toBeNull();
		expect(cardTitles()).toEqual([]);
		expect(uiStore.searchFilters).toEqual(NO_FILTERS);
		expect(screen.getByRole('button', { name: 'Label' }).hasAttribute('data-set')).toBe(false);
		expect(screen.getByRole('button', { name: 'Filters' }).hasAttribute('data-set')).toBe(false);
	});

	it('clears a Label-only filter from Clear in the panel, keeps the panel open, and keeps keyboard navigation working', async () => {
		notesStore.labels = [{ id: 'travel', name: 'Travel', createdAt: 1, updatedAt: 1 }];
		notesStore.notes = [note('Lisbon', { labels: ['travel'] }), note('Porto')];
		render(SearchFilters);
		render(SearchResults);

		await pickRootRadio('Label', 'Travel');
		expect(cardTitles()).toEqual(['Lisbon']);
		// Label is outside Filters, so Filters stays uncounted, yet Clear is offered.
		const filtersBtn = screen.getByRole('button', { name: 'Filters' });
		expect(filtersBtn.hasAttribute('data-set')).toBe(false);

		filtersBtn.focus();
		await fireEvent.keyDown(filtersBtn, { key: 'ArrowDown' });
		const panel = await screen.findByRole('menu', { name: 'Filters' });
		const clearItem = within(panel).getByRole('menuitem', { name: 'Clear filters' });
		await waitFor(() => expect(clearItem.hasAttribute('data-highlighted')).toBe(true));

		// Activating Clear removes it while keeping the panel open; arrows still reach the remaining items.
		await fireEvent.keyDown(panel, { key: 'Enter' });
		await waitFor(() =>
			expect(within(panel).queryByRole('menuitem', { name: 'Clear filters' })).toBeNull()
		);
		expect(screen.getByRole('menu', { name: 'Filters' })).toBe(panel);
		expect(uiStore.searchFilters).toEqual(NO_FILTERS);
		expect(cardTitles()).toEqual([]);

		await fireEvent.keyDown(panel, { key: 'ArrowDown' });
		const firstSwatch = within(panel).getByRole('menuitemcheckbox', {
			name: NOTE_COLOR_NAMES[NOTE_COLOR_ORDER[0]]
		});
		await waitFor(() => expect(firstSwatch.hasAttribute('data-highlighted')).toBe(true));
		await fireEvent.keyDown(panel, { key: 'Enter' });
		expect(uiStore.searchFilters.color).toBe(NOTE_COLOR_ORDER[0]);
	});

	it('says so when filters leave nothing with text or without text, and offers to clear them', async () => {
		notesStore.notes = [note('Lisbon', { color: 'red', body: 'tram 28' })];
		render(SearchFilters);
		render(SearchResults);

		// Filter with no typed text: "No notes match these filters" and no Create button.
		const panel = await openFiltersPanel();
		await pressItem(within(panel).getByRole('menuitemcheckbox', { name: 'Blue' }));
		expect(screen.getByText('No notes match these filters')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /^Create a note titled/ })).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
		expect(cardTitles()).toEqual([]);

		// Filter combined with typed text: includes the query and offers Clear filters and Create.
		uiStore.setView('notes');
		uiStore.search = 'tram';
		await pressItem(within(panel).getByRole('menuitemcheckbox', { name: 'Blue' }));
		expect(screen.getByText('No notes match “tram” with these filters')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Create a note titled “tram”' })).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
		expect(cardTitles()).toEqual(['Lisbon']);
	});

	it('keeps the panel open when toggling or clearing Has a reminder', async () => {
		notesStore.notes = [
			note('Lisbon', { reminder: Date.now() + 86_400_000 }),
			note('Porto'),
			note('Old trip', { archived: true, reminder: Date.now() + 86_400_000 })
		];
		render(SearchFilters);
		render(SearchResults);

		const panel = await openFiltersPanel();
		expect(within(panel).queryByRole('menuitemcheckbox', { name: 'Include archived' })).toBeNull();

		const hasReminder = within(panel).getByRole('menuitemcheckbox', { name: 'Has a reminder' });
		expect(hasReminder.getAttribute('aria-checked')).toBe('false');
		await pressItem(hasReminder);

		expect(screen.getByRole('menu', { name: 'Filters' })).toBe(panel);
		expect(hasReminder.getAttribute('aria-checked')).toBe('true');
		expect(hasReminder.getAttribute('data-state')).toBe('checked');
		const filtersBtn = screen.getByRole('button', { name: 'Filters: 1 on' });
		expect(filtersBtn.hasAttribute('data-set')).toBe(true);
		expect(cardTitles()).toEqual(['Lisbon', 'Old trip']);

		// Turning Has a reminder back off ends the search and keeps the panel open.
		await pressItem(hasReminder);
		expect(hasReminder.getAttribute('aria-checked')).toBe('false');
		expect(screen.getByRole('button', { name: 'Filters' }).hasAttribute('data-set')).toBe(false);
		expect(cardTitles()).toEqual([]);

		// Has a reminder alone offers Clear, and Clear turns it off: the button reads plain again.
		expect(within(panel).queryByRole('menuitem', { name: 'Clear filters' })).toBeNull();
		await pressItem(hasReminder);
		expect(screen.getByRole('button', { name: 'Filters: 1 on' })).toBeTruthy();
		await pressItem(within(panel).getByRole('menuitem', { name: 'Clear filters' }));
		expect(uiStore.searchFilters.reminder).toBe(false);
		expect(hasReminder.getAttribute('aria-checked')).toBe('false');
		expect(screen.getByRole('menu', { name: 'Filters' })).toBe(panel);
		expect(screen.getByRole('button', { name: 'Filters' }).hasAttribute('data-set')).toBe(false);
		expect(within(panel).queryByRole('menuitem', { name: 'Clear filters' })).toBeNull();
		expect(cardTitles()).toEqual([]);
	});

	it('keeps filters when text is cleared, and drops everything on clearSearch', async () => {
		notesStore.notes = [
			note('Lisbon', { color: 'blue', body: 'tram 28' }),
			note('Porto', { color: 'blue', body: 'river' }),
			note('Red', { color: 'red', body: 'tram 28' })
		];
		uiStore.setView('notes');
		uiStore.search = 'tram';
		render(SearchFilters);
		render(SearchResults);

		const panel = await openFiltersPanel();
		await pressItem(within(panel).getByRole('menuitemcheckbox', { name: 'Blue' }));
		expect(cardTitles()).toEqual(['Lisbon']);

		// Clearing typed text keeps the colour filter active.
		uiStore.setSearchInput('');
		await waitFor(() => expect(cardTitles().sort()).toEqual(['Lisbon', 'Porto']));
		expect(uiStore.searchFilters.color).toBe('blue');

		// clearSearch resets both text and filters.
		uiStore.clearSearch();
		await waitFor(() => expect(cardTitles()).toEqual([]));
		expect(uiStore.searchFilters).toEqual(NO_FILTERS);
	});

	it('narrows in one visit for Type, Edited and Has a reminder, toggles Edited off, and reports open state', async () => {
		const now = Date.now();
		const DAY = 86_400_000;
		notesStore.notes = [
			note('Recent reminded', {
				body: '[ ] pack',
				updatedAt: now - 2 * DAY,
				reminder: now + DAY
			}),
			note('Recent plain', { body: '[ ] pack', updatedAt: now - 2 * DAY, reminder: null }),
			note('Old reminded', { body: '[ ] pack', updatedAt: now - 20 * DAY, reminder: now + DAY }),
			note('Plain text', { body: 'just text', updatedAt: now - 2 * DAY, reminder: now + DAY })
		];
		const onOpenChange = vi.fn();
		render(SearchFilters, { props: { onOpenChange } });
		render(SearchResults);

		const panel = await openFiltersPanel();
		expect(onOpenChange).toHaveBeenCalledTimes(1);
		expect(onOpenChange).toHaveBeenLastCalledWith(true);
		expect(panel.hasAttribute('data-search-filter-menu')).toBe(true);
		expect(within(panel).queryByRole('menuitem', { name: 'Clear filters' })).toBeNull();

		// One visit: Type -> Checklist, Edited -> Week (Past week), Has a reminder -> on.
		await pressItem(within(panel).getByRole('menuitemcheckbox', { name: 'Checklist' }));
		expect(screen.getByRole('button', { name: 'Filters: 1 on' })).toBeTruthy();
		expect(cardTitles().sort()).toEqual(['Old reminded', 'Recent plain', 'Recent reminded']);

		const editedGroup = within(panel).getByRole('group', { name: 'Edited' });
		const pastWeek = within(editedGroup).getByRole('menuitemcheckbox', { name: 'Past week' });
		expect(pastWeek.textContent?.trim()).toBe('Week');
		expect(pastWeek.getAttribute('title')).toBe('Past week');
		await pressItem(pastWeek);
		expect(pastWeek.getAttribute('aria-checked')).toBe('true');
		expect(pastWeek.getAttribute('data-state')).toBe('checked');
		expect(screen.getByRole('button', { name: 'Filters: 2 on' })).toBeTruthy();
		expect(cardTitles().sort()).toEqual(['Recent plain', 'Recent reminded']);

		const reminderItem = within(panel).getByRole('menuitemcheckbox', { name: 'Has a reminder' });
		await pressItem(reminderItem);
		expect(reminderItem.getAttribute('aria-checked')).toBe('true');
		expect(reminderItem.getAttribute('data-state')).toBe('checked');
		expect(screen.getByRole('button', { name: 'Filters: 3 on' })).toBeTruthy();
		expect(cardTitles()).toEqual(['Recent reminded']);
		expect(screen.getByRole('menu', { name: 'Filters' })).toBe(panel);
		expect(onOpenChange).toHaveBeenCalledTimes(1);

		// Pressing Past week again clears Edited while keeping the panel open.
		await pressItem(pastWeek);
		expect(pastWeek.getAttribute('aria-checked')).toBe('false');
		expect(screen.getByRole('button', { name: 'Filters: 2 on' })).toBeTruthy();
		expect(cardTitles().sort()).toEqual(['Old reminded', 'Recent reminded']);

		// Clear resets filters while keeping the panel open, then Escape closes it and reports open: false.
		await pressItem(within(panel).getByRole('menuitem', { name: 'Clear filters' }));
		expect(uiStore.searchFilters).toEqual(NO_FILTERS);
		expect(screen.getByRole('menu', { name: 'Filters' })).toBe(panel);
		await fireEvent.keyDown(panel, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());
		expect(onOpenChange).toHaveBeenLastCalledWith(false);
	});

	it('opens Filters with Enter/Space/ArrowDown and lets arrow keys reach Clear, every swatch, every segment, and the reminder switch', async () => {
		uiStore.setSearchFilter('color', 'green');
		render(SearchFilters);
		const filtersBtn = screen.getByRole('button', { name: 'Filters: 1 on' });

		// Enter opens Filters, Escape closes it.
		filtersBtn.focus();
		await fireEvent.keyDown(filtersBtn, { key: 'Enter' });
		const openedByEnter = await screen.findByRole('menu', { name: 'Filters' });
		await fireEvent.keyDown(openedByEnter, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());

		// Space opens Filters, Escape closes it.
		await fireEvent.keyDown(filtersBtn, { key: ' ' });
		const openedBySpace = await screen.findByRole('menu', { name: 'Filters' });
		await fireEvent.keyDown(openedBySpace, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('menu', { name: 'Filters' })).toBeNull());

		// ArrowDown opens Filters with Clear highlighted, then steps through every single item in order.
		await fireEvent.keyDown(filtersBtn, { key: 'ArrowDown' });
		const panel = await screen.findByRole('menu', { name: 'Filters' });
		const reminderItem = within(panel).getByRole('menuitemcheckbox', { name: 'Has a reminder' });
		const expectedItems: HTMLElement[] = [
			within(panel).getByRole('menuitem', { name: 'Clear filters' }),
			...NOTE_COLOR_ORDER.map((color) =>
				within(panel).getByRole('menuitemcheckbox', { name: NOTE_COLOR_NAMES[color] })
			),
			...SEARCH_TYPES.map((type) =>
				within(panel).getByRole('menuitemcheckbox', { name: TYPE_NAMES[type] })
			),
			...SEARCH_EDITED.map((edited) =>
				within(panel).getByRole('menuitemcheckbox', { name: EDITED_NAMES[edited] })
			),
			reminderItem
		];

		for (let i = 0; i < expectedItems.length; i++) {
			await waitFor(() => expect(expectedItems[i].hasAttribute('data-highlighted')).toBe(true));
			if (expectedItems[i] === reminderItem) {
				// Space toggles the highlighted switch (Has a reminder) without closing the panel.
				await fireEvent.keyDown(panel, { key: ' ' });
				expect(uiStore.searchFilters.reminder).toBe(true);
				expect(screen.getByRole('menu', { name: 'Filters' })).toBe(panel);
			}
			if (i < expectedItems.length - 1) {
				await fireEvent.keyDown(panel, { key: 'ArrowDown' });
			}
		}

		// Keyboard order ends at the reminder switch, the last control in the panel.
		expect(reminderItem.hasAttribute('data-highlighted')).toBe(true);
	});
});

describe('a search that found nothing', () => {
	it('offers the query as the title of a new note, and clears the search', async () => {
		notesStore.notes = [note('Quiet', { body: 'nothing' })];
		uiStore.setView('notes');
		uiStore.search = 'retro';
		render(SearchResults);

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
		uiStore.setView('notes');
		uiStore.search = 'tram';
		render(SearchResults);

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
		uiStore.setView('notes');
		uiStore.search = 'o"Tr';
		render(SearchResults);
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
});
