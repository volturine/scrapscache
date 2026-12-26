import { afterEach, describe, expect, it } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from './notes.svelte';

function note(partial: Partial<Note>): Note {
	return {
		id: 'note',
		title: '',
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
	notesStore.labels = [];
});

describe('notesStore.search', () => {
	it('matches a title, a body line, a checklist item or a label name, in any case', () => {
		notesStore.labels = [{ id: 'work', name: 'Work', createdAt: 1, updatedAt: 1 }];
		const pool = [
			note({ id: 'title', title: 'Quarterly Retro' }),
			note({ id: 'body', body: 'Plan the retro agenda' }),
			note({ id: 'checklist', body: '[ ] milk\n[x] RETRO snacks' }),
			note({ id: 'label', title: 'Untitled', labels: ['work'] }),
			note({ id: 'neither', title: 'Groceries', body: 'eggs' })
		];

		expect(notesStore.search('retro', pool).map((found) => found.id)).toEqual([
			'title',
			'body',
			'checklist'
		]);
		expect(notesStore.search('WORK', pool).map((found) => found.id)).toEqual(['label']);
	});

	it('finds words without their accents, and with them however they are stored', () => {
		notesStore.labels = [{ id: 'praca', name: 'Práca', createdAt: 1, updatedAt: 1 }];
		const pool = [
			note({ id: 'composed', title: 'Café menu' }),
			note({ id: 'decomposed', body: 'the cafe\u0301 on the corner' }),
			note({ id: 'plain', body: 'internet cafe' }),
			note({ id: 'label', labels: ['praca'] })
		];

		for (const query of ['cafe', 'CAFÉ', 'cafe\u0301']) {
			expect(notesStore.search(query, pool).map((found) => found.id)).toEqual([
				'composed',
				'decomposed',
				'plain'
			]);
		}
		expect(notesStore.search('praca', pool).map((found) => found.id)).toEqual(['label']);
	});

	it('finds a photo by its name, not by the id in its line, which nobody sees', () => {
		const pool = [note({ id: 'trip', body: 'Beach day\n![dunes.webp](photo:358a7e78-4670)' })];

		expect(notesStore.search('dunes', pool)).toEqual(pool);
		expect(notesStore.search('beach day', pool)).toEqual(pool);
		expect(notesStore.search('4670', pool)).toEqual([]);
		expect(notesStore.search('photo:', pool)).toEqual([]);
	});

	it('keeps the whole pool for a blank query', () => {
		const pool = [note({ id: 'a' }), note({ id: 'b' })];

		expect(notesStore.search('   ', pool)).toBe(pool);
	});
});
