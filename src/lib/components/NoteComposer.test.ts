import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteImage } from '#lib/types.js';
import { noteToClipboardHtml } from '#lib/noteClipboard.js';
import { createSyncIdentity } from '#lib/syncPairing.js';
import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
import { composerStore } from '#lib/stores/composer.svelte.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import NoteComposer from './NoteComposer.svelte';

const openNote = vi.fn();
vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({ startNewNote: vi.fn(), openNote, closeNote: vi.fn() })
}));

const imageConversion = vi.hoisted(() => ({ fileToNoteImage: vi.fn() }));
vi.mock('#lib/noteImages.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/noteImages.js')>()),
	fileToNoteImage: imageConversion.fileToNoteImage
}));

const prompt = () => screen.getByRole('button', { name: /^Take a note/ });
const titleBox = () => screen.getByPlaceholderText('Title', { exact: true }) as HTMLTextAreaElement;

function clipboardEvent(files: File[], text = ''): ClipboardEvent {
	const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
	Object.defineProperty(event, 'clipboardData', {
		value: {
			files,
			items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
			types: files.length > 0 ? ['Files'] : ['text/plain'],
			getData: (format: string) => (format === 'text/plain' ? text : '')
		}
	});
	return event;
}

/** What "Copy note" leaves on the clipboard, pasted. */
function copiedNotePaste(note: { title: string; body: string }): ClipboardEvent {
	const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
	const html = noteToClipboardHtml(note, []);
	Object.defineProperty(event, 'clipboardData', {
		value: {
			files: [],
			items: [],
			types: ['text/html'],
			getData: (format: string) => (format === 'text/html' ? html : '')
		}
	});
	return event;
}

function fileDragEvent(type: string, files: File[]): DragEvent {
	const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
	Object.defineProperty(event, 'dataTransfer', {
		value: { files, types: ['Files'], dropEffect: 'none' }
	});
	return event;
}

const bar = () => document.querySelector('[data-note-composer]') as HTMLElement;

let conversionSequence = 0;

