import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { noteToClipboardHtml } from '#lib/noteClipboard.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import NoteEditor from './NoteEditor.svelte';
import NoteCard from './NoteCard.svelte';
import KanbanCard from './KanbanCard.svelte';

function note(partial: Partial<Note> = {}): Note {
	return {
		id: 'note-1',
		title: 'A long title that wraps nicely in the interface',
		body: 'Note body content',
		color: 'green',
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

beforeEach(() => {
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	notesStore.notes = [];
	notesStore.labels = [];
});

describe('Title wrapping and single-line preservation', () => {
	it('renders note title as a wrapping auto-resizing textarea in NoteEditor', async () => {
		notesStore.notes = [note({ title: 'A very long note title that wraps across multiple lines' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const titleElement = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		expect(titleElement).not.toBeNull();
		expect(titleElement.tagName).toBe('TEXTAREA');
		expect(titleElement.value).toBe('A very long note title that wraps across multiple lines');
		expect(titleElement.getAttribute('rows')).toBe('1');
		expect(titleElement.className).toContain('resize_none');
		expect(titleElement.className).toContain('wb_break-word');
	});

	it('moves to note body on Enter and does not insert newlines on Enter or Shift+Enter', async () => {
		notesStore.notes = [note()];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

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

	it('replaces pasted or input newlines with spaces to keep title single-line', async () => {
		notesStore.notes = [note({ title: 'Initial' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const titleElement = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		expect(titleElement).not.toBeNull();

		await fireEvent.input(titleElement, { target: { value: 'Line One\nLine Two\r\nLine Three' } });
		expect(titleElement.value).toBe('Line One Line Two Line Three');
	});

	it('leaves the caret right after text pasted into the title with a blank line in it', async () => {
		notesStore.notes = [note({ title: 'Trip:  today' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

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
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const titleElement = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		titleElement.setSelectionRange(titleElement.value.length, titleElement.value.length);
		const html = noteToClipboardHtml({ title: 'Packing', body: 'socks\n\nmaps' }, []);
		const paste = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', {
			value: {
				files: [],
				items: [],
				types: ['text/html'],
				getData: (format: string) => (format === 'text/html' ? html : '')
			}
		});
		titleElement.dispatchEvent(paste);

		await waitFor(() => expect(titleElement.value).toBe('Trip: # Packing socks maps'));
		expect(titleElement.selectionStart).toBe(titleElement.value.length);
	});

	it('replaces a trailing emoticon with an emoji when space is typed in the title', async () => {
		notesStore.notes = [note({ title: 'Hello :)' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const titleElement = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		titleElement.value = 'Hello :) ';
		titleElement.setSelectionRange(titleElement.value.length, titleElement.value.length);
		await fireEvent.input(titleElement);

		expect(titleElement.value).toBe('Hello 🙂 ');
	});

	it('leaves an emoticon glued to a word alone in the title', async () => {
		notesStore.notes = [note({ title: 'Hello' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const titleElement = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		titleElement.value = 'smile:) ';
		titleElement.setSelectionRange(titleElement.value.length, titleElement.value.length);
		await fireEvent.input(titleElement);

		expect(titleElement.value).toBe('smile:) ');
	});

	it('auto-resizes textarea when content changes', async () => {
		notesStore.notes = [note({ title: 'Initial' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const titleElement = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		Object.defineProperty(titleElement, 'scrollHeight', {
			configurable: true,
			value: 72
		});

		await fireEvent.input(titleElement, { target: { value: 'A very long wrapped title' } });
		expect(titleElement.style.height).toBe('72px');
	});

	it('grows the title when a pasted heading fills it', async () => {
		notesStore.notes = [note({ title: '', body: '' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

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
		const paste = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', {
			value: {
				getData: (format: string) =>
					format === 'text/plain' ? '# A heading long enough to wrap\npacking list' : ''
			}
		});
		titleElement.dispatchEvent(paste);

		await waitFor(() => expect(titleElement.value).toBe('A heading long enough to wrap'));
		expect(titleElement.style.height).toBe('72px');
	});

	it('renders NoteCard titles through the shared card title recipe', () => {
		const testNote = note({ title: 'VeryLongWordWithoutSpacesWrappingProperly' });
		const { container } = render(NoteCard, {
			props: { note: testNote, onOpen: () => {} }
		});

		const titleEl = container.querySelector('h3');
		expect(titleEl).not.toBeNull();
		expect(titleEl?.textContent?.trim()).toBe('VeryLongWordWithoutSpacesWrappingProperly');
		expect(titleEl?.className).toContain('scrapscache-card__title');
	});

	it('renders KanbanCard titles through the shared card title recipe', () => {
		const testNote = note({ title: 'Column Title Soft Wrapping' });
		const { container } = render(KanbanCard, {
			props: {
				note: testNote,
				columnId: 'col-1',
				index: 0,
				onOpen: () => {},
				onDrop: () => {}
			}
		});

		const titleEl = container.querySelector('h3');
		expect(titleEl).not.toBeNull();
		expect(titleEl?.textContent?.trim()).toBe('Column Title Soft Wrapping');
		expect(titleEl?.className).toContain('scrapscache-card__title');
	});
});
