import { describe, expect, it } from 'vitest';
import type { Note } from '#lib/types.js';
import { noteNeedsDurableWrite } from '#lib/noteStorage.js';
import { testNote } from '../../tests/notes';

function note(body: string, bodyTime: number): Note {
	return testNote({
		id: 'note-1',
		title: 'A newer local title keeps the overall timestamp high',
		body,
		updatedAt: 100,
		images: [],
		fieldTimes: { title: 100, body: bodyTime }
	});
}

describe('downloaded note persistence', () => {
	it('persists a field-level merge even when the whole-note timestamp is unchanged', () => {
		const local = note('old remote field', 10);
		const merged = note('new remote field', 90);

		expect(merged.updatedAt).toBe(local.updatedAt);
		expect(noteNeedsDurableWrite(local, merged)).toBe(true);
	});
});
