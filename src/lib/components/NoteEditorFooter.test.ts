import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteImage } from '#lib/types.js';
import { CANVAS_MIME } from '#lib/canvasAttachment.js';
import { sortAttachments } from '#lib/model/merge.js';
import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { getSyncStateEntries, setSyncState } from '#lib/db/idb.js';
import { sha256 } from '#lib/syncHash.js';
import NoteEditorFooter from './NoteEditorFooter.svelte';
import { layCropper } from './PhotoFullscreen.cropperMock.js';

const conversion = vi.hoisted(() => ({
	fileToNoteImage: vi.fn(),
	cropNoteImage: vi.fn(),
	openAttachment: vi.fn()
}));
vi.mock('#lib/noteImages.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/noteImages.js')>()),
	fileToNoteImage: conversion.fileToNoteImage,
	cropNoteImage: conversion.cropNoteImage,
	openAttachment: conversion.openAttachment
}));
vi.mock('@ark-ui/svelte/image-cropper', async (importOriginal) => {
	const original = await importOriginal<typeof import('@ark-ui/svelte/image-cropper')>();
	const { default: Context } = await import('./PhotoFullscreen.cropper-context.svelte');
	return { ...original, ImageCropper: { ...original.ImageCropper, Context } };
});

const DATA_URL = 'data:image/webp;base64,YWJj';

