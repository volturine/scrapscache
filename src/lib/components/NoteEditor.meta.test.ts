import { afterEach, describe, expect, it } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { testNote } from '../../tests/notes';
import { openEditor } from '../../tests/noteEditor';

function note(partial: Partial<Note> = {}): Note {
	return testNote({
		id: 'note-1',
		title: 'Groceries',
		body: '[ ] Oat milk',
		color: 'green',
		...partial
	});
}

function metaTime(container: HTMLElement): HTMLElement | null {
	return container.querySelector('[data-note-meta] time');
}

afterEach(() => {
	notesStore.notes = [];
	notesStore.labels = [];
});

describe('NoteEditor created/updated meta', () => {
	it('shows Created with an ISO datetime for a never-edited note', () => {
		const at = new Date(2026, 8, 15, 14, 30).getTime();
		notesStore.notes = [note({ createdAt: at, updatedAt: at })];
		const { container } = openEditor();

		const time = metaTime(container);
		expect(time?.textContent).toMatch(/^Created /);
		expect(time?.getAttribute('datetime')).toBe(new Date(at).toISOString());
		expect(time?.getAttribute('title')).toMatch(/^Created /);
		expect(time?.getAttribute('title')).not.toMatch(/Edited/);
	});

	it('shows the edited timestamp once updatedAt moves', () => {
		const created = new Date(2026, 8, 15, 10, 0).getTime();
		const updated = new Date(2026, 8, 15, 14, 28).getTime();
		notesStore.notes = [note({ createdAt: created, updatedAt: updated })];
		const { container } = openEditor();

		const time = metaTime(container);
		expect(time?.textContent).toBe(
			`Edited ${new Date(updated).toLocaleDateString([], {
				month: 'short',
				day: 'numeric',
				year: 'numeric'
			})}, ${new Date(updated).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
		);
		expect(time?.getAttribute('datetime')).toBe(new Date(updated).toISOString());
		expect(time?.getAttribute('title')).toMatch(/ · Edited /);
	});
});
