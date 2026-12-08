import { describe, expect, it } from 'vitest';
import { assertNoteInvariants, assertOpaqueDeltaPayload, InvariantError } from '#lib/invariants.js';
import type { Note } from '#lib/types.js';

function baseNote(overrides: Partial<Note> = {}): Note {
	return {
		id: 'note-1',
		title: 'Hello',
		body: 'World',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 100,
		updatedAt: 100,
		reminder: null,
		labels: [],
		...overrides
	};
}

describe('runtime invariants', () => {
	it('accepts valid opaque sync delta payloads', () => {
		expect(() =>
			assertOpaqueDeltaPayload(
				[
					{
						id: 'env-1',
						slot: 'a9f3b8c1d2e4',
						expectedId: null,
						ciphertext: 'YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo'
					}
				],
				[{ id: 'env-0', slot: 'deadbeef1234' }]
			)
		).not.toThrow();
	});

	it('rejects plaintext fields, raw JSON ciphertext, or cleartext record keys in relay payloads', () => {
		expect(() =>
			assertOpaqueDeltaPayload(
				[
					{
						id: 'env-1',
						slot: 'a9f3b8c1d2e4',
						expectedId: null,
						ciphertext: 'YWJj',
						title: 'secret note'
					}
				],
				[]
			)
		).toThrow(InvariantError);

		expect(() =>
			assertOpaqueDeltaPayload(
				[
					{
						id: 'env-1',
						slot: 'note:123',
						expectedId: null,
						ciphertext: 'YWJj'
					}
				],
				[]
			)
		).toThrow(InvariantError);

		expect(() =>
			assertOpaqueDeltaPayload(
				[
					{
						id: 'env-1',
						slot: 'a9f3b8c1d2e4',
						expectedId: null,
						ciphertext: '{"kind":"note","value":{}}'
					}
				],
				[]
			)
		).toThrow(InvariantError);

		expect(() => assertOpaqueDeltaPayload([], [{ id: 'env-0', slot: 'profile-meta' }])).toThrow(
			InvariantError
		);
	});

	it('validates note structural invariants', () => {
		expect(() => assertNoteInvariants(baseNote())).not.toThrow();
		expect(() => assertNoteInvariants(baseNote({ trashed: false, trashedAt: 500 }))).toThrow(
			InvariantError
		);
		expect(() =>
			assertNoteInvariants(
				baseNote({ reminder: null, repeat: { unit: 'day', every: 1, zone: 'UTC' } })
			)
		).toThrow(InvariantError);
		expect(() =>
			assertNoteInvariants(
				baseNote({
					images: [
						{ id: 'img-1', mime: 'image/png', dataUrl: '', createdAt: 1 },
						{ id: 'img-1', mime: 'image/png', dataUrl: '', createdAt: 2 }
					]
				})
			)
		).toThrow(InvariantError);
	});
});
