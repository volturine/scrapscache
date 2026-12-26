import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { NO_FILTERS } from '#lib/search.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import SearchResults from './SearchResults.svelte';

const startNewNote = vi.fn();
const openNote = vi.fn();

vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({ startNewNote, openNote, closeNote: vi.fn() })
}));

function note(id: string, partial: Partial<Note> = {}): Note {
	return {
		id,
		title: id,
		body: '',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: [],
		...partial
	};
}

beforeEach(() => {
	notesStore.loaded = true;
	Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
	notesStore.loaded = false;
	notesStore.notes = [];
	uiStore.setView('notes');
	vi.clearAllMocks();
});

const headings = () =>
	screen.queryAllByRole('heading', { level: 2 }).map((each) => each.textContent?.trim());

describe('SearchResults', () => {
	it.each(['notes', 'label', 'reminders', 'kanban', 'archive', 'trash'] as const)(
		'shows matches from everywhere under their own headings, searched from %s',
		(view) => {
			notesStore.notes = [
				note('Active', { body: 'tram' }),
				note('Archived', { body: 'tram', archived: true }),
				note('Trashed', { body: 'tram', trashed: true, trashedAt: 1 }),
				note('Other', { body: 'river' })
			];
			uiStore.setView(view);
			uiStore.search = 'tram';
			render(SearchResults);

			expect(headings()).toEqual(['Notes', 'Archive', 'Trash']);
			for (const [place, title] of [
				['Notes', 'Active'],
				['Archive', 'Archived'],
				['Trash', 'Trashed']
			] as const) {
				const section = within(screen.getByRole('region', { name: place }));
				expect(section.getAllByRole('article')).toHaveLength(1);
				expect(section.getByRole('button', { name: new RegExp(`^Open ${title}`) })).toBeTruthy();
			}
		}
	);

	it('shows nothing without a search, and goes when the search is cleared', async () => {
		notesStore.notes = [note('Active')];
		render(SearchResults);
		expect(screen.queryByRole('article')).toBeNull();

		uiStore.searchFilters = { ...NO_FILTERS, color: 'default' };
		await screen.findByRole('article');
		uiStore.clearSearch();
		await vi.waitFor(() => expect(screen.queryByRole('article')).toBeNull());
	});

	it('says where it looked when nothing matches, and offers the note that should exist', async () => {
		uiStore.search = 'retro';
		render(SearchResults);
		expect(screen.getByText('No notes match “retro”')).toBeTruthy();
		expect(screen.getByText('Searched Notes, Archive and Trash.')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();

		// The note is started while the search is on, so it takes nothing from the view under it.
		startNewNote.mockImplementation(() => expect(uiStore.searching).toBe(true));
		await fireEvent.click(screen.getByRole('button', { name: 'Create a note titled “retro”' }));
		expect(startNewNote).toHaveBeenCalledWith({ title: 'retro' });
		expect(uiStore.searching).toBe(false);
	});

	it('offers to clear filters that find nothing, and no note without a title', async () => {
		notesStore.notes = [note('Red', { color: 'red' })];
		uiStore.searchFilters = { ...NO_FILTERS, color: 'green' };
		render(SearchResults);
		expect(screen.getByText('No notes match these filters')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /^Create a note titled/ })).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
		expect(uiStore.searching).toBe(false);
	});

	it('shows its cards at once, without the entrance of a card that is new to a view', () => {
		notesStore.notes = [note('Active', { body: 'tram' })];
		uiStore.search = 'tram';
		const { container } = render(SearchResults);
		expect(container.querySelector('article')).toBeTruthy();
		expect(container.innerHTML).not.toContain('cardIn');
	});

	it('starts a changed search on its first page', async () => {
		notesStore.notes = Array.from({ length: 230 }, (_, index) =>
			note(`Note ${index}`, { body: 'tram' })
		);
		uiStore.search = 'tram';
		render(SearchResults);
		await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
		expect(screen.getByText('201–230 of 230')).toBeTruthy();

		uiStore.search = 'tra';
		expect(await screen.findByText('1–200 of 230')).toBeTruthy();
	});
});