function image(id: string, contentHash: string, byteSize = 3): NoteImage {
	return {
		id,
		mime: 'image/webp',
		dataUrl: DATA_URL,
		thumbUrl: DATA_URL,
		name: 'picked.webp',
		createdAt: 1,
		contentHash,
		byteSize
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

async function chooseCompressed() {
	await fireEvent.click(await screen.findByRole('button', { name: /^Compressed/ }));
}

describe('NoteEditorFooter attachment work', () => {
	beforeEach(() => conversion.fileToNoteImage.mockReset());

	it('keeps successful siblings when one DNG conversion fails', async () => {
		const onImagesChange = vi.fn();
		conversion.fileToNoteImage.mockImplementation(async (file?: File) => {
			if (!file) return image('unexpected-call', 'unexpected-call');
			if (file.name.endsWith('.dng')) throw new Error('Invalid DNG header');
			return image('good-photo', 'good-hash');
		});
		const { component } = render(NoteEditorFooter, { props: { onImagesChange } });
		const good = new File(['png'], 'good.png', { type: 'image/png' });
		const bad = new File(['bad'], 'bad.dng', { type: 'image/dng' });

		component.handlePickedFiles([good, bad]);
		await chooseCompressed();
		await component.waitForPendingAttachments();

		expect(onImagesChange).toHaveBeenCalledTimes(1);
		expect(onImagesChange).toHaveBeenCalledWith([expect.objectContaining({ id: 'good-photo' })]);
		expect(screen.getByText(/bad\.dng could not be processed: Invalid DNG header/)).toBeTruthy();
	});

	it('adds the others when one picked file cannot even be read', async () => {
		const onImagesChange = vi.fn();
		conversion.fileToNoteImage.mockImplementation(async (file?: File) => {
			if (file?.name === 'gone.png') throw new Error('unreadable');
			return image('good-photo', 'good-hash');
		});
		const { component } = render(NoteEditorFooter, { props: { onImagesChange } });
		const gone = new File(['png'], 'gone.png', { type: 'image/png' });
		gone.slice = () => {
			throw new Error('unreadable');
		};
		component.handlePickedFiles([new File(['png'], 'good.png', { type: 'image/png' }), gone]);
		await chooseCompressed();
		await component.waitForPendingAttachments();
		expect(onImagesChange).toHaveBeenCalledWith([expect.objectContaining({ id: 'good-photo' })]);
		expect(screen.getByText(/gone\.png could not be processed/)).toBeTruthy();
	});

	it('keeps picker order when conversions finish in the same millisecond', async () => {
		const onImagesChange = vi.fn();
		conversion.fileToNoteImage
			.mockResolvedValueOnce(image('z-first', 'first'))
			.mockResolvedValueOnce(image('a-second', 'second'));
		const { component } = render(NoteEditorFooter, { props: { onImagesChange } });
		component.handlePickedFiles([
			new File(['a'], 'first.png', { type: 'image/png' }),
			new File(['b'], 'second.png', { type: 'image/png' })
		]);
		await chooseCompressed();
		await component.waitForPendingAttachments();
		const added = onImagesChange.mock.calls[0][0] as NoteImage[];
		expect(added[0].createdAt).toBeLessThan(added[1].createdAt);
		expect(sortAttachments(added).map((photo) => photo.id)).toEqual(['z-first', 'a-second']);
	});

	it('gives a photo its place in the text back when it is attached again', async () => {
		const onPhotosAdded = vi.fn();
		const onImagesChange = vi.fn();
		conversion.fileToNoteImage.mockImplementation(async () => image('again', 'same'));
		const placed = image('placed', 'same');
		const { component, rerender } = render(NoteEditorFooter, {
			props: { images: [placed], body: 'no chip', onPhotosAdded, onImagesChange }
		});
		const pick = new File(['same'], 'same.png', { type: 'image/png' });
		component.handlePickedFiles([pick]);
		await chooseCompressed();
		await waitFor(() => expect(component.hasPendingAttachments()).toBe(false));
		expect(onPhotosAdded).toHaveBeenCalledExactlyOnceWith(
			[expect.objectContaining({ id: 'placed' })],
			null
		);
		expect(screen.queryByRole('alert')).toBeNull();

		await rerender({ body: '![picked.webp](photo:placed)' });
		component.handlePickedFiles([pick]);
		await chooseCompressed();
		await component.waitForPendingAttachments();
		expect(onPhotosAdded).toHaveBeenCalledTimes(1);
		expect(onImagesChange).not.toHaveBeenCalled();
		expect(screen.getByRole('alert').textContent).toContain('picked.webp is already in the note.');
	});

	it('says so when a picture that moves is added as a still one', async () => {
		conversion.fileToNoteImage.mockResolvedValue(image('still', 'still'));
		const { component } = render(NoteEditorFooter);
		const webp = new Uint8Array(30);
		webp.set([...'RIFF0000WEBPVP8X'].map((c) => c.charCodeAt(0)));
		webp[20] = 0x02;
		component.handlePickedFiles([new File([webp], 'wave.webp', { type: 'image/webp' })]);
		await chooseCompressed();
		await component.waitForPendingAttachments();
		expect(screen.getByText('wave.webp was added as a still picture.')).toBeTruthy();
	});

	it('serializes accepted picks so repeated identical photos deduplicate', async () => {
		const first = deferred<NoteImage>();
		const second = deferred<NoteImage>();
		const onImagesChange = vi.fn();
		conversion.fileToNoteImage
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise);
		const { component } = render(NoteEditorFooter, { props: { onImagesChange } });
		const firstPick = new File(['same'], 'same.png', { type: 'image/png' });
		const secondPick = new File(['same'], 'same.png', { type: 'image/png' });

		component.handlePickedFiles([firstPick]);
		await chooseCompressed();
		await waitFor(() => expect(conversion.fileToNoteImage).toHaveBeenCalledTimes(1));
		component.handlePickedFiles([secondPick]);
		await chooseCompressed();

		first.resolve(image('first-photo', 'same-content'));
		await waitFor(() => expect(conversion.fileToNoteImage).toHaveBeenCalledTimes(2));
		second.resolve(image('second-photo', 'same-content'));
		await component.waitForPendingAttachments();

		expect(onImagesChange).toHaveBeenCalledTimes(1);
		expect(onImagesChange.mock.calls[0][0]).toHaveLength(1);
		expect(onImagesChange.mock.calls[0][0][0].id).toBe('first-photo');
	});

	it('rejects an oversized converted attachment even when its source is small', async () => {
		const onImagesChange = vi.fn();
		conversion.fileToNoteImage.mockResolvedValue(
			image('too-large', 'too-large-hash', 8 * 1024 * 1024 + 1)
		);
		const { component } = render(NoteEditorFooter, { props: { onImagesChange } });

		component.handlePickedFiles([new File(['tiny'], 'photo.png', { type: 'image/png' })]);
		await chooseCompressed();
		await component.waitForPendingAttachments();

		expect(onImagesChange).not.toHaveBeenCalled();
		expect(screen.getByText(/photo\.png is .* after processing/)).toBeTruthy();
	});

	it('suppresses late callbacks after the footer is destroyed', async () => {
		const pending = deferred<NoteImage>();
		const onImagesChange = vi.fn();
		conversion.fileToNoteImage.mockReturnValue(pending.promise);
		const { component, unmount } = render(NoteEditorFooter, { props: { onImagesChange } });
		component.handlePickedFiles([new File(['png'], 'photo.png', { type: 'image/png' })]);
		await chooseCompressed();
		await waitFor(() => expect(conversion.fileToNoteImage).toHaveBeenCalledTimes(1));

		const drain = component.waitForPendingAttachments();
		unmount();
		pending.resolve(image('late-photo', 'late-hash'));
		await drain;

		expect(onImagesChange).not.toHaveBeenCalled();
	});

	it('keeps the file of a closed note that went to the trash while it was converted', async () => {
		const pending = deferred<NoteImage>();
		conversion.fileToNoteImage.mockReturnValue(pending.promise);
		const note = notesStore.createNote({ title: 'Trip' });
		const { component, unmount } = render(NoteEditorFooter, { props: { noteId: note.id } });
		component.handlePickedFiles([new File(['png'], 'photo.png', { type: 'image/png' })]);
		await chooseCompressed();
		await waitFor(() => expect(conversion.fileToNoteImage).toHaveBeenCalledTimes(1));
		unmount();
		notesStore.trashNote(note.id);
		pending.resolve(image('late-photo', 'late-hash'));
		await notesStore.waitForPendingProfileWrites();

		const kept = () =>
			getSyncStateEntries(syncStore.activePid, `unfinished-attachment:${note.id}:`);
		expect(await kept()).toHaveLength(1);
		await notesStore.deleteNoteForever(note.id);
		await notesStore.waitForPendingProfileWrites();
		expect(await kept()).toEqual([]);
	});

	it('suppresses a late result after the active profile changes', async () => {
		const pending = deferred<NoteImage>();
		const onImagesChange = vi.fn();
		const originalProfileId = syncStore.activeId;
		conversion.fileToNoteImage.mockReturnValue(pending.promise);
		const { component } = render(NoteEditorFooter, { props: { onImagesChange } });
		component.handlePickedFiles([new File(['png'], 'photo.png', { type: 'image/png' })]);
		await chooseCompressed();
		await waitFor(() => expect(conversion.fileToNoteImage).toHaveBeenCalledTimes(1));

		const drain = component.waitForPendingAttachments();
		syncStore.activeId = 'different-profile';
		pending.resolve(image('late-photo', 'late-hash'));
		await drain;
		syncStore.activeId = originalProfileId;

		expect(onImagesChange).not.toHaveBeenCalled();
	});

	it('gives the photo’s chip the name a crop gave the photo', async () => {
		const before = {
			...image('photo-1', 'before-hash'),
			mime: 'image/png',
			name: 'beach.png',
			width: 800,
			height: 600
		};
		layCropper({ width: 400, height: 300 }, { x: 0, y: 0, width: 200, height: 300 });
		const after = { ...before, mime: 'image/webp', name: 'beach.webp', contentHash: 'after-hash' };
		conversion.cropNoteImage.mockResolvedValue(after);
		const stored = {
			id: 'note-1',
			body: 'Trip\n![beach.png](photo:photo-1)',
			images: [before]
		} as (typeof notesStore.notes)[number];
		const originalNotes = notesStore.notes;
		notesStore.notes = [stored];
		const flushNote = vi.spyOn(notesStore, 'flushNote').mockResolvedValue();
		const hydrate = vi.spyOn(notesStore, 'ensureNoteAttachments').mockResolvedValue();
		const { component } = render(NoteEditorFooter, {
			props: { noteId: 'note-1', images: [before] }
		});

		await component.openPhoto('photo-1');
		await fireEvent.click(await screen.findByRole('button', { name: 'Crop photo' }));
		await fireEvent.click(await screen.findByRole('button', { name: 'Apply crop' }));

		await waitFor(() =>
			expect(flushNote).toHaveBeenCalledWith('note-1', {
				images: [after],
				body: 'Trip\n![beach.webp](photo:photo-1)'
			})
		);

		// The full photo that was cropped is one Undo away, its chip's name with it.
		expect(actionUndo.bar).toBe('Photo cropped');
		const update = vi.spyOn(notesStore, 'updateNote').mockReturnValue(undefined);
		notesStore.notes = [{ ...stored, body: 'Trip\n![beach.webp](photo:photo-1)', images: [after] }];
		actionUndo.undo();
		expect(update).toHaveBeenCalledWith('note-1', {
			images: [before],
			body: 'Trip\n![beach.png](photo:photo-1)'
		});
		update.mockRestore();
		actionUndo.clear();
		flushNote.mockRestore();
		hydrate.mockRestore();
		notesStore.notes = originalNotes;
	});

	it('leaves a crop made elsewhere alone when its own is undone or done again', async () => {
		const before = { ...image('photo-1', 'before'), width: 800, height: 600 };
		layCropper({ width: 400, height: 300 }, { x: 0, y: 0, width: 200, height: 300 });
		conversion.cropNoteImage.mockResolvedValue({ ...before, contentHash: 'mine' });
		const note = notesStore.createNote({ title: 'Trip', images: [before] });
		const hash = () =>
			notesStore.notes.find(({ id }) => id === note.id)?.images?.map((item) => item.contentHash);
		const { component } = render(NoteEditorFooter, {
			props: { noteId: note.id, images: [before] }
		});
		await component.openPhoto('photo-1');
		await fireEvent.click(await screen.findByRole('button', { name: 'Crop photo' }));
		await fireEvent.click(await screen.findByRole('button', { name: 'Apply crop' }));
		await waitFor(() => expect(hash()).toEqual(['mine']));
		await notesStore.waitForPendingProfileWrites();

		actionUndo.undo();
		expect(hash()).toEqual(['before']);
		actionUndo.redo();
		expect(hash()).toEqual(['mine']);

		// Another window crops the photo again.
		const theirs = { ...before, contentHash: 'theirs' };
		notesStore.updateNote(note.id, { images: [theirs] });
		actionUndo.undo();
		expect(hash()).toEqual(['theirs']);
		actionUndo.redo();
		expect(hash()).toEqual(['theirs']);
		await waitFor(() => expect(screen.getByText(/changed elsewhere/)).toBeTruthy());
		actionUndo.clear();
	});

	it.each([
		['while it was being cut', 'encoding'],
		['while the crop was being chosen', 'choosing']
	])('leaves a crop made elsewhere %s in place, and says so', async (_name, when) => {
		const before = { ...image('photo-1', 'before'), width: 800, height: 600 };
		const theirs = { ...before, contentHash: 'theirs' };
		layCropper({ width: 400, height: 300 }, { x: 0, y: 0, width: 200, height: 300 });
		const cut = deferred<NoteImage>();
		conversion.cropNoteImage.mockReset().mockReturnValue(cut.promise);
		const note = notesStore.createNote({ title: 'Trip', images: [before] });
		const stored = () => notesStore.notes.find(({ id }) => id === note.id)?.images;
		const { component, rerender } = render(NoteEditorFooter, {
			props: { noteId: note.id, images: [before] }
		});
		await component.openPhoto('photo-1');
		await fireEvent.click(await screen.findByRole('button', { name: 'Crop photo' }));
		const cropElsewhere = async () => {
			notesStore.updateNote(note.id, { images: [theirs] });
			await rerender({ images: [theirs] });
		};
		if (when === 'choosing') await cropElsewhere();
		await fireEvent.click(await screen.findByRole('button', { name: 'Apply crop' }));
		if (when === 'encoding') await cropElsewhere();
		cut.resolve({ ...before, contentHash: 'mine' });

		await waitFor(() => expect(screen.getByText(/changed elsewhere/)).toBeTruthy());
		expect(stored()?.map(({ contentHash }) => contentHash)).toEqual(['theirs']);
		expect(actionUndo.bar).toBeNull();
		// Nor does trying again put a cut of the old photo over the new one.
		await fireEvent.click(screen.getByRole('button', { name: 'Apply crop' }));
		await waitFor(() => expect(screen.getByText(/changed elsewhere/)).toBeTruthy());
		expect(stored()?.map(({ contentHash }) => contentHash)).toEqual(['theirs']);
	});

	it('saves a crop of a photo that only got its preview and hash meanwhile', async () => {
		const before = { ...image('photo-1', ''), contentHash: undefined, width: 800, height: 600 };
		layCropper({ width: 400, height: 300 }, { x: 0, y: 0, width: 200, height: 300 });
		const cut = deferred<NoteImage>();
		conversion.cropNoteImage.mockReset().mockReturnValue(cut.promise);
		const note = notesStore.createNote({ title: 'Trip', images: [before] });
		const { component } = render(NoteEditorFooter, {
			props: { noteId: note.id, images: [before] }
		});
		await component.openPhoto('photo-1');
		await fireEvent.click(await screen.findByRole('button', { name: 'Crop photo' }));
		await fireEvent.click(await screen.findByRole('button', { name: 'Apply crop' }));
		const filled = { ...before, contentHash: await sha256(DATA_URL), thumbUrl: 'data:,' };
		notesStore.notes = notesStore.notes.map((held) =>
			held.id === note.id ? { ...held, images: [filled] } : held
		);
		cut.resolve({ ...before, contentHash: 'mine' });
		await waitFor(() =>
			expect(
				notesStore.notes.find(({ id }) => id === note.id)?.images?.map((item) => item.contentHash)
			).toEqual(['mine'])
		);
		actionUndo.clear();
	});

	it('does a crop again after the photo it was undone to only got its hash', async () => {
		const before = { ...image('photo-1', ''), contentHash: undefined, width: 800, height: 600 };
		layCropper({ width: 400, height: 300 }, { x: 0, y: 0, width: 200, height: 300 });
		const cropped = { ...before, dataUrl: 'data:image/webp;base64,Yw==', contentHash: 'mine' };
		conversion.cropNoteImage.mockReset().mockResolvedValue(cropped);
		const note = notesStore.createNote({ title: 'Trip', images: [before] });
		const stored = () => notesStore.notes.find(({ id }) => id === note.id)?.images?.[0];
		const { component } = render(NoteEditorFooter, {
			props: { noteId: note.id, images: [before] }
		});
		await component.openPhoto('photo-1');
		await fireEvent.click(await screen.findByRole('button', { name: 'Crop photo' }));
		await fireEvent.click(await screen.findByRole('button', { name: 'Apply crop' }));
		await waitFor(() => expect(stored()?.contentHash).toBe('mine'));
		await notesStore.waitForPendingProfileWrites();

		actionUndo.undo();
		// A sync settles the photo, as `settleAttachments` does.
		const contentHash = await sha256(DATA_URL);
		notesStore.notes = notesStore.notes.map((held) =>
			held.id === note.id
				? { ...held, images: held.images?.map((photo) => ({ ...photo, contentHash })) }
				: held
		);
		actionUndo.redo();
		expect(stored()?.contentHash).toBe('mine');
		expect(screen.queryByText(/changed elsewhere/)).toBeNull();
		actionUndo.clear();
	});

	it('does not add a removed photo again whose first save had failed', async () => {
		conversion.fileToNoteImage.mockImplementation(async () => image('converted', 'hash'));
		const onImagesChange = vi.fn();
		const note = notesStore.createNote({ title: 'Trip' });
		await notesStore.flushNote(note.id);
		const { component } = render(NoteEditorFooter, {
			props: { noteId: note.id, onImagesChange }
		});
		const kept = () =>
			getSyncStateEntries<object>(syncStore.activePid, `unfinished-attachment:${note.id}:`);
		const listed = () => notesStore.notes.find(({ id }) => id === note.id)?.images ?? [];
		const failed = vi
			.spyOn(notesStore, 'flushNote')
			.mockRejectedValueOnce(new Error('Storage full'));
		component.handlePickedFiles([new File(['png'], 'photo.png', { type: 'image/png' })]);
		await chooseCompressed();
		await waitFor(() => expect(screen.getByText(/Could not save attachment/)).toBeTruthy());
		failed.mockRestore();
		await notesStore.waitForPendingProfileWrites();
		const [[key, item]] = await kept();

		// The editor's own save lands after all, and the photo is taken out again.
		const [added] = onImagesChange.mock.calls[0][0] as NoteImage[];
		await notesStore.flushNote(note.id, { images: [added] });
		await notesStore.removeAttachment(note.id, added);
		expect(listed()).toEqual([]);
		await setSyncState(syncStore.activePid, key, { ...item, owner: 'gone' });
		await notesStore.reloadForProfile();
		await notesStore.waitForPendingProfileWrites();

		expect(listed()).toEqual([]);
		expect(await kept()).toEqual([]);
		actionUndo.clear();
	});

	it('leaves the attachments of a note in the trash as they are', async () => {
		const files = [
			image('photo-1', 'photo-hash'),
			{ ...image('file-1', 'file-hash'), mime: 'text/plain', name: 'list.txt', byteSize: 52 },
			{ ...image('canvas-1', 'canvas-hash'), mime: CANVAS_MIME, name: 'Canvas' }
		];
		const { component } = render(NoteEditorFooter, {
			props: { images: files, trashed: true, fillPhotos: true }
		});
		expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
		expect(screen.getByRole('button', { name: 'View Canvas' })).toBeTruthy();
		expect(screen.getByText('52 B')).toBeTruthy();
		await component.openPhoto('photo-1');
		await screen.findByRole('button', { name: 'Download photo' });
		expect(screen.queryByRole('button', { name: 'Crop photo' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Delete photo' })).toBeNull();
	});

	it('gives a photo in the filled strip its own shape, whatever its pixels', () => {
		render(NoteEditorFooter, {
			props: {
				images: [{ ...image('photo-1', 'hash'), width: 1200, height: 600 }],
				fillPhotos: true
			}
		});
		const open = screen.getByRole('button', { name: /^Open picked/ });
		expect(open.style.aspectRatio).toBe('1200 / 600');
		expect(open.parentElement!.style.aspectRatio).toBe('1200 / 600');
	});

	it('removes the one-shot picker on destroy', async () => {
		const { component, unmount } = render(NoteEditorFooter);
		component.openAttach();
		const input = document.querySelector('input[type="file"]');
		expect(input).toBeTruthy();

		unmount();
		await Promise.resolve();

		expect(input?.isConnected).toBe(false);
	});

	it('portals the Photo quality dialog into [data-app-overlay] (F15) and exposes hasPendingAttachments (F17)', async () => {
		const overlay = document.createElement('div');
		overlay.setAttribute('data-app-overlay', '');
		document.body.append(overlay);
		const pending = deferred<NoteImage>();
		conversion.fileToNoteImage.mockReturnValueOnce(pending.promise);
		try {
			const { component } = render(NoteEditorFooter);
			expect(component.hasPendingAttachments()).toBe(false);

			component.handlePickedFiles([new File(['png'], 'shot.png', { type: 'image/png' })]);
			const dialogTitle = await screen.findByText('Photo quality');
			expect(overlay.contains(dialogTitle)).toBe(true);

			await chooseCompressed();
			expect(component.hasPendingAttachments()).toBe(true);
			pending.resolve(image('done-photo', 'done-hash'));
			await component.waitForPendingAttachments();
			expect(component.hasPendingAttachments()).toBe(false);
		} finally {
			overlay.remove();
		}
	});

	it('says so when a file cannot be handed on', async () => {
		conversion.openAttachment.mockRejectedValueOnce(new Error('No space left.'));
		const zip = { ...image('zip', 'zip'), mime: 'application/zip', name: 'all.zip' };
		render(NoteEditorFooter, { props: { images: [zip] } });
		await fireEvent.click(screen.getByRole('button', { name: 'Show previews' }));
		await fireEvent.click(await screen.findByRole('button', { name: 'Open all.zip' }));
		expect((await screen.findByRole('alert')).textContent).toContain('No space left.');
	});

	it('keeps the file opened last when one tapped before it arrives', async () => {
		const text = (id: string, body: string) => ({
			...image(id, id),
			mime: 'text/plain',
			name: `${id}.txt`,
			dataUrl: `data:text/plain;base64,${btoa(body)}`
		});
		const slow = text('slow', 'slow text');
		const ready = text('ready', 'ready text');
		const note = notesStore.createNote({ title: 'Files', images: [slow, ready] });
		const bytes = deferred<void>();
		const hydrate = vi
			.spyOn(notesStore, 'ensureNoteAttachments')
			.mockReturnValueOnce(bytes.promise);
		render(NoteEditorFooter, {
			props: { noteId: note.id, images: [{ ...slow, dataUrl: '' }, ready] }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Show previews' }));
		await fireEvent.click(await screen.findByRole('button', { name: 'Open slow.txt' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Open ready.txt' }));
		await screen.findByRole('dialog', { name: 'ready.txt' });
		bytes.resolve();
		await new Promise((resolve) => setTimeout(resolve));
		expect(screen.getByRole('dialog', { name: 'ready.txt' })).toBeTruthy();
		hydrate.mockRestore();
	});

	it('does not recreate the preview panel ResizeObserver when panelHeight changes (F17)', async () => {
		let observerCreations = 0;
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor() {
					observerCreations += 1;
				}
				observe() {}
				unobserve() {}
				disconnect() {}
			}
		);
		const dialogHost = document.createElement('div');
		dialogHost.setAttribute('role', 'dialog');
		Object.defineProperty(dialogHost, 'clientHeight', { value: 600, configurable: true });
		document.body.append(dialogHost);
		try {
			render(NoteEditorFooter, {
				target: dialogHost,
				props: { body: 'https://example.com', images: [] }
			});
			await fireEvent.click(screen.getByRole('button', { name: 'Show previews' }));
			const slider = await screen.findByRole('slider', { name: 'Resize preview panel' });
			const before = observerCreations;
			expect(before).toBe(1);

			await fireEvent.keyDown(slider, { key: 'ArrowUp' });
			await fireEvent.keyDown(slider, { key: 'ArrowUp' });
			await fireEvent.keyDown(slider, { key: 'ArrowDown' });
			expect(observerCreations).toBe(before);
		} finally {
			vi.unstubAllGlobals();
			dialogHost.remove();
		}
	});
});
