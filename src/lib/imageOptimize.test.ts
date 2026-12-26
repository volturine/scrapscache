import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	fitImageDimensions,
	imageOptimizationRecipe,
	loadDrawable,
	optimizeImageBlob,
	optimizedImageName
} from './imageOptimize';

describe('image optimization geometry', () => {
	it('fits landscape and portrait images without upscaling', () => {
		expect(fitImageDimensions(6000, 4000)).toEqual({ width: 2560, height: 1707 });
		expect(fitImageDimensions(3000, 5000)).toEqual({ width: 1536, height: 2560 });
		expect(fitImageDimensions(800, 600)).toEqual({ width: 800, height: 600 });
	});

	it('rejects invalid dimensions', () => {
		expect(() => fitImageDimensions(0, 100)).toThrow('invalid dimensions');
		expect(() => fitImageDimensions(Number.NaN, 100)).toThrow('invalid dimensions');
	});

	it('names the re-encoded file after the type the browser produced', () => {
		expect(optimizedImageName('holiday.HEIC', 'image/webp')).toBe('holiday.webp');
		expect(optimizedImageName('image', 'image/webp')).toBe('image.webp');
		expect(optimizedImageName('holiday.HEIC', 'image/jpeg')).toBe('holiday.jpg');
		expect(optimizedImageName('holiday.HEIC', 'image/png')).toBe('holiday.png');
	});

	it('uses a text-legible compressed size and a larger HD recipe', () => {
		const compressed = imageOptimizationRecipe('compressed');
		const hd = imageOptimizationRecipe('hd');
		expect(compressed.maxLongEdge).toBeGreaterThanOrEqual(1600);
		expect(compressed.maxLongEdge).toBeLessThan(hd.maxLongEdge);
		expect(compressed.targetBytes).toBeLessThan(hd.targetBytes);
		expect(compressed.encodingVersion).not.toBe(hd.encodingVersion);
	});
});

type ToBlobCall = { type: string; quality: number };

/**
 * A canvas whose `toBlob` behaves like Safari: a request for WebP silently
 * yields PNG, and only JPEG honours the quality argument. jsdom has no canvas
 * backend at all, so decoding and drawing are stubbed as well.
 */
function installFakeCanvas(encode: (call: ToBlobCall) => Blob, drawn: string[] = []) {
	const calls: ToBlobCall[] = [];
	vi.stubGlobal(
		'createImageBitmap',
		vi.fn(async () => ({ width: 4000, height: 3000, close: () => {} }))
	);
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
		drawImage: () => drawn.push('photo'),
		setTransform: () => {},
		transform: (...matrix: number[]) => drawn.push(`turn ${matrix.join(' ')}`),
		fillRect(this: CanvasRenderingContext2D) {
			drawn.push(`${this.fillStyle} ${this.globalCompositeOperation}`);
		},
		imageSmoothingEnabled: true,
		imageSmoothingQuality: 'high'
	} as unknown as CanvasRenderingContext2D);
	vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
		callback: BlobCallback,
		type?: string,
		quality?: unknown
	) {
		const call = { type: type ?? 'image/png', quality: typeof quality === 'number' ? quality : 1 };
		calls.push(call);
		drawn.push(call.type);
		callback(encode(call));
	});
	return calls;
}

function blobOfSize(bytes: number, type: string): Blob {
	return new Blob([new Uint8Array(bytes)], { type });
}

