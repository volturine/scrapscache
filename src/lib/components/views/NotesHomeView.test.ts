import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import NotesHomeView from './NotesHomeView.svelte';

const startNewNote = vi.fn();
const openNote = vi.fn();

vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({
		startNewNote,
		openNote,
		closeNote: vi.fn()
	})
}));

// The views show their empty copy only once the notes have been read.
beforeEach(() => {
	notesStore.loaded = true;
});
afterEach(() => {
	notesStore.loaded = false;
});

describe('NotesHomeView', () => {
	afterEach(() => {
		uiStore.setView('notes');
		notesStore.notes = [];
	});

	it('renders CTA above the fold on empty state and triggers startNewNote', async () => {
		render(NotesHomeView);

		const cta = screen.getByRole('button', { name: 'Take a note' });
		expect(cta).toBeTruthy();

		await fireEvent.click(cta);
		expect(startNewNote).toHaveBeenCalledTimes(1);
	});
});
