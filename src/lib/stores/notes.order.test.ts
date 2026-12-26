import { afterEach, describe, expect, it } from 'vitest';
import { notesStore } from './notes.svelte';

afterEach(() => {
	notesStore.notes = [];
});

describe('notesStore.sortByContentTime', () => {
	it('moves an edited note up only when asked, and leaves an ordered list as it is', async () => {
		const older = notesStore.createNote({ title: 'Older' });
		await new Promise((resolve) => setTimeout(resolve, 5));
		notesStore.createNote({ title: 'Newer' });
		await new Promise((resolve) => setTimeout(resolve, 5));
		const titles = () => notesStore.notes.map((note) => note.title);

		// Pinning is not writing.
		notesStore.togglePin(older.id);
		const before = notesStore.notes;
		notesStore.sortByContentTime();
		expect(notesStore.notes).toBe(before);

		notesStore.updateNote(older.id, { body: 'Written later' });
		expect(titles()).toEqual(['Newer', 'Older']);
		notesStore.sortByContentTime();
		expect(titles()).toEqual(['Older', 'Newer']);
	});
});
