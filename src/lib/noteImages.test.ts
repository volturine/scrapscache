import { afterEach, describe, expect, it, vi } from 'vitest';

const saveFile = vi.hoisted(() => vi.fn(async (_file: Blob, _name: string) => undefined));
vi.mock('./saveFile', () => ({ saveFile }));

import {
	CANVAS_MIME,
	createCanvasAttachment,
	decodeCanvasAttachment,
	isCanvasAttachment,
	type CanvasScene
} from './canvasAttachment';
import * as imageThumb from './imageThumb';
import {
	cropNoteImage,
	fileToNoteImage,
	saveAttachment,
	getClipboardFiles,
	isInlinePreviewable,
	looksLikePhoto,
	prepareAttachmentForMemory,
	stripFullPreviewBytes
} from './noteImages';

describe('attachment preview routing', () => {
	it('keeps browser-viewable files in the app viewer', () => {
		for (const mime of [
			'application/pdf',
			'text/plain',
			'text/yaml',
			'application/yaml',
			'application/json',
			'audio/mpeg',
			'video/mp4'
		]) {
			expect(isInlinePreviewable({ mime })).toBe(true);
		}
	});

	it('sends unsupported files to the platform save/share flow', () => {
		for (const mime of [
			'application/zip',
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
		]) {
			expect(isInlinePreviewable({ mime })).toBe(false);
		}
	});
});

describe('looksLikePhoto', () => {
	it('identifies image mime types as photos', () => {
		expect(looksLikePhoto({ type: 'image/png', name: 'screenshot' })).toBe(true);
		expect(looksLikePhoto({ type: 'image/jpeg', name: 'photo' })).toBe(true);
		expect(looksLikePhoto({ type: 'image/webp', name: 'pic' })).toBe(true);
		expect(looksLikePhoto({ type: 'image/heic', name: 'camera' })).toBe(true);
	});

	it('identifies image file extensions even without mime type', () => {
		expect(looksLikePhoto({ type: '', name: 'photo.jpg' })).toBe(true);
		expect(looksLikePhoto({ type: '', name: 'photo.JPEG' })).toBe(true);
		expect(looksLikePhoto({ type: '', name: 'photo.png' })).toBe(true);
		expect(looksLikePhoto({ type: '', name: 'photo.webp' })).toBe(true);
		expect(looksLikePhoto({ type: '', name: 'photo.avif' })).toBe(true);
		expect(looksLikePhoto({ type: '', name: 'photo.gif' })).toBe(true);
		expect(looksLikePhoto({ type: '', name: 'photo.heic' })).toBe(true);
		expect(looksLikePhoto({ type: '', name: 'photo.dng' })).toBe(true);
	});

	it('rejects non-image files', () => {
		expect(looksLikePhoto({ type: 'application/pdf', name: 'doc.pdf' })).toBe(false);
		expect(looksLikePhoto({ type: 'text/plain', name: 'notes.txt' })).toBe(false);
		expect(looksLikePhoto({ type: '', name: 'archive.zip' })).toBe(false);
	});

	it('rejects excalidraw files even with image extension', () => {
		expect(looksLikePhoto({ type: 'image/png', name: 'diagram.excalidraw.png' })).toBe(false);
		expect(looksLikePhoto({ type: '', name: 'diagram.excalidraw' })).toBe(false);
	});
});

describe('getClipboardFiles', () => {
	it('extracts files from clipboardData.files', () => {
		const photo = new File(['data'], 'shot.png', { type: 'image/png' });
		const dataTransfer = {
			files: [photo],
			getData: () => ''
		} as unknown as DataTransfer;
		expect(getClipboardFiles(dataTransfer)).toEqual([photo]);
	});

	it('extracts files from clipboardData.items when files is empty', () => {
		const photo = new File(['data'], 'shot.png', { type: 'image/png' });
		const dataTransfer = {
			files: [],
			items: [
				{
					kind: 'file',
					type: 'image/png',
					getAsFile: () => photo
				},
				{
					kind: 'string',
					type: 'text/plain',
					getAsFile: () => null
				}
			],
			getData: () => ''
		} as unknown as DataTransfer;
		expect(getClipboardFiles(dataTransfer)).toEqual([photo]);
	});

	it('returns empty array when no files are present', () => {
		expect(getClipboardFiles(null)).toEqual([]);
		const dataTransfer = {
			files: [],
			items: [
				{
					kind: 'string',
					type: 'text/plain',
					getAsFile: () => null
				}
			]
		} as unknown as DataTransfer;
		expect(getClipboardFiles(dataTransfer)).toEqual([]);
	});
});

