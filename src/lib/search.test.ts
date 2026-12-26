import { describe, expect, it } from 'vitest';
import type { Note } from './types.js';
import {
	activeFilterCount,
	markTokens,
	matchRanges,
	matchSegments,
	matchesFilters,
	NO_FILTERS,
	noteCount,
	noteHasType
} from './search.js';

function note(partial: Partial<Note> = {}): Note {
	return {
		id: 'n',
		title: 'Trip',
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

describe('noteHasType', () => {
	it('finds a checklist in any checked or unchecked item', () => {
		expect(noteHasType(note({ body: 'plain\n- [x] done' }), 'checklist')).toBe(true);
		expect(noteHasType(note({ body: '[ ] todo' }), 'checklist')).toBe(true);
		expect(noteHasType(note({ body: '- a bullet' }), 'checklist')).toBe(false);
	});

	it('does not take a task-shaped line inside a code fence for a checklist', () => {
		expect(noteHasType(note({ body: '```\n[ ] example only\n```' }), 'checklist')).toBe(false);
		expect(noteHasType(note({ body: '```\n[ ] example\n```\n- [ ] real' }), 'checklist')).toBe(
			true
		);
	});

	it('tells photos from drawings', () => {
		const photo = { id: 'p', mime: 'image/png', name: 'p.png', dataUrl: '', createdAt: 1 };
		const drawing = {
			id: 'd',
			mime: 'application/vnd.scrapscache.canvas+json',
			name: 'd',
			dataUrl: '',
			createdAt: 1
		};
		expect(noteHasType(note({ images: [photo] }), 'image')).toBe(true);
		expect(noteHasType(note({ images: [photo] }), 'drawing')).toBe(false);
		expect(noteHasType(note({ images: [drawing] }), 'drawing')).toBe(true);
		expect(noteHasType(note({ images: [drawing] }), 'image')).toBe(false);
	});

	it('finds a link in the body', () => {
		expect(noteHasType(note({ body: 'see https://example.com/x' }), 'link')).toBe(true);
		expect(noteHasType(note({ body: 'no links' }), 'link')).toBe(false);
	});
});

describe('matchesFilters', () => {
	it('passes everything with no filters', () => {
		expect(matchesFilters(note(), NO_FILTERS)).toBe(true);
	});

	it('needs every set filter to hold', () => {
		const now = new Date(2026, 5, 15, 14, 30, 0).getTime();
		const n = note({
			labels: ['travel'],
			color: 'blue',
			body: '[ ] pack',
			updatedAt: now - 1_000,
			reminder: now + 60_000
		});
		expect(
			matchesFilters(
				n,
				{ label: 'travel', color: 'blue', type: 'checklist', edited: 'today', reminder: true },
				now
			)
		).toBe(true);
		expect(matchesFilters(n, { ...NO_FILTERS, label: 'work' }, now)).toBe(false);
		expect(matchesFilters(n, { ...NO_FILTERS, color: 'red' }, now)).toBe(false);
		expect(matchesFilters(n, { ...NO_FILTERS, type: 'link' }, now)).toBe(false);
		expect(matchesFilters(note({ reminder: null }), { ...NO_FILTERS, reminder: true }, now)).toBe(
			false
		);
	});

	it('filters by edited range including the local-midnight boundary for today', () => {
		const DAY = 86_400_000;
		const now = new Date(2026, 5, 15, 14, 30, 0).getTime();
		const localMidnight = new Date(2026, 5, 15, 0, 0, 0, 0).getTime();

		// Today: local midnight inclusive, 1 ms before local midnight excluded.
		expect(
			matchesFilters(note({ updatedAt: localMidnight }), { ...NO_FILTERS, edited: 'today' }, now)
		).toBe(true);
		expect(
			matchesFilters(
				note({ updatedAt: localMidnight - 1 }),
				{ ...NO_FILTERS, edited: 'today' },
				now
			)
		).toBe(false);

		// Past week: 7 days inclusive.
		expect(
			matchesFilters(note({ updatedAt: now - 7 * DAY }), { ...NO_FILTERS, edited: 'week' }, now)
		).toBe(true);
		expect(
			matchesFilters(note({ updatedAt: now - 7 * DAY - 1 }), { ...NO_FILTERS, edited: 'week' }, now)
		).toBe(false);

		// Past month: 30 days inclusive.
		expect(
			matchesFilters(note({ updatedAt: now - 30 * DAY }), { ...NO_FILTERS, edited: 'month' }, now)
		).toBe(true);
		expect(
			matchesFilters(
				note({ updatedAt: now - 30 * DAY - 1 }),
				{ ...NO_FILTERS, edited: 'month' },
				now
			)
		).toBe(false);

		// Past year: 365 days inclusive.
		expect(
			matchesFilters(note({ updatedAt: now - 365 * DAY }), { ...NO_FILTERS, edited: 'year' }, now)
		).toBe(true);
		expect(
			matchesFilters(
				note({ updatedAt: now - 365 * DAY - 1 }),
				{ ...NO_FILTERS, edited: 'year' },
				now
			)
		).toBe(false);
	});

	it('filters by presence of a reminder', () => {
		expect(
			matchesFilters(note({ reminder: 1_700_000_000_000 }), { ...NO_FILTERS, reminder: true })
		).toBe(true);
		expect(matchesFilters(note({ reminder: null }), { ...NO_FILTERS, reminder: true })).toBe(false);
		expect(matchesFilters(note({ reminder: null }), { ...NO_FILTERS, reminder: false })).toBe(true);
	});

	it('goes by when the content was last written, not by a pin or a label', () => {
		const now = new Date(2026, 5, 15, 14, 30, 0).getTime();
		const long = now - 60 * 86_400_000;
		const pinned = note({
			updatedAt: now,
			fieldTimes: { title: long, body: long, images: long, pinned: now }
		});
		expect(matchesFilters(pinned, { ...NO_FILTERS, edited: 'today' }, now)).toBe(false);
		expect(matchesFilters(pinned, { ...NO_FILTERS, edited: 'year' }, now)).toBe(true);
	});

	it('counts all set filters including edited and reminder', () => {
		expect(activeFilterCount(NO_FILTERS)).toBe(0);
		expect(activeFilterCount({ ...NO_FILTERS, label: 'a', type: 'link' })).toBe(2);
		expect(activeFilterCount({ ...NO_FILTERS, edited: 'week', reminder: true })).toBe(2);
		expect(
			activeFilterCount({
				label: 'a',
				color: 'blue',
				type: 'link',
				edited: 'today',
				reminder: true
			})
		).toBe(5);
	});
});

describe('matchSegments', () => {
	it('marks every occurrence, whatever the case', () => {
		expect(matchSegments('Tram 28, then tram 15', 'tram')).toEqual([
			{ text: 'Tram', match: true },
			{ text: ' 28, then ', match: false },
			{ text: 'tram', match: true },
			{ text: ' 15', match: false }
		]);
	});

	it('leaves text whole for an empty query, and gives nothing for empty text', () => {
		expect(matchSegments('plain', '  ')).toEqual([{ text: 'plain', match: false }]);
		expect(matchSegments('', 'x')).toEqual([]);
	});

	it('marks the right characters after a letter that grows when lowercased', () => {
		// İ lowercases to two code units; the x after it is still the x.
		expect(matchSegments('İx', 'x')).toEqual([
			{ text: 'İ', match: false },
			{ text: 'x', match: true }
		]);
		expect(matchRanges('aİbİb', 'b')).toEqual([
			{ start: 2, end: 3 },
			{ start: 4, end: 5 }
		]);
		expect(matchSegments('İstanbul', 'i̇s')).toEqual([
			{ text: 'İs', match: true },
			{ text: 'tanbul', match: false }
		]);
	});

	it('marks the whole letter when the query ends inside its expansion', () => {
		// The store finds İstanbul for "i"; the mark covers the İ it matched within.
		expect(matchSegments('İstanbul', 'i')).toEqual([
			{ text: 'İ', match: true },
			{ text: 'stanbul', match: false }
		]);
		expect(matchSegments('xİ', 'xi')).toEqual([{ text: 'xİ', match: true }]);
	});

	it('marks a letter with its accent, stored as one character or as two', () => {
		for (const form of ['NFC', 'NFD'] as const) {
			const text = 'Le Café noir'.normalize(form);
			const word = 'Café'.normalize(form);
			for (const query of ['cafe', 'café', 'cafe\u0301']) {
				expect(matchSegments(text, query)).toEqual([
					{ text: 'Le ', match: false },
					{ text: word, match: true },
					{ text: ' noir', match: false }
				]);
			}
		}
		// Marks that make another letter stay: か does not match が.
		expect(matchRanges('がく', 'か')).toEqual([]);
	});

	it('marks the right characters in and after Hangul stored as separate letters', () => {
		const text = '한글.pdf budget'.normalize('NFD');
		expect(matchSegments(text, 'budget')[1]).toEqual({ text: 'budget', match: true });
		expect(matchSegments(text, '글')[1]).toEqual({ text: '글'.normalize('NFD'), match: true });
	});

	it('folds the whole text as the store does, so a final sigma matches by its context', () => {
		expect(matchSegments('ΟΣ', 'ος')).toEqual([{ text: 'ΟΣ', match: true }]);
		expect(matchSegments('ΟΣ', 'ΟΣ')).toEqual([{ text: 'ΟΣ', match: true }]);
		// The store does not find it for a medial sigma, so nothing is marked.
		expect(matchSegments('ΟΣ', 'οσ')).toEqual([{ text: 'ΟΣ', match: false }]);
	});
});

describe('markTokens', () => {
	it('marks a match that crosses token boundaries in every token it touches', () => {
		const tokens = [{ text: 'echo' }, { text: '"Trip"' }];
		expect(markTokens(tokens, 'o"Tr').map((entry) => entry.segments)).toEqual([
			[
				{ text: 'ech', match: false },
				{ text: 'o', match: true }
			],
			[
				{ text: '"Tr', match: true },
				{ text: 'ip"', match: false }
			]
		]);
	});

	it('marks a whole marked-up run, markers and all', () => {
		const tokens = [{ text: '**' }, { text: 'Tram' }, { text: '**' }];
		expect(markTokens(tokens, '**Tram**').map((entry) => entry.segments)).toEqual([
			[{ text: '**', match: true }],
			[{ text: 'Tram', match: true }],
			[{ text: '**', match: true }]
		]);
	});
});

describe('noteCount', () => {
	it('pluralises', () => {
		expect(noteCount(1)).toBe('1 note');
		expect(noteCount(0)).toBe('0 notes');
		expect(noteCount(12)).toBe('12 notes');
	});
});
