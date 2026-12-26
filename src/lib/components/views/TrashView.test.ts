import { fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import TrashView from './TrashView.svelte';

const openNote = vi.fn();

vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({
		openNote,
		closeNote: vi.fn()
	})
}));

function trashedNote(): Note {
	const at = new Date(2026, 9, 10, 10, 0).getTime();
	return {
		id: 'note-1',
		title: 'Trip',
		body: 'Pack socks',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: true,
		trashedAt: at,
		createdAt: at,
		updatedAt: at,
		reminder: null,
		labels: []
	};
}

afterEach(() => {
	notesStore.loaded = false;
	notesStore.notes = [];
	notesStore.labels = [];
	uiStore.setView('notes');
});

describe('TrashView', () => {
	it('states the purge rule and names the empty action', () => {
		notesStore.notes = [trashedNote()];
		render(TrashView);

		expect(screen.getByText('Notes are deleted forever after 7 days.')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Empty trash' })).toBeTruthy();
	});

	it('asks again after a look elsewhere, the view having stayed mounted', async () => {
		notesStore.notes = [trashedNote()];
		uiStore.setView('trash');
		render(TrashView);
		await fireEvent.click(screen.getByRole('button', { name: 'Empty trash' }));
		expect(screen.getByRole('button', { name: 'Yes' })).toBeTruthy();

		uiStore.setView('notes');
		await tick();
		uiStore.setView('trash');
		await tick();

		expect(screen.queryByRole('button', { name: 'Yes' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Empty trash' })).toBeTruthy();
	});

	it('puts the keyboard on No when it asks, and back when that is pressed', async () => {
		notesStore.notes = [trashedNote()];
		uiStore.setView('trash');
		render(TrashView);
		const empty = screen.getByRole('button', { name: 'Empty trash' });
		empty.focus();
		await fireEvent.click(empty);
		const no = screen.getByRole('button', { name: 'No' });
		await vi.waitFor(() => expect(document.activeElement).toBe(no));

		await fireEvent.click(no);
		await vi.waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Empty trash' }))
		);
	});

	it('waits with the keyboard for the notes to be gone from an emptied trash', async () => {
		notesStore.loaded = true;
		notesStore.notes = [trashedNote()];
		uiStore.setView('trash');
		render(TrashView, { target: document.body.appendChild(document.createElement('main')) });
		await fireEvent.click(screen.getByRole('button', { name: 'Empty trash' }));
		const yes = screen.getByRole('button', { name: 'Yes' });
		yes.focus();
		await fireEvent.keyDown(yes, { key: 'Enter' });
		await fireEvent.click(yes);

		await vi.waitFor(() => expect(notesStore.notes).toEqual([]));
		await vi.waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Back to notes' }))
		);
	});
});
