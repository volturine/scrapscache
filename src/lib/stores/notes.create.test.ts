import { describe, expect, it } from 'vitest';
import { noteActivity } from '#lib/utils.js';
import { notesStore } from './notes.svelte';

describe('createNote', () => {
	it('reads as created until the first edit', () => {
		const created = notesStore.createNote({ title: 'Fresh', labels: [], reminder: null });

		expect(created.updatedAt).toBe(created.createdAt);
		expect(new Set(Object.values(created.fieldTimes ?? {}))).toEqual(new Set([created.createdAt]));
		expect(noteActivity(created, created.createdAt).label).toBe('Created just now');

		notesStore.updateNote(created.id, { title: 'Renamed' });
		const edited = notesStore.notes.find((note) => note.id === created.id)!;
		expect(edited.updatedAt).toBeGreaterThan(edited.createdAt);
		expect(noteActivity(edited, edited.updatedAt).label).toBe('Edited just now');
	});
});
