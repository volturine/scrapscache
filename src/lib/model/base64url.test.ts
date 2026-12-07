import { describe, expect, it } from 'vitest';
import { base64urlToBytes, bytesToBase64url } from './base64url';

describe('base64url', () => {
	it('round-trips every length from 0 to 300 with random bytes', () => {
		for (let length = 0; length <= 300; length++) {
			const bytes = new Uint8Array(length);
			crypto.getRandomValues(bytes);
			expect(base64urlToBytes(bytesToBase64url(bytes))).toEqual(bytes);
		}
	});

	it('encodes the empty input as the empty string', () => {
		expect(bytesToBase64url(new Uint8Array(0))).toBe('');
		expect(base64urlToBytes('')).toEqual(new Uint8Array(0));
	});

	it('uses the url-safe alphabet and drops padding', () => {
		expect(bytesToBase64url(new Uint8Array([0xfb, 0xff]))).toBe('-_8');
		expect(bytesToBase64url(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe('-_-_');
		expect(bytesToBase64url(new Uint8Array([0x4d, 0x61]))).toBe('TWE');
		expect(base64urlToBytes('-_8')).toEqual(new Uint8Array([0xfb, 0xff]));
	});

	it('encodes a large array without exhausting the stack', () => {
		const bytes = new Uint8Array(1_000_000).fill(0xfb);
		expect(base64urlToBytes(bytesToBase64url(bytes))).toEqual(bytes);
	});

	it.each(['a!b', 'ab.c', 'ab*c', 'ab%3D'])(
		'rejects the character outside base64 in %s',
		(text) => {
			expect(() => base64urlToBytes(text)).toThrow();
		}
	);
});
