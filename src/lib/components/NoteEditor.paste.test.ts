import { fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note, NoteImage } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import * as idb from '#lib/db/idb.js';
import { getAllNotesMetadata } from '#lib/db/idb.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { noteToClipboardHtml } from '#lib/noteClipboard.js';
import { convertedFile } from '../../tests/convertedFile';
import NoteEditor from './NoteEditor.svelte';
import { testNote } from '../../tests/notes';
import { pasteEvent } from '../../tests/editorInput';
import { editorOverlay, openEditor } from '../../tests/noteEditor';

const imageConversion = vi.hoisted(() => ({ fileToNoteImage: vi.fn() }));
vi.mock('#lib/noteImages.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/noteImages.js')>()),
	fileToNoteImage: imageConversion.fileToNoteImage
}));

function note(partial: Partial<Note> = {}): Note {
	return testNote({ id: 'note-1', title: 'Groceries', body: 'Milk', color: 'green', ...partial });
}

beforeEach(() => {
	imageConversion.fileToNoteImage.mockReset();
	imageConversion.fileToNoteImage.mockImplementation(async (file: File) => convertedFile(file));
});

afterEach(() => {
	notesStore.notes = [];
	notesStore.labels = [];
});

describe('NoteEditor paste photo', () => {
	it('attaches directly when a non-photo file is pasted into NoteEditor', async () => {
		notesStore.notes = [note()];
		const { container } = openEditor();
		const overlay = editorOverlay(container);
		const file = new File(['todo list'], 'tasks.txt', { type: 'text/plain' });

		const paste = pasteEvent([file]);
		overlay.dispatchEvent(paste);
		expect(paste.defaultPrevented).toBe(true);

		await vi.waitFor(() => {
			expect(container.querySelector('[aria-label="Open tasks.txt"]')).not.toBeNull();
		});
	});

	it.each([false, true])('finishes a photo after unmount (new draft %s)', async (newDraft) => {
		const pending = Promise.withResolvers<NoteImage>();
		imageConversion.fileToNoteImage.mockReturnValueOnce(pending.promise);
		const onClose = vi.fn(() => unmount());
		let registeredClose: (() => Promise<void>) | undefined;
		const target = notesStore.createNote(newDraft ? {} : { title: 'Photo', body: 'Milk' });
		const { container, unmount } = render(NoteEditor, {
			props: {
				noteId: target.id,
				newDraft,
				onClose,
				registerClose: (close) => (registeredClose = close)
			}
		});
		const photo = new File(['slow'], 'slow.png', { type: 'image/png' });
		editorOverlay(container).dispatchEvent(pasteEvent([photo]));
		await fireEvent.click(await screen.findByRole('button', { name: /^Compressed/ }));
		await vi.waitFor(() => expect(imageConversion.fileToNoteImage).toHaveBeenCalledTimes(1));

		if (!registeredClose) throw new Error('Editor close was not registered');
		const closing = registeredClose();
		expect(onClose).toHaveBeenCalledOnce();
		expect(container.querySelector('[data-editor-overlay]')).toBeNull();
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
		await closing;

		expect(onClose).toHaveBeenCalledOnce();
		const stored = (await getAllNotesMetadata(syncStore.activeId)).find((n) => n.id === target.id);
		expect(stored?.images?.map((attachment) => attachment.name)).toEqual(['slow.webp']);
		expect(stored?.body).toBe(
			`${newDraft ? '' : 'Milk\n'}![slow.webp](photo:${stored?.images?.[0].id})\n`
		);
		expect(stored?.trashed).toBe(false);
	});

	it('keeps a queued import on the original note when another editor replaces it', async () => {
		const target = notesStore.createNote({ title: 'Source' });
		const other = notesStore.createNote({ title: 'Other' });
		const view = render(NoteEditor, { props: { noteId: target.id, onClose: vi.fn() } });
		const file = new File(['todo'], 'tasks.txt', { type: 'text/plain' });
		const pending = Promise.withResolvers<NoteImage>();
		imageConversion.fileToNoteImage.mockReturnValueOnce(pending.promise);
		editorOverlay(view.container).dispatchEvent(pasteEvent([file]));
		view.unmount();
		render(NoteEditor, { props: { noteId: other.id, onClose: vi.fn() } });
		notesStore.updateNote(target.id, { body: 'Changed while importing' });
		pending.resolve(convertedFile(file));
		await notesStore.waitForPendingProfileWrites();
		const stored = await getAllNotesMetadata(syncStore.activeId);
		expect(stored.find((n) => n.id === target.id)).toMatchObject({
			body: 'Changed while importing',
			images: [{ name: 'tasks.txt' }]
		});
		expect(stored.find((n) => n.id === other.id)?.images).toHaveLength(0);
	});

	it('intercepts paste and attaches photo when focused inside Title input', async () => {
		notesStore.notes = [note()];
		const { container } = openEditor();
		const titleInput = container.querySelector('[placeholder="Title"]') as HTMLElement;
		expect(titleInput).not.toBeNull();

		const photo = new File(['fake-png-content'], 'pic.webp', { type: 'image/webp' });
		const paste = pasteEvent([photo]);

		titleInput.dispatchEvent(paste);
		expect(paste.defaultPrevented).toBe(true);

		await vi.waitFor(() => {
			expect(document.querySelector('#photo-quality-title')?.textContent).toContain(
				'Photo quality'
			);
		});
	});

	it('lifts a pasted markdown heading into the title of an empty note', async () => {
		notesStore.notes = [note({ title: '', body: '' })];
		const { container } = openEditor();
		const bodyEditor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-editor-line]') as HTMLElement;
		const textNode = line.firstChild ?? line;
		const range = document.createRange();
		range.setStart(textNode, 0);
		range.setEnd(textNode, 0);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);

		const headingPaste = pasteEvent([], '# Trip\npacking list');
		bodyEditor.dispatchEvent(headingPaste);

		await vi.waitFor(() => {
			const titleInput = container.querySelector(
				'textarea[placeholder="Title"]'
			) as HTMLTextAreaElement;
			expect(titleInput.value).toBe('Trip');
		});
		const bodyLines = Array.from(container.querySelectorAll('[data-line-text]')).map(
			(el) => el.textContent
		);
		expect(bodyLines).toEqual(['packing list']);
	});

	it('keeps a markdown heading in the body of a note that already has content', async () => {
		notesStore.notes = [note()];
		const { container } = openEditor();
		const bodyEditor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-editor-line]') as HTMLElement;
		const textNode = line.firstChild ?? line;
		const range = document.createRange();
		range.setStart(textNode, 0);
		range.setEnd(textNode, 0);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);

		const headingPaste = pasteEvent([], '# Pasted heading');
		bodyEditor.dispatchEvent(headingPaste);
		await tick();

		const titleInput = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		expect(titleInput.value).toBe('Groceries');
		const bodyLines = Array.from(container.querySelectorAll('[data-line-text]')).map(
			(el) => el.textContent
		);
		expect(bodyLines).toEqual(['# Pasted headingMilk']);
	});

	it('lifts a pasted markdown heading into an empty note even without a caret in the body', async () => {
		// Editor just opened: focus/selection has not reached the body editor yet.
		notesStore.notes = [note({ title: '', body: '' })];
		const { container } = openEditor();
		const bodyEditor = container.querySelector('[data-body-editor]') as HTMLElement;
		expect(bodyEditor).not.toBeNull();

		const headingPaste = pasteEvent([], '# Trip\npacking list\nextra line');
		bodyEditor.dispatchEvent(headingPaste);

		await vi.waitFor(() => {
			const titleInput = container.querySelector(
				'textarea[placeholder="Title"]'
			) as HTMLTextAreaElement;
			expect(titleInput.value).toBe('Trip');
		});
		const bodyLines = Array.from(container.querySelectorAll('[data-line-text]')).map(
			(el) => el.textContent
		);
		expect(bodyLines).toEqual(['packing list', 'extra line']);
	});

	it('seeds an empty note with a paste that carries no heading when nothing is selected', async () => {
		notesStore.notes = [note({ title: '', body: '' })];
		const { container } = openEditor();
		const bodyEditor = container.querySelector('[data-body-editor]') as HTMLElement;

		const textPaste = pasteEvent([], 'plain text\nsecond line');
		bodyEditor.dispatchEvent(textPaste);
		await tick();

		const titleInput = container.querySelector(
			'textarea[placeholder="Title"]'
		) as HTMLTextAreaElement;
		expect(titleInput.value).toBe('');
		const bodyLines = Array.from(container.querySelectorAll('[data-line-text]')).map(
			(el) => el.textContent
		);
		expect(bodyLines).toEqual(['plain text', 'second line']);
	});

	it('ignores paste events originating from inside CanvasEditor', async () => {
		notesStore.notes = [note()];
		const { container } = openEditor();
		const overlay = editorOverlay(container);

		// Simulate a fake element inside .canvas-editor-shell
		const fakeShell = document.createElement('div');
		fakeShell.className = 'canvas-editor-shell';
		const canvasChild = document.createElement('div');
		fakeShell.appendChild(canvasChild);
		overlay.appendChild(fakeShell);

		const photo = new File(['bytes'], 'shot.png', { type: 'image/png' });
		const paste = pasteEvent([photo]);
		canvasChild.dispatchEvent(paste);

		await tick();
		expect(paste.defaultPrevented).toBe(false);
		expect(document.querySelector('#photo-quality-title')).toBeNull();
	});
});

