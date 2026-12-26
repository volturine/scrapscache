import { fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import LabelMenu from './LabelMenu.svelte';

function note(partial: Partial<Note> = {}): Note {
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

afterEach(() => {
	notesStore.notes = [];
	notesStore.labels = [];
});

describe('LabelMenu ordering', () => {
	it('lists labels on the note before the rest', () => {
		notesStore.labels = [
			{ id: 'label-a', name: 'alpha', createdAt: 1, updatedAt: 1 },
			{ id: 'label-b', name: 'beta', createdAt: 1, updatedAt: 1 },
			{ id: 'label-c', name: 'gamma', createdAt: 1, updatedAt: 1 }
		];
		notesStore.notes = [note({ labels: ['label-c'] })];

		render(LabelMenu, { props: { noteId: 'note-1', onClose: () => {} } });

		const names = [...document.querySelectorAll('label')].map(
			(row) => row.textContent?.trim() ?? ''
		);
		expect(names).toEqual(['gamma', 'alpha', 'beta']);
	});

	it('leaves a ticked label where it is, under the finger that may untick it', async () => {
		notesStore.labels = [
			{ id: 'label-a', name: 'alpha', createdAt: 1, updatedAt: 1 },
			{ id: 'label-b', name: 'beta', createdAt: 1, updatedAt: 1 },
			{ id: 'label-c', name: 'gamma', createdAt: 1, updatedAt: 1 }
		];
		notesStore.notes = [note()];
		const { container } = render(LabelMenu, { props: { noteId: 'note-1', onClose: () => {} } });
		const rows = () => [...container.querySelectorAll('label')];
		const names = () => rows().map((row) => row.textContent?.trim());

		await fireEvent.click(rows()[2].querySelector('input')!);

		expect(notesStore.notes[0].labels).toEqual(['label-c']);
		expect(names()).toEqual(['alpha', 'beta', 'gamma']);

		// A new search starts a new list.
		await fireEvent.input(container.querySelector('input:not([type=checkbox])')!, {
			target: { value: 'a ' }
		});
		expect(names()).toEqual(['gamma', 'alpha', 'beta']);
	});
});
