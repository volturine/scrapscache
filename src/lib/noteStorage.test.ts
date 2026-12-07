import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	NOTES_MIRROR_KEY,
	noteForLocalStorage,
	readNotesMirror,
	writeNotesMirror
} from './noteStorage';
import { mergeNoteLists } from './model';
import type { Note } from './types';
import { TEST_WORKSPACE } from '../tests/workspace';

describe('fast-boot note mirror', () => {
	afterEach(() => {
		localStorage.clear();
		vi.restoreAllMocks();
	});

	it('keeps image refs and drops only the bytes', () => {
		const note: Note = {
			id: 'n1',
			title: 'Photo',
			body: '',
			color: 'default',
			pinned: false,
			archived: false,
			trashed: false,
			trashedAt: null,
			createdAt: 1,
			updatedAt: 2,
			reminder: null,
			labels: [],
			images: [
				{
					id: 'pic',
					mime: 'image/jpeg',
					dataUrl: 'data:image/jpeg;base64,abc',
					contentHash: 'hash',
					createdAt: 1,
					thumbUrl: 'data:image/jpeg;base64,thumb'
				}
			]
		};
		const mirrored = noteForLocalStorage(note);
		expect(mirrored.images).toEqual([
			expect.objectContaining({
				id: 'pic',
				mime: 'image/jpeg',
				contentHash: 'hash'
			})
		]);
		expect(mirrored.images?.[0]).not.toHaveProperty('thumbUrl');
		expect(JSON.stringify(mirrored).includes('data:image/jpeg;base64')).toBe(false);
	});

	it('mirrors every note, not a recent subset', () => {
		const notes = Array.from({ length: 51 }, (_, index) => ({
			id: `n${index}`,
			title: `Note ${index}`,
			body: '',
			color: 'default' as const,
			pinned: false,
			archived: false,
			trashed: false,
			trashedAt: null,
			createdAt: index,
			updatedAt: index,
			reminder: null,
			labels: []
		}));
		writeNotesMirror(notes, TEST_WORKSPACE);
		expect(readNotesMirror(TEST_WORKSPACE).map((item) => item.id)).toEqual(
			notes.map((item) => item.id)
		);
	});

	it('reads a note saved twice in the copy as one note', () => {
		const note = (id: string): Note => ({
			id,
			title: '',
			body: id,
			color: 'default',
			pinned: false,
			archived: false,
			trashed: false,
			trashedAt: null,
			createdAt: 1,
			updatedAt: 1,
			reminder: null,
			labels: []
		});
		writeNotesMirror([note('a'), note('b'), note('b'), note('c')], TEST_WORKSPACE);

		expect(readNotesMirror(TEST_WORKSPACE, {}).map((item) => item.id)).toEqual(['a', 'b', 'c']);
	});

	it('never writes thumbs or photo bytes into the notes mirror', () => {
		const note: Note = {
			id: 'n1',
			title: 'Photo',
			body: '',
			color: 'default',
			pinned: false,
			archived: false,
			trashed: false,
			trashedAt: null,
			createdAt: 1,
			updatedAt: 2,
			reminder: null,
			labels: [],
			images: [
				{
					id: 'pic',
					mime: 'image/jpeg',
					dataUrl: 'data:image/jpeg;base64,abc',
					contentHash: 'hash',
					createdAt: 1,
					thumbUrl: 'data:image/jpeg;base64,thumb'
				}
			]
		};
		writeNotesMirror([note], TEST_WORKSPACE);
		const stored = JSON.parse(
			localStorage.getItem(`${NOTES_MIRROR_KEY}:${TEST_WORKSPACE}`) || '[]'
		) as Array<{
			images?: Array<{ thumbUrl?: string; dataUrl?: string }>;
		}>;
		expect(stored[0]?.images?.[0]?.thumbUrl).toBeUndefined();
		expect(stored[0]?.images?.[0]?.dataUrl).toBeUndefined();
		expect(readNotesMirror(TEST_WORKSPACE)[0]?.id).toBe('n1');
		expect(readNotesMirror(TEST_WORKSPACE)[0]?.images?.[0]?.id).toBe('pic');
	});

	it('strips link-preview media from the notes mirror but keeps text fields', () => {
		const note: Note = {
			id: 'n1',
			title: 'Link',
			body: 'https://example.com',
			color: 'default',
			pinned: false,
			archived: false,
			trashed: false,
			trashedAt: null,
			createdAt: 1,
			updatedAt: 2,
			reminder: null,
			labels: [],
			images: [],
			fieldTimes: { linkPreviews: 2, title: 2 },
			linkPreviews: [
				{
					url: 'https://example.com',
					hostname: 'example.com',
					title: 'Example',
					description: 'A page',
					image: 'data:image/png;base64,AAAA',
					icon: 'data:image/png;base64,BBBB'
				}
			]
		};
		writeNotesMirror([note], TEST_WORKSPACE);
		expect(readNotesMirror(TEST_WORKSPACE)[0]?.linkPreviews?.[0]).toEqual({
			url: 'https://example.com',
			hostname: 'example.com',
			title: 'Example',
			description: 'A page'
		});
		expect(localStorage.getItem(`${NOTES_MIRROR_KEY}:${TEST_WORKSPACE}`)).not.toContain('base64');

		const merged = mergeNoteLists(readNotesMirror(TEST_WORKSPACE), [note])[0];
		expect(merged?.linkPreviews?.[0]?.url).toBe('https://example.com');
	});
});
