import { describe, expect, it } from 'vitest';
import { shortcutLetter } from './shortcutLetter.js';

describe('shortcutLetter', () => {
	it('is the letter the key types', () => {
		expect(shortcutLetter({ key: 'k', code: 'KeyK' })).toBe('k');
		expect(shortcutLetter({ key: 'Z', code: 'KeyZ' })).toBe('z');
		// Dvorak: F is typed with the key a US keyboard has Y on.
		expect(shortcutLetter({ key: 'f', code: 'KeyY' })).toBe('f');
		expect(shortcutLetter({ key: 'u', code: 'KeyF' })).toBe('u');
	});

	it('goes by the place of a key without a Latin letter', () => {
		expect(shortcutLetter({ key: 'л', code: 'KeyK' })).toBe('k');
		expect(shortcutLetter({ key: 'я', code: 'KeyZ' })).toBe('z');
		expect(shortcutLetter({ key: 'ƒ', code: 'KeyF' })).toBe('f');
	});

	it('is none for a key that is not a letter', () => {
		expect(shortcutLetter({ key: 'Enter', code: 'Enter' })).toBeNull();
		expect(shortcutLetter({ key: ';', code: 'KeyZ' })).toBeNull();
		expect(shortcutLetter({ key: 'é', code: 'Digit2' })).toBeNull();
	});
});
