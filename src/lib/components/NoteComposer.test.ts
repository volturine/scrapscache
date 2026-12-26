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
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((resolvePromise, rejectPromise) => {
		resolve = resolvePromise;
		reject = rejectPromise;
	});
	return { promise, resolve, reject };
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
	// The bar saves 800 ms after the last key; only that timer is faked, so the save itself runs.
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	try {
		box.value = text;
		await fireEvent.input(box);
		await vi.advanceTimersByTimeAsync(900);
	} finally {
		vi.useRealTimers();
	}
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

	it('hands the note to the editor with what was typed and keeps it out of the feed until closed', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		await typeTitle('Plan');
		const box = titleBox();
		box.focus();
		box.setSelectionRange(2, 2);
		await fireEvent.click(screen.getByRole('button', { name: 'Open in the editor' }));
		expect(openNote).toHaveBeenCalledWith(notesStore.notes[0].id);
		expect(composerStore.draftId).toBe(notesStore.notes[0].id);
		expect(notesStore.activeNotes).toHaveLength(0);
		expect(composerStore.takeHandOffCaret()).toEqual({ field: 'title', start: 2, end: 2 });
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
		await waitFor(() =>
			expect(notesStore.notes[0]?.images?.map((file) => file.name)).toEqual(['tasks.txt'])
		);
		expect(notesStore.notes).toHaveLength(1);
		expect(composerStore.draftId).toBe(notesStore.notes[0].id);
	});

	it('closes immediately on Done without waiting on a slow photo import, then appends the photo in the background (F8)', async () => {
		const pending = deferred<NoteImage>();
		imageConversion.fileToNoteImage.mockReturnValueOnce(pending.promise);
		render(NoteComposer);
		await fireEvent.click(prompt());
		const shot = new File(['png'], 'slow.png', { type: 'image/png' });
		titleBox().dispatchEvent(clipboardEvent([shot]));
		await fireEvent.click(await screen.findByRole('button', { name: /^Compressed/ }));

		// Done closes the composer right away (nothing blocks on slow photo conversion).
		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		expect(prompt()).toBeTruthy();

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
		await waitFor(() => {
			expect(notesStore.notes).toHaveLength(1);
			expect(notesStore.notes[0].images?.map((attachment) => attachment.id)).toEqual([
				'slow-photo'
			]);
			expect(composerStore.draftId).toBeNull();
		});
	});

	it('discards a blank draft in the background if its only pending import fails after Done (F8)', async () => {
		const pending = deferred<NoteImage>();
		imageConversion.fileToNoteImage.mockReturnValueOnce(pending.promise);
		render(NoteComposer);
		await fireEvent.click(prompt());
		const shot = new File(['png'], 'broken.png', { type: 'image/png' });
		titleBox().dispatchEvent(clipboardEvent([shot]));
		await fireEvent.click(await screen.findByRole('button', { name: /^Compressed/ }));

		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		expect(prompt()).toBeTruthy();

		pending.reject(new Error('decode failed'));
		await waitFor(() => {
			expect(notesStore.notes).toHaveLength(0);
			expect(composerStore.draftId).toBeNull();
		});
	});

	it('opens with a file handed over from a paste on the feed', async () => {
		render(NoteComposer);
		expect(
			composerStore.open({ files: [new File(['todo'], 'tasks.txt', { type: 'text/plain' })] })
		).toBe(true);
		await waitFor(() =>
			expect(notesStore.notes[0]?.images?.map((file) => file.name)).toEqual(['tasks.txt'])
		);
		expect(notesStore.notes).toHaveLength(1);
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

	it('commits continuous typing within 2.5 s and flushes synchronously on pagehide (L1/C1)', async () => {
		vi.useFakeTimers();
		try {
			render(NoteComposer);
			await fireEvent.click(prompt());
			const box = titleBox();
			for (let i = 1; i <= 5; i += 1) {
				box.value = `Step ${i}`;
				await fireEvent.input(box);
				vi.advanceTimersByTime(600);
			}
			// 3000 ms elapsed without an 800 ms pause: max-wait must have committed.
			expect(notesStore.notes).toHaveLength(1);
			expect(notesStore.notes[0].title).toBe('Step 5');

			// Immediate edit followed by pagehide flushes synchronously before mirror.
			box.value = 'Before hide';
			await fireEvent.input(box);
			window.dispatchEvent(new Event('pagehide'));
			expect(notesStore.notes[0].title).toBe('Before hide');
		} finally {
			vi.useRealTimers();
		}
	});

	it('adopts an untouched remote title rename and does not overwrite it on Done (L3)', async () => {
		render(NoteComposer);
		await fireEvent.click(prompt());
		await typeTitle('Original');
		const id = notesStore.notes[0].id;

		// Simulate another device renaming the note while the composer stays open.
		notesStore.updateNote(id, { title: 'Renamed elsewhere' });
		await tick();
		expect(titleBox().value).toBe('Renamed elsewhere');

		// Closing without touching the title keeps the remote rename.
		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		await waitFor(() => expect(composerStore.draftId).toBeNull());
		expect(notesStore.notes.find((n) => n.id === id)?.title).toBe('Renamed elsewhere');
	});

	it('closes on a feed tap and swallows the click, while ignoring inside drags, keyboard clicks, reminder alerts, and navigation chrome (C8/F3)', async () => {
		const main = document.createElement('main');
		const feedCard = document.createElement('button');
		const feedCardClick = vi.fn();
		feedCard.addEventListener('click', feedCardClick);
		const navBtn = document.createElement('button');
		const navClick = vi.fn();
		navBtn.addEventListener('click', navClick);
		const header = document.createElement('header');
		header.append(navBtn);
		const alertHost = document.createElement('div');
		alertHost.setAttribute('data-app-float', '');
		const alertBtn = document.createElement('button');
		alertBtn.setAttribute('role', 'alert');
		const alertClick = vi.fn();
		alertBtn.addEventListener('click', alertClick);
		alertHost.append(alertBtn);
		main.append(feedCard);
		document.body.append(header, main, alertHost);
		try {
			render(NoteComposer, { target: header });
			await fireEvent.click(prompt());
			await typeTitle('Draft');

			// Text-selection drag starting inside composer and ending outside keeps it open.
			titleBox().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
			feedCard.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
			document.body.dispatchEvent(
				new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
			);
			await tick();
			await Promise.resolve();
			expect(titleBox()).toBeTruthy();

			// Keyboard activation (detail === 0) on a focused control is never swallowed.
			feedCard.dispatchEvent(
				new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
			);
			await tick();
			expect(feedCardClick).toHaveBeenCalledTimes(1);
			expect(titleBox()).toBeTruthy();

			// Tapping a ReminderAlert neither closes the composer nor is swallowed.
			alertBtn.dispatchEvent(
				new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, clientX: 5, clientY: 5 })
			);
			alertBtn.dispatchEvent(
				new MouseEvent('click', {
					bubbles: true,
					cancelable: true,
					detail: 1,
					clientX: 5,
					clientY: 5
				})
			);
			await tick();
			expect(alertClick).toHaveBeenCalledTimes(1);
			expect(titleBox()).toBeTruthy();

			// Tapping navigation chrome acts on the first tap and is not swallowed.
			navBtn.dispatchEvent(
				new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, clientX: 5, clientY: 5 })
			);
			navBtn.dispatchEvent(
				new MouseEvent('click', {
					bubbles: true,
					cancelable: true,
					detail: 1,
					clientX: 5,
					clientY: 5
				})
			);
			await tick();
			expect(navClick).toHaveBeenCalledTimes(1);
			expect(titleBox()).toBeTruthy();

			// Feed tap closes composer and swallows the click on the card underneath.
			feedCard.dispatchEvent(
				new PointerEvent('pointerdown', { bubbles: true, pointerId: 4, clientX: 10, clientY: 10 })
			);
			feedCard.dispatchEvent(
				new PointerEvent('pointerup', { bubbles: true, pointerId: 4, clientX: 10, clientY: 10 })
			);
			feedCard.dispatchEvent(
				new MouseEvent('click', {
					bubbles: true,
					cancelable: true,
					detail: 1,
					clientX: 10,
					clientY: 10
				})
			);
			await waitFor(() => expect(prompt()).toBeTruthy());
			expect(feedCardClick).toHaveBeenCalledTimes(1);
		} finally {
			header.remove();
			main.remove();
			alertHost.remove();
		}
	});

	it('discards an untouched Reminders-view draft even after picking a colour (C15)', async () => {
		render(NoteComposer, { props: { reminderDay: '2030-01-07' } });
		await fireEvent.click(prompt());
		await fireEvent.click(screen.getByRole('button', { name: 'Color' }));
		const blue = await screen.findByRole('radio', { name: 'Set color blue' });
		await fireEvent.click(blue);
		expect(notesStore.notes).toHaveLength(1);

		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		await waitFor(() => {
			expect(prompt()).toBeTruthy();
			expect(notesStore.notes).toHaveLength(0);
			expect(composerStore.draftId).toBeNull();
		});
	});

	it('syncs debounced body text before ensureNote creates the note on Labels tap (F5)', async () => {
		notesStore.labels = [{ id: 'work', name: 'Work', createdAt: 1, updatedAt: 1 }];
		const { container } = render(NoteComposer);
		await fireEvent.click(prompt());
		const body = screen.getByRole('textbox', { name: 'Note body' });
		const lineText = container.querySelector('[data-body-editor] [data-line-text]') as HTMLElement;
		lineText.textContent = 'Typed quickly';
		await fireEvent.input(body);

		// Tap Labels immediately (well inside BodyEditor's 300ms debounce window).
		await fireEvent.click(screen.getByRole('button', { name: 'Labels' }));
		expect(notesStore.notes).toHaveLength(1);
		expect(notesStore.notes[0].body).toBe('Typed quickly');

		// Close the Labels dialog, then finish the composer.
		const dialog = await screen.findByRole('dialog');
		const dialogDone = Array.from(dialog.querySelectorAll('button')).find(
			(btn) => btn.textContent?.trim() === 'Done'
		)!;
		await fireEvent.click(dialogDone);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

		await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
		await waitFor(() => expect(prompt()).toBeTruthy());
		expect(notesStore.notes).toHaveLength(1);
		expect(notesStore.notes[0].body).toBe('Typed quickly');
	});

	it('undoes a pasted markdown heading in the composer body, clearing both title and body (F16)', async () => {
		const { container } = render(NoteComposer);
		await fireEvent.click(prompt());
		const body = screen.getByRole('textbox', { name: 'Note body' });
		body.focus();
		body.dispatchEvent(clipboardEvent([], '# Trip\nPacking list'));
		await waitFor(() => expect(titleBox().value).toBe('Trip'));
		await waitFor(() =>
			expect(
				[...container.querySelectorAll('[data-body-editor] [data-line-text]')].map((el) =>
					(el.textContent ?? '').replaceAll('\u200b', '')
				)
			).toEqual(['Packing list'])
		);

		await fireEvent.keyDown(body, { key: 'z', ctrlKey: true });
		await waitFor(() => expect(titleBox().value).toBe(''));
		expect(
			[...container.querySelectorAll('[data-body-editor] [data-line-text]')].map((el) =>
				(el.textContent ?? '').replaceAll('\u200b', '')
			)
		).toEqual(['']);
	});

	it('does not leave a commit timer armed after unmounting mid-edit (F17)', async () => {
		vi.useFakeTimers();
		try {
			const { container, unmount } = render(NoteComposer);
			await fireEvent.click(prompt());
			const body = screen.getByRole('textbox', { name: 'Note body' });
			const lineText = container.querySelector(
				'[data-body-editor] [data-line-text]'
			) as HTMLElement;
			lineText.textContent = 'Saved on unmount';
			await fireEvent.input(body);

			const updateSpy = vi.spyOn(notesStore, 'updateNote');
			unmount();
			const callsAtUnmount = updateSpy.mock.calls.length;
			vi.advanceTimersByTime(3000);
			expect(updateSpy.mock.calls.length).toBe(callsAtUnmount);
		} finally {
			vi.useRealTimers();
		}
	});

	it('remembers the body caret across selectionchange/blur and falls back to unknown (end-of-body) when never recorded (F19)', async () => {
		const { container } = render(NoteComposer);
		expect(composerStore.open({ body: 'First line\nSecond line' })).toBe(true);
		await tick();

		// Remembered case: place selection on line 1 offset 6, fire selectionchange, then blur before clicking Open in the editor.
		const secondText = container.querySelectorAll('[data-body-editor] [data-line-text]')[1]
			?.firstChild as Text;
		const selection = window.getSelection()!;
		selection.collapse(secondText, 6);
		document.dispatchEvent(new Event('selectionchange'));
		selection.removeAllRanges();
		(document.activeElement as HTMLElement | null)?.blur?.();

		await fireEvent.click(screen.getByRole('button', { name: 'Open in the editor' }));
		expect(composerStore.takeHandOffCaret()).toEqual({ field: 'body', line: 1, offset: 6 });

		// Unknown case: open with photo note (nothing focused, no selectionchange), then Open in the editor.
		await fireEvent.click(screen.getByRole('button', { name: 'New photo note' }));
		await tick();
		selection.removeAllRanges();
		(document.activeElement as HTMLElement | null)?.blur?.();
		await fireEvent.click(screen.getByRole('button', { name: 'Open in the editor' }));
		expect(composerStore.takeHandOffCaret()).toEqual({ field: 'body', line: null, offset: null });
	});

	it('focuses New checklist synchronously and anchors New photo note to its button rect (C23)', async () => {
		render(NoteComposer);
		const checklistBtn = screen.getByRole('button', { name: 'New checklist' });
		checklistBtn.click();
		// Synchronous focus inside the same gesture (no tick or rAF wait).
		const body = screen.getByRole('textbox', { name: 'Note body' });
		expect(body.contains(document.activeElement)).toBe(true);
		await fireEvent.keyDown(bar(), { key: 'Escape' });
		await waitFor(() => expect(prompt()).toBeTruthy());

		const photoBtn = screen.getByRole('button', { name: 'New photo note' });
		photoBtn.getBoundingClientRect = () =>
			({
				left: 280,
				top: 64,
				width: 36,
				height: 36,
				right: 316,
				bottom: 100,
				x: 280,
				y: 64,
				toJSON: () => ({})
			}) as DOMRect;
		photoBtn.click();
		const input = document.querySelector<HTMLInputElement>('input[type="file"]');
		expect(input?.style.left).toBe('280px');
		expect(input?.style.top).toBe('64px');
	});

	it('keeps copied note photos when opened with seed.images (L19)', async () => {
		render(NoteComposer);
		expect(
			composerStore.open({ title: 'Album', body: '![shot.png](photo:shot)', images: [photo()] })
		).toBe(true);
		expect(notesStore.notes).toHaveLength(1);
		expect(notesStore.notes[0].images?.map((img) => img.id)).toEqual(['shot']);
	});
});