it('adds a copied note below the text when it is pasted with no caret in the body', async () => {
	notesStore.notes = [note()];
	const { container } = openEditor();
	window.getSelection()!.removeAllRanges();
	const html = noteToClipboardHtml({ title: 'Packing', body: 'socks' }, []);
	const paste = pasteEvent([], '', html);
	editorOverlay(container).dispatchEvent(paste);
	expect(paste.defaultPrevented).toBe(true);
	await vi.waitFor(() =>
		expect(notesStore.notes.find(({ id }) => id === 'note-1')?.body).toBe('Milk\n# Packing\nsocks')
	);
});

describe('text with photo lines pasted in another note', () => {
	const DATA = 'data:image/webp;base64,YWJj';
	const photo = {
		id: 'beach',
		mime: 'image/webp',
		dataUrl: DATA,
		thumbUrl: DATA,
		name: 'beach.webp',
		createdAt: 1,
		contentHash: 'beach-hash'
	};

	it('brings a copy of the photo along, and leaves out the line of one that is not here', async () => {
		notesStore.notes = [
			note(),
			note({ id: 'note-2', title: 'Trip', body: '![beach.webp](photo:beach)', images: [photo] })
		];
		openEditor();
		const field = document.querySelector<HTMLElement>('[data-body-editor]')!;
		const line = document.querySelector('[data-editor-line]')!;
		window.getSelection()!.collapse(line.firstChild ?? line, 0);
		const paste = pasteEvent([], 'Sand\n![beach.webp](photo:beach)\n![gone.webp](photo:gone)\nSea');
		field.dispatchEvent(paste);
		expect(paste.defaultPrevented).toBe(true);

		const target = () => notesStore.notes.find((candidate) => candidate.id === 'note-1')!;
		await vi.waitFor(() => {
			expect(target().images).toHaveLength(1);
			expect(target().body).toContain('Sea');
		});
		const [copy] = target().images!;
		expect(copy.id).not.toBe('beach');
		expect(target().body).toContain(`Sand\n![beach.webp](photo:${copy.id})\nSea`);
		expect(target().body).not.toContain('gone.webp');
	});

	it.each([
		['closed', true],
		['still open, and saved without the pause typing gets', false]
	])('goes into its note when the photo is read with the note %s', async (_name, closed) => {
		notesStore.notes = [
			note(),
			note({ id: 'note-2', title: 'Trip', body: '![beach.webp](photo:beach)', images: [photo] })
		];
		const held = Promise.withResolvers<void>();
		vi.spyOn(idb, 'hydrateNoteAttachments').mockImplementationOnce(async (_pid, source) => {
			await held.promise;
			return source;
		});
		let close = () => Promise.resolve();
		const { unmount } = render(NoteEditor, {
			props: {
				noteId: 'note-1',
				onClose: () => {},
				registerClose: (fn: () => Promise<void>) => (close = fn)
			}
		});
		const line = document.querySelector('[data-line-text]')!;
		window.getSelection()!.collapse(line.firstChild, 4);
		document
			.querySelector('[data-body-editor]')!
			.dispatchEvent(pasteEvent([], '\n![beach.webp](photo:beach)\nSea'));
		if (closed) {
			void close();
			unmount();
		}
		held.resolve();
		await notesStore.waitForPendingProfileWrites();

		const target = notesStore.notes.find(({ id }) => id === 'note-1')!;
		expect(target.images).toHaveLength(1);
		expect(target.body).toMatch(/^Milk\n+!\[beach\.webp\]\(photo:(?!beach\))[^)]+\)\nSea$/);
	});

	/** Paste the photo after "Milk", with the reading of it held up until `read` is called. */
	async function pasteHeld(body: string) {
		notesStore.notes = [
			note({ body }),
			note({ id: 'note-2', title: 'Trip', body: '![beach.webp](photo:beach)', images: [photo] })
		];
		const held = Promise.withResolvers<void>();
		vi.spyOn(idb, 'hydrateNoteAttachments').mockImplementationOnce(async (_pid, source) => {
			await held.promise;
			return source;
		});
		openEditor();
		const field = document.querySelector<HTMLElement>('[data-body-editor]')!;
		field.focus();
		window
			.getSelection()!
			.collapse(document.querySelector('[data-line-text]')!.firstChild, 'Milk'.length);
		field.dispatchEvent(pasteEvent([], 'Sand\n![beach.webp](photo:beach)\nSea'));
		await tick();
		return {
			field,
			read: async () => {
				held.resolve();
				await notesStore.waitForPendingProfileWrites();
				return notesStore.notes.find(({ id }) => id === 'note-1')!;
			}
		};
	}

	it('replaces nothing selected after the paste, and leaves that selection alone', async () => {
		const { field, read } = await pasteHeld('Milk\n\nImportant');
		const last = [...document.querySelectorAll('[data-line-text]')].at(-1)!;
		window.getSelection()!.selectAllChildren(last);
		const target = await read();

		expect(target.body).toMatch(
			/^Milk\nSand\n!\[beach\.webp\]\(photo:(?!beach\))[^)]+\)\nSea\n\nImportant$/
		);
		expect(target.images).toHaveLength(1);
		expect(window.getSelection()!.toString()).toBe('Important');
		expect(document.activeElement).toBe(field);
	});

	it('brings the photo of text with Windows line endings along', async () => {
		notesStore.notes = [
			note(),
			note({ id: 'note-2', title: 'Trip', body: '![beach.webp](photo:beach)', images: [photo] })
		];
		openEditor();
		document
			.querySelector('[data-body-editor]')!
			.dispatchEvent(
				pasteEvent([], 'Sand\r\n![beach.webp](photo:beach)\r\n![gone](photo:gone)\r\nSea')
			);
		await notesStore.waitForPendingProfileWrites();

		const { body, images } = notesStore.notes.find(({ id }) => id === 'note-1')!;
		expect(images).toHaveLength(1);
		expect(body).toContain(`Sand\n![beach.webp](photo:${images![0].id})\nSea`);
		expect(body).not.toContain('\r');
	});

	it('leaves a photo line of this note to the ordinary paste', () => {
		notesStore.notes = [note({ body: 'Milk', images: [photo] })];
		const withPastedPhotos = vi.spyOn(notesStore, 'withPastedPhotos');
		openEditor();
		const field = document.querySelector<HTMLElement>('[data-body-editor]')!;
		field.dispatchEvent(pasteEvent([], '![beach.webp](photo:beach)'));
		expect(withPastedPhotos).not.toHaveBeenCalled();
	});
});