describe('image optimization without a WebP encoder', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('uses the browser image decoder when bitmap decoding rejects a supported photo', async () => {
		vi.stubGlobal(
			'createImageBitmap',
			vi.fn(async () => {
				throw new Error('Unsupported bitmap codec');
			})
		);
		vi.stubGlobal(
			'Image',
			class {
				width = 4032;
				height = 3024;
				onload: (() => void) | null = null;
				set src(_value: string) {
					queueMicrotask(() => this.onload?.());
				}
			}
		);
		vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:photo'), revokeObjectURL: vi.fn() });
		const drawable = await loadDrawable(new Blob(['photo'], { type: 'image/heic' }));
		expect([drawable.width, drawable.height]).toEqual([4032, 3024]);
		expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:photo');
	});

	it('reports the dimensions actually encoded when all compression attempts exceed the target', async () => {
		installFakeCanvas(({ type }) => blobOfSize(1024 * 1024, type));
		const dimensions: number[][] = [];
		vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
			this: HTMLCanvasElement,
			callback,
			type
		) {
			dimensions.push([this.width, this.height]);
			callback(blobOfSize(1024 * 1024, type ?? 'image/png'));
		});
		const image = await optimizeImageBlob(
			new Blob(['photo'], { type: 'image/jpeg' }),
			'compressed'
		);
		expect([image.width, image.height]).toEqual(dimensions.at(-1));
	});

	it('re-encodes as JPEG and labels the result with the produced type', async () => {
		const calls = installFakeCanvas(({ type, quality }) =>
			type === 'image/jpeg'
				? blobOfSize(Math.round(quality * 1024 * 1024), 'image/jpeg')
				: blobOfSize(2 * 1024 * 1024, 'image/png')
		);

		const result = await optimizeImageBlob(
			new Blob(['photo'], { type: 'image/heic' }),
			'compressed'
		);

		expect(result.mime).toBe('image/jpeg');
		expect(result.blob.type).toBe('image/jpeg');
		expect(result.byteSize).toBeLessThanOrEqual(700 * 1024);
		expect({ width: result.width, height: result.height }).toEqual({ width: 1600, height: 1200 });
		expect(calls.filter((call) => call.type === 'image/webp')).toHaveLength(1);
		const jpegQualities = calls.filter((call) => call.type === 'image/jpeg').map((c) => c.quality);
		expect(jpegQualities[0]).toBeCloseTo(0.74);
		expect(jpegQualities.at(-1)).toBeLessThan(0.74);
	});

	it('stops after one pass when the encoder ignores both type and quality', async () => {
		const calls = installFakeCanvas(() => blobOfSize(2 * 1024 * 1024, 'image/png'));

		const result = await optimizeImageBlob(
			new Blob(['photo'], { type: 'image/heic' }),
			'compressed'
		);

		expect(result.mime).toBe('image/png');
		expect({ width: result.width, height: result.height }).toEqual({ width: 1600, height: 1200 });
		expect(calls.map((call) => call.type)).toEqual(['image/webp', 'image/jpeg']);
	});

	it('puts white behind a transparent picture before it becomes a JPEG', async () => {
		const drawn: string[] = [];
		installFakeCanvas(
			({ type }) => blobOfSize(16, type === 'image/webp' ? 'image/png' : type),
			drawn
		);
		await optimizeImageBlob(new Blob(['logo'], { type: 'image/png' }), 'compressed');
		expect(drawn).toEqual(['photo', 'image/webp', '#ffffff destination-over', 'image/jpeg']);
	});

	it('leaves the transparency of a WebP alone', async () => {
		const drawn: string[] = [];
		installFakeCanvas(({ type }) => blobOfSize(16, type), drawn);
		await optimizeImageBlob(new Blob(['logo'], { type: 'image/png' }), 'compressed');
		expect(drawn).toEqual(['photo', 'image/webp']);
	});

	it('gives a photo turned on its side the shape it then has', async () => {
		const drawn: string[] = [];
		installFakeCanvas(({ type }) => blobOfSize(16, type), drawn);
		const turned = await optimizeImageBlob(new Blob(['photo'], { type: 'image/png' }), 'hd', {
			turns: 1,
			region: { x: 0, y: 0, width: 1, height: 1 }
		});
		expect({ width: turned.width, height: turned.height }).toEqual({ width: 1920, height: 2560 });
		// Clockwise about the origin, then right by the photo's height: all of it stays in.
		expect(drawn[0]).toBe('turn 0 1 -1 0 3000 0');
	});
});