describe('a paste of text and a picture together', () => {
	const paste = (text: string, html = '', name = 'image.png', type = 'image/png') =>
		getClipboardFiles({
			files: [new File(['data'], name, { type })],
			getData: (kind: string) => (kind === 'text/html' ? html : text)
		} as unknown as DataTransfer).length;

	it('is the text when the picture only shows what was copied', () => {
		expect(paste('a\tb\n1\t2', '<table><tr><td>a</td><td>b</td></tr></table>')).toBe(0);
		expect(paste('Two words', '<p>Two <b>words</b></p>')).toBe(0);
		expect(paste('One sentence without any HTML')).toBe(0);
	});

	it('is the picture when the text only names it', () => {
		expect(paste('')).toBe(1);
		expect(paste('My holiday photo.png', '', 'My holiday photo.png')).toBe(1);
		// A Mac that hides extensions copies the name without one.
		const shot = 'Screenshot 2026-12-25 at 10.11.12 AM';
		expect(paste(shot, '', `${shot}.png`)).toBe(1);
		expect(paste('https://example.com/a.png', '<img src="https://example.com/a.png">')).toBe(1);
		expect(paste('A cat on a mat', '<meta charset="utf-8"><img src="x" alt="A cat">')).toBe(1);
	});

	it('is always the file when it is not a picture', () => {
		expect(paste('Some words', '<p>Some words</p>', 'a.pdf', 'application/pdf')).toBe(1);
	});
});

describe('a GIF that moves', () => {
	const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
	const frame = [0x2c, 0, 0, 0, 0, 2, 0, 3, 0, 0, 2, 2, 0x44, 0x01, 0];

	it('keeps its bytes, with its size', async () => {
		// jsdom never decodes a picture, so there is no thumb to wait for.
		vi.spyOn(imageThumb, 'makeImageThumbDataUrl').mockResolvedValue(null);
		const bytes = new Uint8Array([
			...[...ascii('GIF89a'), 2, 0, 3, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255],
			...[...frame, ...frame, 0x3b]
		]);
		const file = new File([bytes], 'wave.gif', { type: 'image/gif' });
		const image = await fileToNoteImage(file, 'compressed');
		expect(image).toMatchObject({
			mime: 'image/gif',
			name: 'wave.gif',
			width: 2,
			height: 3,
			byteSize: bytes.length,
			dataUrl: `data:image/gif;base64,${btoa(String.fromCharCode(...bytes))}`
		});
	});
});

describe('resident attachment previews', () => {
	it('keeps a displayable original when thumbnail generation left no preview', () => {
		const image = {
			id: 'photo',
			mime: 'image/png',
			dataUrl: 'data:image/png;base64,AA==',
			createdAt: 1
		};
		expect(stripFullPreviewBytes(image).dataUrl).toBe(image.dataUrl);
		expect(stripFullPreviewBytes({ ...image, thumbUrl: image.dataUrl }).dataUrl).toBe('');
	});
	it('extracts an encrypted canvas payload preview before releasing full bytes', async () => {
		const scene: CanvasScene = {
			elements: [{ id: 'text-1', type: 'text', x: 0, y: 0, width: 20, height: 10 }],
			appState: {}
		};
		const preview = 'data:image/png;base64,AA==';
		const attachment = await createCanvasAttachment(scene, preview);
		delete attachment.thumbUrl;

		const compacted = await prepareAttachmentForMemory(attachment);

		expect(compacted.thumbUrl).toBe(preview);
		expect(compacted.dataUrl).toBe('');
		expect(compacted.contentHash).toBeTruthy();
	});
});

describe('excalidraw file transformation', () => {
	it('transforms excalidraw files into native canvas attachments', async () => {
		const excalidrawJson = JSON.stringify({
			type: 'excalidraw',
			version: 2,
			elements: [
				{
					id: 'box-1',
					type: 'rectangle',
					x: 10,
					y: 10,
					width: 100,
					height: 60
				}
			],
			appState: { viewBackgroundColor: '#121212' },
			files: {}
		});
		const file = new File([excalidrawJson], 'Architecture.excalidraw', {
			type: 'application/octet-stream'
		});

		const attachment = await fileToNoteImage(file, 'compressed');

		expect(isCanvasAttachment(attachment)).toBe(true);
		expect(attachment.mime).toBe(CANVAS_MIME);
		expect(attachment.name).toBe('Architecture');
		expect(attachment.thumbUrl).toBeTruthy();

		const decoded = await decodeCanvasAttachment(attachment);
		expect(decoded.elements).toHaveLength(1);
		expect(decoded.elements[0].id).toBe('box-1');
		expect(decoded.appState.viewBackgroundColor).toBe('#121212');
	});
});

