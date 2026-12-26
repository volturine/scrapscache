import { describe, expect, it } from 'vitest';
import { isAnimated } from './animatedImage';

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
/** 2 x 3 pixels, with a global colour table of two colours. */
const SCREEN = [2, 0, 3, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
const LOOP = [0x21, 0xff, 11, ...ascii('NETSCAPE2.0'), 3, 1, 0, 0, 0];
const FRAME = [0x2c, 0, 0, 0, 0, 2, 0, 3, 0, 0, 2, 2, 0x44, 0x01, 0];

function gif(frames: number): Uint8Array<ArrayBuffer> {
	return new Uint8Array([
		...ascii('GIF89a'),
		...SCREEN,
		...LOOP,
		...Array.from({ length: frames }, () => FRAME).flat(),
		0x3b
	]);
}

function webp(flags: number): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(30);
	bytes.set(ascii('RIFF0000WEBPVP8X'));
	bytes[20] = flags;
	return bytes;
}

describe('isAnimated', () => {
	it('is true only for a picture with more than one frame', async () => {
		expect(await isAnimated(new Blob([gif(2)]))).toBe(true);
		expect(await isAnimated(new Blob([gif(1)]))).toBe(false);
		expect(await isAnimated(new Blob([webp(0x12)]))).toBe(true);
		expect(await isAnimated(new Blob([webp(0x10)]))).toBe(false);
		expect(await isAnimated(new Blob(['not a picture']))).toBe(false);
	});
});
