import { fireEvent, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { Note } from '#lib/types.js';
import { noteToClipboardHtml } from '#lib/noteClipboard.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { testNote } from '../../tests/notes';
import { pasteEvent } from '../../tests/editorInput';
import { openEditor } from '../../tests/noteEditor';

function note(partial: Partial<Note> = {}): Note {
	return testNote({
		id: 'note-1',
		title: 'A long title that wraps nicely in the interface',
		body: 'Note body content',
		color: 'green',
		...partial
	});
}

afterEach(() => {
	notesStore.notes = [];
	notesStore.labels = [];
});

describe('Title wrapping and single-line preservation', () => {
	it('moves to note body on Enter and does not insert newlines on Enter or Shift+Enter', async () => {
		notesStore.notes = [note()];
		const { container } = openEditor();

		const titleElement = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		expect(titleElement).not.toBeNull();

		// Enter -> default prevented so newline is never inserted and focus moves to body
		const enterEvent = new KeyboardEvent('keydown', {
			key: 'Enter',
			cancelable: true,
			bubbles: true
		});
		titleElement.dispatchEvent(enterEvent);
		expect(enterEvent.defaultPrevented).toBe(true);

		// Shift+Enter -> also default prevented so title remains strictly single line
		const shiftEnterEvent = new KeyboardEvent('keydown', {
			key: 'Enter',
			shiftKey: true,
			cancelable: true,
			bubbles: true
		});
		titleElement.dispatchEvent(shiftEnterEvent);
		expect(shiftEnterEvent.defaultPrevented).toBe(true);
	});

	it('leaves the caret right after text pasted into the title with a blank line in it', async () => {
		notesStore.notes = [note({ title: 'Trip:  today' })];
		const { container } = openEditor();

		const titleElement = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		const pasted = 'socks\n\nmaps';
		titleElement.value = `Trip: ${pasted} today`;
		titleElement.setSelectionRange(
			'Trip: '.length + pasted.length,
			'Trip: '.length + pasted.length
		);
		await fireEvent.input(titleElement);

		expect(titleElement.value).toBe('Trip: socks maps today');
		expect(titleElement.selectionStart).toBe('Trip: socks maps'.length);
		expect(titleElement.selectionEnd).toBe('Trip: socks maps'.length);
	});

	it('puts a copied note pasted into the title on its one line', async () => {
		notesStore.notes = [note({ title: 'Trip: ' })];
		const { container } = openEditor();

		const titleElement = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		titleElement.setSelectionRange(titleElement.value.length, titleElement.value.length);
		const html = noteToClipboardHtml({ title: 'Packing', body: 'socks\n\nmaps' }, []);
		const paste = pasteEvent([], '', html);
		titleElement.dispatchEvent(paste);

		await waitFor(() => expect(titleElement.value).toBe('Trip: # Packing socks maps'));
		expect(titleElement.selectionStart).toBe(titleElement.value.length);
	});

	it('replaces a trailing emoticon with an emoji when space is typed in the title', async () => {
		notesStore.notes = [note({ title: 'Hello :)' })];
		const { container } = openEditor();

		const titleElement = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		titleElement.value = 'Hello :) ';
		titleElement.setSelectionRange(titleElement.value.length, titleElement.value.length);
		await fireEvent.input(titleElement);

		expect(titleElement.value).toBe('Hello 🙂 ');
	});

	it('grows the title when a pasted heading fills it', async () => {
		notesStore.notes = [note({ title: '', body: '' })];
		const { container } = openEditor();

		const titleElement = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		// As tall as what the field holds when it is measured: one line, or three once
		// the heading is in it.
		Object.defineProperty(titleElement, 'scrollHeight', {
			configurable: true,
			get: () => (titleElement.value.length > 20 ? 72 : 32)
		});
		// The field is measured once more on the frame after it opens; the paste comes later.
		await new Promise((done) => requestAnimationFrame(done));
		const paste = pasteEvent([], '# A heading long enough to wrap\npacking list');
		titleElement.dispatchEvent(paste);

		await waitFor(() => expect(titleElement.value).toBe('A heading long enough to wrap'));
		expect(titleElement.style.height).toBe('72px');
	});
});