function convertedFile(file: File): NoteImage {
	const isPhoto = file.type.startsWith('image/');
	const mime = isPhoto ? 'image/webp' : file.type || 'application/octet-stream';
	const dataUrl = isPhoto ? 'data:image/webp;base64,YWJj' : 'data:text/plain;base64,dG9kbw==';
	conversionSequence += 1;
	return {
		id: `converted-${conversionSequence}`,
		mime,
		dataUrl,
		...(isPhoto ? { thumbUrl: dataUrl } : {}),
		name: file.name,
		createdAt: 1,
		contentHash: `${file.type}:${file.name}`,
		byteSize: file.size
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

function photo(): NoteImage {
	const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
	return {
		id: 'shot',
		mime: 'image/png',
		dataUrl,
		thumbUrl: dataUrl,
		name: 'shot.png',
		createdAt: 1
	};
}

async function typeTitle(text: string) {
	const box = titleBox();
	box.value = text;
	await fireEvent.input(box);
	// The bar saves 800 ms after the last key.
	await new Promise((done) => setTimeout(done, 900));
}

describe('NoteComposer', () => {
	beforeEach(() => {
		conversionSequence = 0;
		imageConversion.fileToNoteImage.mockReset();
		imageConversion.fileToNoteImage.mockImplementation(async (file: File) => convertedFile(file));
		localStorage.clear();
		actionUndo.clear();
		const account = createSyncIdentity();
		const profile = { id: 'composer', name: 'Composer', syncKey: account.syncKey, createdAt: 1 };
		syncStore.profiles = [profile];
		syncStore.activateProfile(profile);
		notesStore.notes = [];
		notesStore.labels = [];
	});

	afterEach(() => {
		syncScheduler.reset();
		syncStore.account = null;
		syncStore.profiles = [];
		notesStore.notes = [];
		composerStore.draftId = null;
		actionUndo.clear();
		openNote.mockClear();
	});

	it('opens from the bar with the cursor in the title and writes the note once something is typed', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		await tick();
		expect(document.activeElement).toBe(titleBox());
		expect(screen.getByRole('textbox', { name: 'Note body' })).toBeTruthy();
		// A blank bar is not a note yet.
		expect(notesStore.notes).toHaveLength(0);

		await typeTitle('Milk');
		expect(notesStore.notes).toHaveLength(1);
		expect(notesStore.notes[0].title).toBe('Milk');
		// The feed leaves the note out while it is being written.
		expect(composerStore.draftId).toBe(notesStore.notes[0].id);
		expect(notesStore.activeNotes).toHaveLength(0);

		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		await waitFor(() => expect(composerStore.draftId).toBeNull());
		expect(notesStore.activeNotes.map((note) => note.title)).toEqual(['Milk']);
		expect(prompt()).toBeTruthy();
	});

	it('makes no note of blank space, and drops a note emptied again on Escape', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		await typeTitle('   ');
		expect(notesStore.notes).toHaveLength(0);
		await typeTitle('Milk');
		expect(notesStore.notes).toHaveLength(1);
		await typeTitle('');
		await fireEvent.keyDown(screen.getByRole('region', { name: 'New note' }), { key: 'Escape' });
		// The note goes before discardIfEmpty settles, and the draft is let go after it.
		await waitFor(() => {
			expect(notesStore.notes).toHaveLength(0);
			expect(composerStore.draftId).toBeNull();
		});
	});

	it('asks the picker for photos alone from the photo note button, and leaves the keyboard down', async () => {
		render(NoteComposer);
		await fireEvent.click(screen.getByRole('button', { name: 'New photo note' }));
		await tick();
		await tick();
		const input = document.querySelector<HTMLInputElement>('input[type="file"]');
		expect(input?.accept).toBe('image/*');
		expect(input?.multiple).toBe(true);
		expect(document.activeElement).not.toBe(titleBox());
	});

	it('starts a checklist from its button, and leaves nothing behind when it stays empty', async () => {
		const { container } = render(NoteComposer);
		await fireEvent.click(screen.getByRole('button', { name: 'New checklist' }));
		await tick();
		expect(container.querySelector('[data-checklist-toggle]')).toBeTruthy();
		const body = screen.getByRole('textbox', { name: 'Note body' });
		await waitFor(() => expect(body.contains(document.activeElement)).toBe(true));
		expect(notesStore.notes).toHaveLength(0);
		await fireEvent.keyDown(screen.getByRole('region', { name: 'New note' }), { key: 'Escape' });
		await waitFor(() => expect(prompt()).toBeTruthy());
		expect(notesStore.notes).toHaveLength(0);
	});

	it('keeps the cursor in the body when asked to open while already open', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		await tick();
		const body = screen.getByRole('textbox', { name: 'Note body' });
		await fireEvent.keyDown(titleBox(), { key: 'Enter' });
		await waitFor(() => expect(body.contains(document.activeElement)).toBe(true));
		expect(composerStore.open()).toBe(true);
		await tick();
		await tick();
		expect(body.contains(document.activeElement)).toBe(true);
	});

	it('keeps the caret mid-word in the title when asked to open while already open', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		await tick();
		await typeTitle('Shoping');
		const box = titleBox();
		box.focus();
		box.setSelectionRange(4, 4);
		expect(composerStore.open()).toBe(true);
		// Long enough for the body's own focus, which waits for its first paint.
		await new Promise((done) => setTimeout(done, 100));
		expect(document.activeElement).toBe(box);
		expect(box.selectionStart).toBe(4);
	});

	it('hands the note to the editor with what was typed', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		await typeTitle('Plan');
		await fireEvent.click(screen.getByRole('button', { name: 'Open in the editor' }));
		expect(openNote).toHaveBeenCalledWith(notesStore.notes[0].id);
		expect(composerStore.draftId).toBeNull();
		expect(notesStore.activeNotes).toHaveLength(1);
	});

	it('takes pasted text as a note at once, with the view’s label and reminder', async () => {
		notesStore.labels = [{ id: 'work', name: 'Work', createdAt: 1, updatedAt: 1 }];
		render(NoteComposer, { props: { labels: ['work'], reminderDay: '2030-01-07' } });
		expect(composerStore.open({ body: 'pasted text' })).toBe(true);
		await tick();
		expect(notesStore.notes).toHaveLength(1);
		expect(notesStore.notes[0]).toMatchObject({ body: 'pasted text', labels: ['work'] });
		expect(new Date(notesStore.notes[0].reminder as number).getFullYear()).toBe(2030);
		expect(screen.getByRole('button', { name: 'Edit reminder' })).toBeTruthy();
	});

	it('opens labels on a blank bar by writing the note first', async () => {
		notesStore.labels = [{ id: 'work', name: 'Work', createdAt: 1, updatedAt: 1 }];
		render(NoteComposer);
		await fireEvent.click(prompt());
		await fireEvent.click(screen.getByRole('button', { name: 'Labels' }));
		expect(screen.queryByText('Save the note first to add labels')).toBeNull();
		expect(notesStore.notes).toHaveLength(1);
		expect(composerStore.draftId).toBe(notesStore.notes[0].id);
		expect(await screen.findByRole('dialog')).toBeTruthy();
	});

	it('adds a paste to an open bar instead of dropping it', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		await typeTitle('Shopping');
		expect(composerStore.open({ body: 'eggs' })).toBe(true);
		expect(composerStore.open({ title: 'retro' })).toBe(true);
		await tick();
		expect(notesStore.notes).toHaveLength(1);
		expect(notesStore.notes[0]).toMatchObject({ title: 'Shopping', body: 'eggs\nretro' });
	});

	it('keeps a photo marker and body text in sync with store undo and redo while open', async () => {
		actionUndo.clear();
		const { container } = render(NoteComposer);
		const bodyBefore = 'Before\n![shot.png](photo:shot)\nAfter';
		expect(composerStore.open({ body: bodyBefore })).toBe(true);
		await tick();
		const noteId = composerStore.draftId!;
		notesStore.updateNote(noteId, { images: [photo()] });
		const lines = () =>
			[...container.querySelectorAll('[data-body-editor] [data-line-text]')].map((line) =>
				(line.textContent ?? '').replaceAll('\u200b', '')
			);

		await waitFor(() => expect(lines()).toEqual(['Before', '![shot.png](photo:shot)', 'After']));
		await waitFor(() => expect(screen.getByRole('button', { name: 'Show previews' })).toBeTruthy());
		await fireEvent.click(screen.getByRole('button', { name: 'Show previews' }));
		await waitFor(() => expect(screen.getByRole('button', { name: 'Open shot.png' })).toBeTruthy());

		await fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
		await waitFor(() => {
			expect(notesStore.notes.find((note) => note.id === noteId)?.body).toBe('Before\nAfter');
			expect(lines()).toEqual(['Before', 'After']);
		});
		actionUndo.undo();
		await waitFor(() => {
			expect(notesStore.notes.find((note) => note.id === noteId)?.body).toBe(bodyBefore);
			expect(lines()).toEqual(['Before', '![shot.png](photo:shot)', 'After']);
			expect(screen.getByRole('button', { name: 'Open shot.png' })).toBeTruthy();
		});
		actionUndo.redo();
		await waitFor(() => {
			expect(notesStore.notes.find((note) => note.id === noteId)?.body).toBe('Before\nAfter');
			expect(lines()).toEqual(['Before', 'After']);
			expect(screen.queryByRole('button', { name: 'Open shot.png' })).toBeNull();
		});
	});

	it('asks for photo quality when an image is pasted into the title or the body', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		const shot = new File(['png'], 'screenshot.png', { type: 'image/png' });
		for (const target of [titleBox(), document.querySelector('[data-body-editor]')!]) {
			const paste = clipboardEvent([shot]);
			target.dispatchEvent(paste);
			expect(paste.defaultPrevented).toBe(true);
			expect(await screen.findByText('Photo quality')).toBeTruthy();
			await fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
		}
	});

	it('writes the note when a pasted file attaches to a blank bar', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		titleBox().dispatchEvent(
			clipboardEvent([new File(['todo'], 'tasks.txt', { type: 'text/plain' })])
		);
		await waitFor(() => expect(notesStore.notes).toHaveLength(1));
		expect(notesStore.notes[0].images?.map((file) => file.name)).toEqual(['tasks.txt']);
		expect(composerStore.draftId).toBe(notesStore.notes[0].id);
	});

	it('finishes an accepted photo import before Done closes the composer', async () => {
		const pending = deferred<NoteImage>();
		imageConversion.fileToNoteImage.mockReturnValueOnce(pending.promise);
		render(NoteComposer);
		await fireEvent.click(prompt());
		const shot = new File(['png'], 'slow.png', { type: 'image/png' });
		titleBox().dispatchEvent(clipboardEvent([shot]));
		await fireEvent.click(await screen.findByRole('button', { name: /^Compressed/ }));

		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
		expect(notesStore.notes).toHaveLength(0);

		pending.resolve({
			id: 'slow-photo',
			mime: 'image/webp',
			dataUrl: 'data:image/webp;base64,YWJj',
			thumbUrl: 'data:image/webp;base64,YWJj',
			name: 'slow.webp',
			createdAt: 1,
			contentHash: 'slow-photo-hash',
			byteSize: 3
		});
		await waitFor(() => expect(prompt()).toBeTruthy());
		expect(notesStore.notes).toHaveLength(1);
		expect(notesStore.notes[0].images?.map((attachment) => attachment.id)).toEqual(['slow-photo']);
		expect(composerStore.draftId).toBeNull();
	});

	it('opens with a file handed over from a paste on the feed', async () => {
		render(NoteComposer);
		expect(
			composerStore.open({ files: [new File(['todo'], 'tasks.txt', { type: 'text/plain' })] })
		).toBe(true);
		await waitFor(() => expect(notesStore.notes).toHaveLength(1));
		expect(notesStore.notes[0].images?.map((file) => file.name)).toEqual(['tasks.txt']);
	});

	it('attaches files dropped on the closed bar, with the drop hint while dragging', async () => {
		render(NoteComposer);
		const file = new File(['todo'], 'tasks.txt', { type: 'text/plain' });
		bar().dispatchEvent(fileDragEvent('dragenter', [file]));
		await tick();
		expect(document.querySelector('[data-file-drop-hint]')?.textContent).toContain(
			'Drop to attach'
		);
		const drop = fileDragEvent('drop', [file]);
		bar().dispatchEvent(drop);
		expect(drop.defaultPrevented).toBe(true);
		await waitFor(() => expect(notesStore.notes).toHaveLength(1));
		expect(document.querySelector('[data-file-drop-hint]')).toBeNull();
		expect(titleBox()).toBeTruthy();
	});

	it('lifts a markdown heading pasted on a blank bar into the title', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		titleBox().dispatchEvent(clipboardEvent([], '# Trip\npacking list'));
		await waitFor(() => expect(titleBox().value).toBe('Trip'));
		await waitFor(() => {
			const lines = Array.from(document.querySelectorAll('[data-line-text]'));
			expect(lines.map((line) => line.textContent)).toEqual(['packing list']);
		});
	});

	it('grows the title with its text', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		const box = titleBox();
		Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 72 });
		await fireEvent.input(box, { target: { value: 'A very long wrapped title' } });
		expect(box.style.height).toBe('72px');
		expect(box.className).toContain('wb_break-word');
		expect(box.className).toContain('resize_none');
	});

	it('grows the title when a pasted heading fills it', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		const box = titleBox();
		// As tall as what the field holds when it is measured: one line, or three once
		// the heading is in it.
		Object.defineProperty(box, 'scrollHeight', {
			configurable: true,
			get: () => (box.value.length > 20 ? 72 : 32)
		});
		// The field is measured once more on the frame after it opens; the paste comes later.
		await new Promise((done) => requestAnimationFrame(done));
		box.dispatchEvent(clipboardEvent([], '# A heading long enough to wrap\npacking list'));
		await waitFor(() => expect(box.value).toBe('A heading long enough to wrap'));
		expect(box.style.height).toBe('72px');
	});

	it('keeps the title one line: Shift+Enter goes to the body like Enter', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		await tick();
		const shiftEnter = new KeyboardEvent('keydown', {
			key: 'Enter',
			shiftKey: true,
			cancelable: true,
			bubbles: true
		});
		titleBox().dispatchEvent(shiftEnter);
		expect(shiftEnter.defaultPrevented).toBe(true);
		const body = screen.getByRole('textbox', { name: 'Note body' });
		await waitFor(() => expect(body.contains(document.activeElement)).toBe(true));
	});

	it('turns line breaks typed or pasted into the title into spaces', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		await fireEvent.input(titleBox(), {
			target: { value: 'Line One\nLine Two\r\nLine Three' }
		});
		expect(titleBox().value).toBe('Line One Line Two Line Three');
		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		await waitFor(() => expect(composerStore.draftId).toBeNull());
		expect(notesStore.notes.map((note) => note.title)).toEqual(['Line One Line Two Line Three']);
	});

	it('leaves the caret right after text pasted into the title with a blank line in it', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		const box = titleBox();
		const pasted = 'socks\n\nmaps';
		box.value = `Trip: ${pasted} today`;
		box.setSelectionRange('Trip: '.length + pasted.length, 'Trip: '.length + pasted.length);
		await fireEvent.input(box);
		expect(box.value).toBe('Trip: socks maps today');
		expect(box.selectionStart).toBe('Trip: socks maps'.length);
		expect(box.selectionEnd).toBe('Trip: socks maps'.length);
	});

	it('puts a copied note pasted into the title on its one line', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		await typeTitle('Trip: ');
		const box = titleBox();
		box.setSelectionRange(box.value.length, box.value.length);
		box.dispatchEvent(copiedNotePaste({ title: 'Packing', body: 'socks\n\nmaps' }));
		await waitFor(() => expect(box.value).toBe('Trip: # Packing socks maps'));
		expect(box.selectionStart).toBe(box.value.length);
	});
});
