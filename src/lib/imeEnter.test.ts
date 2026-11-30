import { describe, expect, it } from 'vitest';
import { composing } from './imeEnter';

describe('composing', () => {
	it('is true while composing and for the Safari confirm Enter', () => {
		expect(composing(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }))).toBe(true);
		expect(composing(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229 }))).toBe(true);
	});

	it('is false for a plain Enter', () => {
		expect(composing(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13 }))).toBe(false);
	});
});
