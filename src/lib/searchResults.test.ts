import { afterEach, describe, expect, it } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { NO_FILTERS } from './search.js';
import { noMatchTitle, resultsAnnouncement, searchEverywhere, shownQuery } from './searchResults';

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

afterEach(() => {
	notesStore.notes = [];
});

const found = (query: string, filters = NO_FILTERS) =>
	searchEverywhere(query, filters).map(({ place, notes }) => [place, notes.map(({ id }) => id)]);

describe('searchEverywhere', () => {
	it('lists each match once under the place it lives in, pinned notes first', () => {
		notesStore.notes = [
			note('trashed', { body: 'retro', trashed: true, trashedAt: 1 }),
			// Trashed from the archive: it lives in the trash alone.
			note('both', { body: 'retro', archived: true, trashed: true, trashedAt: 1 }),
			note('archived', { body: 'retro', archived: true }),
			note('active', { body: 'retro' }),
			note('pinned', { body: 'retro', pinned: true }),
			note('other', { body: 'hay' })
		];
		expect(found('retro')).toEqual([
			['Notes', ['pinned', 'active']],
			['Archive', ['archived']],
			['Trash', ['trashed', 'both']]
		]);
	});

	it('leaves out a place with no match, and applies the filters to every place', () => {
		notesStore.notes = [
			note('red', { color: 'red' }),
			note('blue-archived', { color: 'blue', archived: true }),
			note('blue-trashed', { color: 'blue', trashed: true, trashedAt: 1 })
		];
		expect(found('', { ...NO_FILTERS, color: 'blue' })).toEqual([
			['Archive', ['blue-archived']],
			['Trash', ['blue-trashed']]
		]);
		expect(found('nowhere')).toEqual([]);
	});
});

describe('shownQuery', () => {
	it('keeps a short query whole', () => {
		expect(shownQuery('  retro  ')).toBe('retro');
		expect(shownQuery('x'.repeat(40))).toBe('x'.repeat(40));
	});

	it('cuts a long query at 39 characters without splitting an emoji', () => {
		expect(shownQuery('x'.repeat(41))).toBe(`${'x'.repeat(39)}…`);
		expect(shownQuery(`${'x'.repeat(38)}👋👋👋`)).toBe(`${'x'.repeat(38)}👋…`);
	});
});

describe('what a search says', () => {
	const blue = { ...NO_FILTERS, color: 'blue' as const };

	it('names the query and blames the filters when nothing matches', () => {
		expect(noMatchTitle('retro', NO_FILTERS)).toBe('No notes match “retro”');
		expect(noMatchTitle('retro', blue)).toBe('No notes match “retro” with these filters');
		expect(noMatchTitle('', blue)).toBe('No notes match these filters');
		expect(resultsAnnouncement('retro', NO_FILTERS, [])).toBe('No notes match “retro”.');
	});

	it('announces how many notes there are and where', () => {
		const results = [
			{ place: 'Notes' as const, notes: [note('a'), note('b')] },
			{ place: 'Trash' as const, notes: [note('c')] }
		];
		expect(resultsAnnouncement('retro', NO_FILTERS, results)).toBe(
			'3 notes match “retro”: 2 in Notes, 1 in Trash.'
		);
		expect(resultsAnnouncement('retro', NO_FILTERS, results.slice(1))).toBe(
			'1 note matches “retro”: 1 in Trash.'
		);
		expect(resultsAnnouncement('', blue, results)).toBe('3 notes shown: 2 in Notes, 1 in Trash.');
	});
});
