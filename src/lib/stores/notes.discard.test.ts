import { describe, expect, it } from 'vitest';
import type { Note } from '#lib/types.js';
import { noteIsBlank } from './notes.svelte';
import { testNote } from '../../tests/notes';

function note(partial: Partial<Note> = {}): Note {
	return testNote({ id: 'note-1', title: '', ...partial });
}

describe('noteIsBlank', () => {
	it('keeps a canvas-only note after full scene bytes leave memory', () => {
		expect(
			noteIsBlank(
				note({
					images: [
						{
							id: 'canvas-1',
							mime: 'application/vnd.scrapscache.canvas+json',
							dataUrl: '',
							thumbUrl: 'data:image/webp;base64,AA==',
							createdAt: 1,
							contentHash: 'hash'
						}
					]
				})
			)
		).toBe(false);
	});
});
