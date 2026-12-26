import { fireEvent } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note, NoteImage } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
import { testNote } from '../../tests/notes';
import { lineTexts, pasteEvent } from '../../tests/editorInput';
import { openEditor } from '../../tests/noteEditor';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function photo(id: string): NoteImage {
	return { id, mime: 'image/png', dataUrl: PNG, thumbUrl: PNG, name: `${id}.png`, createdAt: 1 };
}

function note(partial: Partial<Note> = {}): Note {
	return testNote({
		id: 'note-1',
		title: 'Beach day',
		body: '![shot.png](photo:shot)\nSunscreen',
		images: [photo('shot')],
		...partial
	});
}

beforeEach(() => {
	vi.spyOn(notesStore, 'flushNote').mockImplementation(async (id, patch) => {
		if (patch) notesStore.updateNote(id, patch);
	});
	actionUndo.clear();
});

afterEach(() => {
	notesStore.notes = [];
	notesStore.labels = [];
});

describe('NoteEditor photo removal and undo', () => {
	it('shows a photo it listed without bytes once the store has them', async () => {
		notesStore.notes = [note({ images: [{ ...photo('shot'), dataUrl: '', thumbUrl: undefined }] })];
		const { getByRole, queryByRole } = openEditor();
		const toggle = queryByRole('button', { name: 'Show previews' });
		if (toggle) await fireEvent.click(toggle);
		expect(getByRole('img', { name: 'Loading shot.png' })).toBeTruthy();
		await notesStore.ensureNoteAttachments('note-1');

		notesStore.notes[0] = { ...notesStore.notes[0], images: [photo('shot')] };
		await tick();
		expect(getByRole('button', { name: 'Open shot.png' })).toBeTruthy();
	});

	it('takes the photo’s marker line out with it, and puts one back on Undo', async () => {
		notesStore.notes = [note()];
		const { getByRole, queryByRole, container } = openEditor();
		const lines = () => lineTexts(container);
		const toggle = queryByRole('button', { name: 'Show previews' });
		if (toggle) await fireEvent.click(toggle);
		expect(lines()).toEqual(['![shot.png](photo:shot)', 'Sunscreen']);

		await fireEvent.click(getByRole('button', { name: 'Remove photo' }));
		await tick();
		expect(lines()).toEqual(['Sunscreen']);
		expect(notesStore.notes[0].body).toBe('Sunscreen');

		actionUndo.undo();
		await tick();
		await tick();
		expect(notesStore.notes[0].images?.map((image) => image.id)).toEqual(['shot']);
		expect(lines()).toEqual(['![shot.png](photo:shot)', 'Sunscreen']);
		expect(notesStore.notes[0].body).toBe('![shot.png](photo:shot)\nSunscreen');

		actionUndo.redo();
		await tick();
		expect(lines()).toEqual(['Sunscreen']);
		expect(notesStore.notes[0].images).toEqual([]);
	});

	it('refuses a file too large to sync, with a message, and keeps the rest', async () => {
		notesStore.notes = [note({ body: 'Sunscreen', images: [] })];
		const { container, queryByRole } = openEditor();
		const big = new File([new Uint8Array(9 * 1024 * 1024)], 'clip.mp4', { type: 'video/mp4' });
		const small = new File([new Uint8Array(16)], 'notes.txt', { type: 'text/plain' });
		const event = pasteEvent([big, small]);
		container.querySelector('[data-body-editor]')!.dispatchEvent(event);
		// Waited for, not slept on: the small file's read takes longer on a busy machine.
		await vi.waitFor(() => {
			expect(container.textContent).toMatch(
				/clip\.mp4 is 9(\.0)? MB; a file over 8(\.0)? MB cannot sync, so it was not added\./
			);
			expect(queryByRole('button', { name: 'Open notes.txt' })).toBeTruthy();
		});
		expect(queryByRole('button', { name: 'Open clip.mp4' })).toBeNull();
	});
});
