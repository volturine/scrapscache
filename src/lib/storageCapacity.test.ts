import { describe, expect, it } from 'vitest';
import type { Note } from '#lib/types.js';
import {
	attachmentStorageBytes,
	dataUrlByteLength,
	replacementFitsStorage
} from './storageCapacity';
import { testNote } from '../tests/notes';

const note: Note = testNote({
	id: 'cloud',
	title: '',
	images: [
		{ id: 'image', mime: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,AAAAAA==', createdAt: 1 }
	]
});

describe('fresh-device replacement storage preflight', () => {
	it('counts decoded attachment bytes without allocating Blob copies', () => {
		expect(dataUrlByteLength('data:image/jpeg;base64,AAAAAA==')).toBe(4);
		expect(attachmentStorageBytes([note])).toBe(4);
	});

	it('rejects a replacement that cannot fit before destructive storage writes', () => {
		expect(replacementFitsStorage([note], { usage: 99, quota: 100 })).toBe(false);
		expect(replacementFitsStorage([note], { usage: 0, quota: 3_000 })).toBe(true);
	});
});