describe('photos on a browser without a WebP encoder', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it.each([
		['HEIC', 'image/heic'],
		['HEIF', ''],
		['AVIF', '']
	])(
		'stores the produced type and extension for %s, even without a MIME type',
		async (extension, mime) => {
			vi.stubGlobal(
				'createImageBitmap',
				vi.fn(async () => ({ width: 800, height: 600, close: () => {} }))
			);
			// Thumbnails decode through an <img>, which jsdom never loads.
			vi.stubGlobal(
				'Image',
				class {
					width = 800;
					height = 600;
					onload: (() => void) | null = null;
					set src(_value: string) {
						queueMicrotask(() => this.onload?.());
					}
				}
			);
			vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
				drawImage: () => {},
				setTransform: () => {},
				fillRect: () => {}
			} as unknown as CanvasRenderingContext2D);
			vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
				'data:image/jpeg;base64,AA=='
			);
			vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
				callback: BlobCallback,
				type?: string
			) {
				const produced = type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
				callback(new Blob([new Uint8Array(16)], { type: produced }));
			});

			const image = await fileToNoteImage(
				new File(['photo'], `IMG_0001.${extension}`, { type: mime }),
				'compressed'
			);

			expect(image.mime).toBe('image/jpeg');
			expect(image.name).toBe('IMG_0001.jpg');
			expect(image.dataUrl.startsWith('data:image/jpeg;')).toBe(true);
		}
	);
});

describe('cropping a photo', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	const source = {
		id: 'img-1',
		mime: 'image/webp',
		name: 'IMG_0001.webp',
		dataUrl: 'data:image/webp;base64,AA==',
		width: 16,
		height: 8,
		createdAt: 1
	};
	const half = { turns: 0, region: { x: 0, y: 0, width: 0.5, height: 1 } };

	/** Safari has no WebP encoder: it hands back a PNG of whatever size that comes to. */
	function installSafariCanvas(jpegBytes: number) {
		vi.stubGlobal(
			'createImageBitmap',
			vi.fn(async () => ({ width: 16, height: 8, close: () => {} }))
		);
		// Thumbnails decode through an <img>, which jsdom never loads.
		vi.stubGlobal(
			'Image',
			class {
				width = 8;
				height = 8;
				onload: (() => void) | null = null;
				set src(_value: string) {
					queueMicrotask(() => this.onload?.());
				}
			}
		);
		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
			drawImage: () => {},
			setTransform: () => {},
			fillRect: () => {}
		} as unknown as CanvasRenderingContext2D);
		vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
			'data:image/jpeg;base64,AA=='
		);
		vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
			callback: BlobCallback,
			type?: string
		) {
			callback(
				type === 'image/jpeg'
					? new Blob([new Uint8Array(jpegBytes)], { type })
					: new Blob([new Uint8Array(11 * 1024 * 1024)], { type: 'image/png' })
			);
		});
	}

	it('stores a crop as a photo is stored, never as the PNG Safari falls back to', async () => {
		installSafariCanvas(2048);
		const cropped = await cropNoteImage(source, half);
		expect(cropped).toMatchObject({
			id: 'img-1',
			mime: 'image/jpeg',
			name: 'IMG_0001.jpg',
			byteSize: 2048,
			width: 8,
			height: 8
		});
		expect(cropped.dataUrl.startsWith('data:image/jpeg;')).toBe(true);
	});

	it('refuses a crop too large to sync', async () => {
		installSafariCanvas(9 * 1024 * 1024);
		await expect(cropNoteImage(source, half)).rejects.toThrow(/cannot sync/);
	});
});

describe('saveAttachment', () => {
	const PNG =
		'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('saves the photo bytes, named after the photo', async () => {
		await saveAttachment({
			id: 'a',
			mime: 'image/png',
			dataUrl: PNG,
			name: 'one.png',
			createdAt: 1
		});
		expect(saveFile).toHaveBeenCalledTimes(1);
		const [blob, name] = saveFile.mock.calls[0];
		expect(blob.type).toBe('image/png');
		expect(blob.size).toBeGreaterThan(10);
		expect(name).toBe('one.png');
	});

	it('reports a save that failed', async () => {
		saveFile.mockRejectedValueOnce(new Error('No room left'));
		await expect(
			saveAttachment({ id: 'a', mime: 'image/png', dataUrl: PNG, name: 'one.png', createdAt: 1 })
		).rejects.toThrow('No room left');
	});

	it('refuses while only the thumbnail is here', async () => {
		await expect(
			saveAttachment({
				id: 'a',
				mime: 'image/png',
				dataUrl: '',
				thumbUrl: PNG,
				name: 'one.png',
				createdAt: 1
			})
		).rejects.toThrow(/still loading/);
	});
});
