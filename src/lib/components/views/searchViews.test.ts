import { render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { NO_FILTERS } from '#lib/search.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import ArchiveView from './ArchiveView.svelte';
import KanbanView from './KanbanView.svelte';
import LabelView from './LabelView.svelte';
import NotesHomeView from './NotesHomeView.svelte';
import RemindersView from './RemindersView.svelte';
import TrashView from './TrashView.svelte';

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));

vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({
		startNewNote: vi.fn(),
		openNote: vi.fn(),
		closeNote: vi.fn()
	})
}));

function note(partial: Partial<Note>): Note {
	return {
		id: 'note-1',
		title: 'Trip',
		body: 'Pack socks',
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

// The views show their notes only once those have been read.
beforeEach(() => {
	// jsdom has no animations; the board's card flip asks for them when the list changes.
	Element.prototype.getAnimations = () => [];
	notesStore.loaded = true;
});
afterEach(() => {
	notesStore.loaded = false;
	notesStore.notes = [];
	notesStore.labels = [];
	uiStore.setView('notes');
});

/** SearchResults stands in the view's place, so a view that narrowed itself would come back wrong. */
describe('a view under a search', () => {
	const soon = Date.now() + 60 * 60 * 1000;
	it.each([
		['notes', NotesHomeView, {}],
		['label', LabelView, { labels: ['label-1'] }],
		['archive', ArchiveView, { archived: true }],
		['trash', TrashView, { trashed: true, trashedAt: 1 }],
		['reminders', RemindersView, { reminder: soon }],
		['kanban', KanbanView, {}]
	] as const)('%s keeps its whole list', (view, View, place) => {
		notesStore.labels = [{ id: 'label-1', name: 'Shopping', createdAt: 1, updatedAt: 1 }];
		notesStore.notes = [
			note({ ...place, labels: ['label-1'], id: 'a', title: 'Apples', body: 'needle' }),
			note({ ...place, labels: ['label-1'], id: 'b', title: 'Bolts', body: 'hay' })
		];
		uiStore.setView(view, view === 'label' ? 'label-1' : null);
		uiStore.search = 'needle';
		uiStore.searchFilters = { ...NO_FILTERS, color: 'blue' };
		render(View);

		expect(screen.getAllByText('Apples').length).toBeGreaterThan(0);
		expect(screen.getAllByText('Bolts').length).toBeGreaterThan(0);
	});
});
