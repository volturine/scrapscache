import { describe, expect, it } from 'vitest';
import { findVFlagRegex } from '../../scripts/iosFloor.ts';

describe('findVFlagRegex', () => {
	it('catches lowered RegExp calls with character-class parentheses and nested groups', () => {
		expect(findVFlagRegex('const re = new RegExp("[(]", "v");')).toBe(
			'line 1: new RegExp("[(]", "v")'
		);
		expect(findVFlagRegex('const re = new RegExp("^(?:a(?:b(?:c)))", "v");')).toBe(
			'line 1: new RegExp("^(?:a(?:b(?:c)))", "v")'
		);
	});

	it('catches unlowered v-flag literals, call forms, template flags, and global receivers', () => {
		expect(findVFlagRegex('const re = /[a--b]/gv;')).toBe('line 1: /[a--b]/gv');
		expect(findVFlagRegex('const re = RegExp("[a--b]", "iv");')).toBe(
			'line 1: RegExp("[a--b]", "iv")'
		);
		expect(findVFlagRegex('const re = new globalThis.RegExp("a", `v`);')).toBe(
			'line 1: new globalThis.RegExp("a", `v`)'
		);
		expect(findVFlagRegex('const re = window["RegExp"]("a", "gv");')).toBe(
			'line 1: window["RegExp"]("a", "gv")'
		);
	});

	it('allows u-flag regexes, non-flag strings, and text inside strings or comments', () => {
		expect(findVFlagRegex('const re = /[\\p{Emoji}]/gu;')).toBeNull();
		expect(findVFlagRegex('const re = new RegExp("[(]", "u");')).toBeNull();
		expect(findVFlagRegex('const note = "new RegExp(\\"[(]\\", \\"v\\")";')).toBeNull();
		expect(
			findVFlagRegex('// new RegExp("a", "v") and /[a--b]/v\nexport const ok = 1;')
		).toBeNull();
	});
});
