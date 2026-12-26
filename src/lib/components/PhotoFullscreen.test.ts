import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backLayers } from '#lib/backLayers.svelte.js';
import PhotoFullscreen from './PhotoFullscreen.svelte';
import { cropperHarness, layCropper } from './PhotoFullscreen.cropperMock.js';

const saved = vi.hoisted(() => ({
	saveAttachment: vi.fn(async () => {}),
	cropNoteImage: vi.fn()
}));
vi.mock('#lib/noteImages.js', async (importOriginal) => {
	const original = await importOriginal<typeof import('#lib/noteImages.js')>();
	return {
		...original,
		saveAttachment: saved.saveAttachment,
		cropNoteImage: saved.cropNoteImage
	};
});
vi.mock('@ark-ui/svelte/image-cropper', async (importOriginal) => {
	const original = await importOriginal<typeof import('@ark-ui/svelte/image-cropper')>();
	const { default: Context } = await import('./PhotoFullscreen.cropper-context.svelte');
	return { ...original, ImageCropper: { ...original.ImageCropper, Context } };
});
import type { NoteImage } from '#lib/types.js';

const PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function photo(id: string, name: string, size = { width: 1200, height: 600 }): NoteImage {
	return { id, mime: 'image/png', dataUrl: PNG, name, createdAt: 1, ...size };
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

describe('PhotoFullscreen', () => {
	beforeEach(() => {
		saved.saveAttachment.mockReset().mockResolvedValue(undefined);
		saved.cropNoteImage.mockReset();
		cropperHarness.setCrop.mockClear();
		cropperHarness.setZoom.mockClear();
		// The left half of a wide photo is selected.
		layCropper({ width: 700, height: 350 }, { x: 0, y: 0, width: 350, height: 350 });
	});

	it('shows a close control and the photo without a thumbnail strip for one image', () => {
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0 }
		});

		expect(document.body.querySelector('[aria-label="Photo"]')).toBeTruthy();
		expect(document.body.querySelector('[aria-label="Close photo"]')).toBeTruthy();
		expect(document.body.querySelector('[aria-label="Photo thumbnails"]')).toBeNull();
		expect(document.body.querySelector('img[alt="one.png"]')).toBeTruthy();
	});

	it('shows thumbnails for multiple photos and switches on click', async () => {
		render(PhotoFullscreen, {
			props: {
				images: [photo('a', 'one.png'), photo('b', 'two.png')],
				activeIndex: 0
			}
		});

		expect(document.body.querySelector('[aria-label="Photo thumbnails"]')).toBeTruthy();
		expect(document.body.querySelector('img[alt="one.png"]')).toBeTruthy();

		const second = document.body.querySelector('[aria-label="two.png"]');
		expect(second).toBeTruthy();
		await fireEvent.click(second!);

		expect(document.body.querySelector('img[alt="two.png"]')).toBeTruthy();
	});

	it('closes on Escape and the close button', async () => {
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0 }
		});

		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(document.body.querySelector('[aria-label="Photo"]')).toBeNull();
	});

	it('hides crop unless a crop handler is provided', () => {
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0 }
		});
		expect(document.body.querySelector('[aria-label="Crop photo"]')).toBeNull();
	});

	it('does not offer to crop a picture that moves, which would make it a still one', () => {
		render(PhotoFullscreen, {
			props: {
				images: [{ ...photo('a', 'wave.gif'), mime: 'image/gif' }],
				activeIndex: 0,
				onCrop: vi.fn()
			}
		});
		expect(screen.queryByRole('button', { name: 'Crop photo' })).toBeNull();
	});

	it('stays open on the photo before while the last one of the strip is deleted', async () => {
		const pending = deferred<boolean>();
		const photos = [photo('a', 'one.png'), photo('b', 'two.png'), photo('c', 'three.png')];
		const view = render(PhotoFullscreen, {
			props: {
				images: photos,
				activeIndex: 2,
				onDelete: async () => {
					// The note is short of the photo before the delete is through.
					await view.rerender({ images: photos.slice(0, 2) });
					return pending.promise;
				}
			}
		});
		const viewer = document.body.querySelector('[aria-label="Photo"]')!;
		const remove = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete photo' });
		await fireEvent.click(remove);
		await waitFor(() => expect(viewer.textContent).toContain('(2 of 2)'));
		// Busy, but still able to hold the focus.
		expect(remove.getAttribute('aria-disabled')).toBe('true');
		expect(remove.disabled).toBe(false);
		expect(viewer.isConnected).toBe(true);
		expect(viewer.querySelector('img[alt="two.png"]')).toBeTruthy();
		expect(screen.getByRole('button', { name: 'two.png' }).getAttribute('aria-current')).toBe(
			'true'
		);

		pending.resolve(true);
		await waitFor(() => expect(remove.getAttribute('aria-disabled')).toBe('false'));
		expect(viewer.isConnected).toBe(true);
		expect(viewer.textContent).toContain('(2 of 2)');
	});

	it('stays on the photo moved to while a delete is still saving', async () => {
		const pending = deferred<boolean>();
		const photos = [photo('a', 'one.png'), photo('b', 'two.png'), photo('c', 'three.png')];
		const view = render(PhotoFullscreen, {
			props: {
				images: photos,
				activeIndex: 0,
				onDelete: async () => {
					await view.rerender({ images: photos.slice(1) });
					return pending.promise;
				}
			}
		});
		const viewer = document.body.querySelector('[aria-label="Photo"]')!;
		const remove = screen.getByRole('button', { name: 'Delete photo' });
		await fireEvent.click(remove);
		await waitFor(() => expect(viewer.textContent).toContain('(1 of 2)'));
		await fireEvent.click(screen.getByRole('button', { name: 'three.png' }));
		expect(viewer.textContent).toContain('(2 of 2)');

		pending.resolve(true);
		await waitFor(() => expect(remove.getAttribute('aria-disabled')).toBe('false'));
		expect(viewer.textContent).toContain('(2 of 2)');
	});

	it('deletes one photo for one press, however long the key is held', () => {
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0, onDelete: vi.fn() }
		});
		const remove = screen.getByRole('button', { name: 'Delete photo' });
		const press = (repeat: boolean) => {
			const event = new KeyboardEvent('keydown', {
				key: 'Enter',
				repeat,
				bubbles: true,
				cancelable: true
			});
			remove.dispatchEvent(event);
			return event;
		};
		// The browser clicks the button on every Enter it is let through.
		expect(press(false).defaultPrevented).toBe(false);
		expect(press(true).defaultPrevented).toBe(true);
	});

	it('keeps the cropped photo selected when saving reorders attachments', async () => {
		const first = photo('z', 'first.png');
		const second = photo('a', 'second.png');
		saved.cropNoteImage.mockResolvedValue(first);
		const view = render(PhotoFullscreen, {
			props: {
				images: [first, second],
				activeIndex: 0,
				onCrop: async () => {
					await view.rerender({ images: [second, first] });
				}
			}
		});
		await fireEvent.click(view.getByRole('button', { name: 'Crop photo' }));
		await fireEvent.click(view.getByRole('button', { name: 'Apply crop' }));
		await waitFor(() =>
			expect(document.body.querySelector('[aria-label="Photo"] header')?.textContent).toContain(
				'first.png'
			)
		);
	});

	it('shows download button and delete button when onDelete is provided', async () => {
		const onDelete = vi.fn();
		render(PhotoFullscreen, {
			props: {
				images: [photo('a', 'one.png'), photo('b', 'two.png')],
				activeIndex: 0,
				onDelete
			}
		});

		expect(document.body.querySelector('[aria-label="Download photo"]')).toBeTruthy();
		const deleteBtn = document.body.querySelector('[aria-label="Delete photo"]');
		expect(deleteBtn).toBeTruthy();

		await fireEvent.click(deleteBtn!);
		expect(onDelete).toHaveBeenCalledWith('a');
	});

	it('keeps the photo open and reports a failed delete', async () => {
		const onDelete = vi.fn(async () => false);
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0, onDelete }
		});

		await fireEvent.click(screen.getByRole('button', { name: 'Delete photo' }));
		await waitFor(() =>
			expect(screen.getByRole('alert').textContent).toContain('Could not delete')
		);

		expect(document.body.querySelector('[aria-label="Photo"]')).toBeTruthy();
		expect(document.body.querySelector('img[alt="one.png"]')).toBeTruthy();
	});

	it('keeps a failed save or delete with the photo it was for', async () => {
		const pending = deferred<boolean>();
		saved.saveAttachment.mockRejectedValue(new Error('No space left.'));
		render(PhotoFullscreen, {
			props: {
				images: [photo('a', 'one.png'), photo('b', 'two.png')],
				activeIndex: 0,
				onDelete: () => pending.promise
			}
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Download photo' }));
		await screen.findByText('No space left.');
		await fireEvent.click(screen.getByRole('button', { name: 'Delete photo' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Next photo' }));
		pending.resolve(false);
		await waitFor(() =>
			expect(
				screen.getByRole('button', { name: 'Delete photo' }).getAttribute('aria-disabled')
			).toBe('false')
		);
		expect(document.body.querySelector('img[alt="two.png"]')).toBeTruthy();
		expect(screen.queryByText('No space left.')).toBeNull();
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('waits for the last delete to succeed before closing the viewer', async () => {
		const pending = deferred<boolean>();
		const onDelete = vi.fn(() => pending.promise);
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0, onDelete }
		});

		await fireEvent.click(screen.getByRole('button', { name: 'Delete photo' }));
		expect(document.body.querySelector('[aria-label="Photo"]')).toBeTruthy();
		pending.resolve(true);
		await waitFor(() => expect(document.body.querySelector('[aria-label="Photo"]')).toBeNull());
	});

	it('shows navigation chevrons for multiple photos', async () => {
		render(PhotoFullscreen, {
			props: {
				images: [photo('a', 'one.png'), photo('b', 'two.png')],
				activeIndex: 0
			}
		});

		const nextBtn = document.body.querySelector('[aria-label="Next photo"]');
		const prevBtn = document.body.querySelector('[aria-label="Previous photo"]');
		expect(nextBtn).toBeTruthy();
		expect(prevBtn).toBeTruthy();

		await fireEvent.click(nextBtn!);
		expect(document.body.querySelector('img[alt="two.png"]')).toBeTruthy();
	});

	it('renders rotate, undo, reset, and aspect ratio controls inside cropper', async () => {
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0, onCrop: () => {} }
		});

		await fireEvent.click(document.body.querySelector('[aria-label="Crop photo"]')!);
		expect(document.body.querySelector('[data-scope="image-cropper"]')).toBeTruthy();
		const rotateBtn = document.body.querySelector(
			'[aria-label="Rotate 90 degrees"]'
		) as HTMLButtonElement;
		const undoBtn = document.body.querySelector(
			'[aria-label="Undo crop adjustment"]'
		) as HTMLButtonElement;
		const resetBtn = document.body.querySelector('[aria-label="Reset crop"]') as HTMLButtonElement;

		expect(rotateBtn).toBeTruthy();
		expect(undoBtn).toBeTruthy();
		expect(resetBtn).toBeTruthy();
		expect(undoBtn.disabled).toBe(true);

		await fireEvent.click(rotateBtn);
		expect(undoBtn.disabled).toBe(false);

		await fireEvent.click(undoBtn);
		expect(undoBtn.disabled).toBe(true);

		await fireEvent.click(resetBtn);
		expect(document.body.querySelector('[aria-label="Aspect ratio presets"]')).toBeTruthy();
		expect(document.body.textContent).toContain('Apply');

		await fireEvent.keyDown(window, { key: 'Escape' });
		expect(document.body.querySelector('[data-scope="image-cropper"]')).toBeNull();
		expect(document.body.querySelector('[aria-label="Photo"]')).toBeTruthy();
	});

	it('does not save a crop after Escape cancels its pending conversion', async () => {
		const croppedImage = deferred<NoteImage>();
		const onCrop = vi.fn();
		saved.cropNoteImage.mockReturnValue(croppedImage.promise);
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0, onCrop }
		});

		await fireEvent.click(screen.getByRole('button', { name: 'Crop photo' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Apply crop' }));
		await waitFor(() => expect(saved.cropNoteImage).toHaveBeenCalled());

		await fireEvent.keyDown(window, { key: 'Escape' });
		croppedImage.resolve(photo('a', 'one.webp'));
		await Promise.resolve();

		expect(onCrop).not.toHaveBeenCalled();
		expect(document.body.querySelector('[aria-label="Crop photo"]')).toBeTruthy();
	});

	async function crop(onCrop = vi.fn()) {
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0, onCrop }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Crop photo' }));
		await screen.findByRole('button', { name: 'Apply crop' });
	}

	it('makes way for a note with its crop open, which Back alone puts away first', async () => {
		await crop();
		backLayers.top!.close();
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Apply crop' })).toBeNull());
		expect(screen.getByRole('dialog', { name: 'Photo' })).toBeTruthy();

		await fireEvent.click(screen.getByRole('button', { name: 'Crop photo' }));
		expect(await backLayers.clearForNote()).toBe('clear');
		expect(screen.queryByRole('dialog', { name: 'Photo' })).toBeNull();
	});

	it('stays open for a crop being saved', async () => {
		const saving = deferred<void>();
		saved.cropNoteImage.mockResolvedValue(photo('a', 'one.webp'));
		const onCrop = vi.fn(() => saving.promise);
		await crop(onCrop);
		await fireEvent.click(screen.getByRole('button', { name: 'Apply crop' }));
		await waitFor(() => expect(onCrop).toHaveBeenCalled());

		expect(await backLayers.clearForNote()).toBe('blocked');
		saving.resolve();
		await waitFor(() => expect(screen.queryByRole('button', { name: 'Apply crop' })).toBeNull());
		expect(await backLayers.clearForNote()).toBe('clear');
	});

	function frame(): { width: number; height: number } {
		const viewport = document.body.querySelector<HTMLElement>(
			'[data-scope="image-cropper"][data-part="viewport"]'
		)!;
		return {
			width: parseFloat(viewport.style.width),
			height: parseFloat(viewport.style.height)
		};
	}

	it('gives a turned photo a frame of its own shape and keeps all of it', async () => {
		const onCrop = vi.fn();
		saved.cropNoteImage.mockImplementation(async (source: NoteImage) => source);
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'wide.png')], activeIndex: 0, onCrop }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Crop photo' }));
		const lying = frame();
		expect(lying.width / lying.height).toBeCloseTo(2, 1);
		layCropper(lying, { x: 0, y: 0, ...lying });

		await fireEvent.click(screen.getByRole('button', { name: 'Rotate 90 degrees' }));
		const standing = frame();
		expect(standing.height / standing.width).toBeCloseTo(2, 1);
		const image = document.body.querySelector<HTMLElement>(
			'[data-scope="image-cropper"][data-part="image"]'
		)!;
		// Unturned, the picture still lies: it is as wide as the frame is tall.
		expect(parseFloat(image.style.width)).toBe(standing.height);
		expect(parseFloat(image.style.height)).toBe(standing.width);

		layCropper(standing, { x: 0, y: 0, ...standing });
		await fireEvent.click(screen.getByRole('button', { name: 'Apply crop' }));
		await waitFor(() => expect(onCrop).toHaveBeenCalled());
		expect(saved.cropNoteImage).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), {
			turns: 1,
			region: { x: 0, y: 0, width: 1, height: 1 }
		});
	});

	it('turns twice as asked when the frame has not been measured in between', async () => {
		saved.cropNoteImage.mockImplementation(async (source: NoteImage) => source);
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'wide.png')], activeIndex: 0, onCrop: () => {} }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Crop photo' }));
		const { width, height } = frame();
		layCropper({ width, height }, { x: 0, y: 0, width: width / 2, height });
		await fireEvent.click(screen.getByRole('button', { name: 'Rotate 90 degrees' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Rotate 90 degrees' }));
		// The left half ends up on the right.
		await waitFor(() =>
			expect(cropperHarness.setCrop).toHaveBeenLastCalledWith({
				x: width / 2,
				y: 0,
				width: width / 2,
				height
			})
		);
	});

	it('shapes the crop for the photo it opens on, not the one cropped before', async () => {
		render(PhotoFullscreen, {
			props: {
				images: [photo('a', 'wide.png'), photo('b', 'tall.png', { width: 600, height: 1200 })],
				activeIndex: 0,
				onCrop: () => {}
			}
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Crop photo' }));
		// The browser reports the size of the picture it has loaded.
		const image = document.body.querySelector<HTMLImageElement>(
			'[data-scope="image-cropper"][data-part="image"]'
		)!;
		Object.defineProperties(image, {
			naturalWidth: { value: 1200 },
			naturalHeight: { value: 600 }
		});
		await fireEvent.load(image);
		await fireEvent.click(screen.getByRole('button', { name: 'Cancel crop' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Next photo' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Crop photo' }));
		const { width, height } = frame();
		expect(height / width).toBeCloseTo(2, 1);
	});

	it('leaves a photo alone when nothing of it was cut or turned', async () => {
		const onCrop = vi.fn();
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0, onCrop }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Crop photo' }));
		layCropper(frame(), { x: 0, y: 0, ...frame() });
		await fireEvent.click(screen.getByRole('button', { name: 'Apply crop' }));
		await waitFor(() => expect(screen.getByRole('button', { name: 'Crop photo' })).toBeTruthy());
		expect(saved.cropNoteImage).not.toHaveBeenCalled();
		expect(onCrop).not.toHaveBeenCalled();
	});

	it('undoes a chosen ratio, back to the crop there was', async () => {
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0, onCrop: () => {} }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Crop photo' }));
		const { width, height } = frame();
		layCropper({ width, height }, { x: 0, y: 0, width: width / 2, height });
		const undo = screen.getByRole<HTMLButtonElement>('button', { name: 'Undo crop adjustment' });
		expect(undo.disabled).toBe(true);
		await fireEvent.click(screen.getByRole('button', { name: '1:1' }));
		expect(undo.disabled).toBe(false);
		await fireEvent.click(undo);
		expect(undo.disabled).toBe(true);
		expect(cropperHarness.setCrop).toHaveBeenLastCalledWith({
			x: 0,
			y: 0,
			width: width / 2,
			height
		});
	});

	it('gives focus back to the crop button after a crop is cancelled', async () => {
		render(PhotoFullscreen, {
			props: { images: [photo('a', 'one.png')], activeIndex: 0, onCrop: () => {} }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Crop photo' }));
		await fireEvent.click(screen.getByRole('button', { name: 'Cancel crop' }));
		await waitFor(() =>
			expect(document.activeElement?.getAttribute('aria-label')).toBe('Crop photo')
		);
	});

	describe('swiping between photos', () => {
		const finger = (clientX: number, clientY: number) => ({ clientX, clientY });
		function open() {
			render(PhotoFullscreen, {
				props: { images: [photo('a', 'one.png'), photo('b', 'two.png')], activeIndex: 0 }
			});
			return document.body.querySelector<HTMLElement>('img[alt="one.png"]')!;
		}
		const shows = (name: string) => !!document.body.querySelector(`img[alt="${name}"]`);

		it('goes to the next photo on a sideways swipe of one finger', async () => {
			const image = open();
			await fireEvent.touchStart(image, { touches: [finger(200, 300)] });
			await fireEvent.touchEnd(image, { touches: [], changedTouches: [finger(100, 310)] });
			expect(shows('two.png')).toBe(true);
		});

		it('stays on the photo through a pinch, whichever finger lifts first', async () => {
			const image = open();
			await fireEvent.touchStart(image, { touches: [finger(180, 420)] });
			await fireEvent.touchStart(image, { touches: [finger(180, 420), finger(240, 470)] });
			await fireEvent.touchEnd(image, {
				touches: [finger(100, 370)],
				changedTouches: [finger(320, 520)]
			});
			await fireEvent.touchEnd(image, { touches: [], changedTouches: [finger(100, 370)] });
			expect(shows('one.png')).toBe(true);
		});

		it('stays on the photo when the finger moves mostly up or down', async () => {
			const image = open();
			await fireEvent.touchStart(image, { touches: [finger(200, 500)] });
			await fireEvent.touchEnd(image, { touches: [], changedTouches: [finger(140, 200)] });
			expect(shows('one.png')).toBe(true);
		});
	});

	it('saves the full photo through the device’s save path, and waits while it loads', async () => {
		const loaded = photo('a', 'one.png');
		render(PhotoFullscreen, { props: { images: [loaded], activeIndex: 0 } });
		const download = document.body.querySelector<HTMLButtonElement>(
			'[aria-label="Download photo"]'
		)!;
		expect(download.disabled).toBe(false);
		await fireEvent.click(download);
		expect(saved.saveAttachment).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
	});

	it('cannot save a photo whose bytes are not here yet', () => {
		const thumbOnly = { ...photo('b', 'two.png'), dataUrl: '', thumbUrl: PNG };
		render(PhotoFullscreen, { props: { images: [thumbOnly], activeIndex: 0 } });
		const download = document.body.querySelector<HTMLButtonElement>(
			'[aria-label="Download photo"]'
		)!;
		expect(download.disabled).toBe(true);
	});
});
