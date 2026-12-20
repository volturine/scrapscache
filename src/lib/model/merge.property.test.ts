import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { assertNoteInvariants } from '#lib/invariants.js';
import { BodyAuthor } from './bodyDoc.js';
import {
	fieldTime,
	isTombstoned,
	mergeLabelLists,
	mergeNoteLists,
	mergeTwoLabels,
	mergeTwoNotes,
	NOTE_FIELDS,
	pickLatest,
	retargetLocalNotes,
	withoutTombstoned
} from './merge.js';
import type { ReminderRepeat } from './reminderRepeat.js';
import { stableStringify } from './stableStringify.js';
import type { Label, Note, NoteColor, NoteField, NoteFieldTimes, NoteImage } from './types.js';

const COLORS: NoteColor[] = [
	'default',
	'red',
	'orange',
	'yellow',
	'green',
	'teal',
	'blue',
	'darkblue',
	'purple',
	'pink',
	'brown',
	'gray'
];

const WRITERS = ['dev-a', 'dev-b', 'dev-c', undefined] as const;

const repeatArb: fc.Arbitrary<ReminderRepeat> = fc.record({
	unit: fc.constantFrom<'day' | 'week' | 'month' | 'year'>('day', 'week', 'month', 'year'),
	every: fc.integer({ min: 1, max: 12 }),
	zone: fc.constantFrom('UTC', 'Europe/Bratislava', 'America/New_York')
});

const imageArb: fc.Arbitrary<NoteImage> = fc
	.record({
		id: fc.constantFrom('img-1', 'img-2', 'img-3'),
		mime: fc.constantFrom('image/png', 'image/jpeg'),
		createdAt: fc.integer({ min: 1, max: 500 }),
		editedAt: fc.option(fc.integer({ min: 1, max: 1_000 }), { nil: undefined }),
		contentHash: fc.constantFrom('hash-a', 'hash-b'),
		dataUrl: fc.constantFrom('', 'data:image/png;base64,AA==')
	})
	.map(({ editedAt, ...rest }) => (editedAt !== undefined ? { ...rest, editedAt } : rest));

function noteArb(fixedId = 'note-1'): fc.Arbitrary<Note> {
	return fc
		.record({
			title: fc.string({ maxLength: 24 }),
			body: fc.string({ maxLength: 40 }),
			color: fc.constantFrom(...COLORS),
			pinned: fc.boolean(),
			archived: fc.boolean(),
			trashed: fc.boolean(),
			secret: fc.boolean(),
			createdAt: fc.integer({ min: 1, max: 1_000 }),
			updatedAt: fc.integer({ min: 1, max: 2_000 }),
			reminder: fc.option(fc.integer({ min: 1_000, max: 9_000 }), { nil: null }),
			repeat: fc.option(repeatArb, { nil: undefined }),
			labels: fc.uniqueArray(fc.constantFrom('lbl-1', 'lbl-2', 'lbl-3'), { maxLength: 3 }),
			images: fc.uniqueArray(imageArb, { selector: (i) => i.id, maxLength: 3 }),
			imageTombstones: fc.dictionary(
				fc.constantFrom('img-1', 'img-2', 'img-3'),
				fc.integer({ min: 1, max: 2_000 })
			),
			fieldTimes: fc.record(
				Object.fromEntries(
					NOTE_FIELDS.map((field) => [field, fc.integer({ min: 1, max: 2_000 })])
				) as Record<NoteField, fc.Arbitrary<number>>
			),
			fieldWriters: fc.record(
				Object.fromEntries(
					NOTE_FIELDS.map((field) => [field, fc.constantFrom(...WRITERS)])
				) as Record<NoteField, fc.Arbitrary<string | undefined>>
			)
		})
		.map((raw) => {
			const fieldWriters: Partial<Record<NoteField, string>> = {};
			for (const field of NOTE_FIELDS) {
				const w = raw.fieldWriters[field];
				if (w) fieldWriters[field] = w;
			}
			const imageTombstones = Object.keys(raw.imageTombstones).length
				? raw.imageTombstones
				: undefined;
			const maxFieldTime = Math.max(raw.updatedAt, ...Object.values(raw.fieldTimes));
			const trashedAt = raw.trashed ? raw.fieldTimes.trashed : null;
			return {
				id: fixedId,
				title: raw.title,
				body: raw.body,
				color: raw.color,
				pinned: raw.pinned,
				archived: raw.archived,
				trashed: raw.trashed,
				trashedAt,
				...(raw.secret ? { secret: true } : {}),
				createdAt: Math.min(raw.createdAt, maxFieldTime),
				updatedAt: maxFieldTime,
				reminder: raw.reminder,
				...(raw.reminder !== null && raw.repeat ? { repeat: raw.repeat } : {}),
				labels: raw.labels,
				images: raw.images,
				...(imageTombstones ? { imageTombstones } : {}),
				fieldTimes: raw.fieldTimes as NoteFieldTimes,
				...(Object.keys(fieldWriters).length ? { fieldWriters } : {})
			};
		});
}

const labelArb = (fixedId = 'lbl-1'): fc.Arbitrary<Label> =>
	fc
		.record({
			name: fc.string({ minLength: 1, maxLength: 20 }),
			createdAt: fc.integer({ min: 1, max: 1_000 }),
			updatedAt: fc.integer({ min: 1, max: 2_000 }),
			writer: fc.constantFrom(...WRITERS)
		})
		.map(({ writer, ...rest }) => ({
			id: fixedId,
			...rest,
			...(writer ? { writer } : {})
		}));

/** Independent reference specification for scalar LWW field resolution. */
function referenceScalarWinner<T>(
	left: { value: T; time: number; writer?: string },
	right: { value: T; time: number; writer?: string }
): T {
	if (left.time !== right.time) return left.time > right.time ? left.value : right.value;
	const lw = left.writer ?? '';
	const rw = right.writer ?? '';
	if (lw !== rw) return lw > rw ? left.value : right.value;
	return stableStringify(left.value) >= stableStringify(right.value) ? left.value : right.value;
}

describe('merge algebraic properties (fast-check)', () => {
	it('pickLatest is commutative, idempotent, and associative', () => {
		const sideArb = fc
			.record({
				value: fc.oneof(
					fc.string({ maxLength: 10 }),
					fc.integer({ min: -50, max: 50 }),
					fc.boolean()
				),
				time: fc.integer({ min: 0, max: 10 }),
				writer: fc.constantFrom(...WRITERS)
			})
			.map(({ writer, ...rest }) => (writer ? { ...rest, writer } : rest));

		fc.assert(
			fc.property(sideArb, sideArb, sideArb, (a, b, c) => {
				expect(pickLatest(a, b)).toEqual(pickLatest(b, a));
				expect(pickLatest(a, a)).toEqual(a);
				expect(pickLatest(pickLatest(a, b), c)).toEqual(pickLatest(a, pickLatest(b, c)));
			}),
			{ numRuns: 300 }
		);
	});

	it('mergeTwoNotes is commutative, idempotent, preserves invariants, and matches scalar LWW spec', () => {
		fc.assert(
			fc.property(noteArb(), noteArb(), (a, b) => {
				const ab = mergeTwoNotes(a, b);
				const ba = mergeTwoNotes(b, a);
				assertNoteInvariants(ab);
				assertNoteInvariants(ba);
				expect(ab).toEqual(ba);

				const aa = mergeTwoNotes(a, { ...a });
				const aaa = mergeTwoNotes(aa, a);
				expect(aaa).toEqual(aa);

				// Differential check against independent LWW reference for scalar fields
				for (const field of ['title', 'color', 'pinned', 'archived', 'trashed'] as const) {
					const expected = referenceScalarWinner(
						{ value: a[field], time: fieldTime(a, field), writer: a.fieldWriters?.[field] },
						{ value: b[field], time: fieldTime(b, field), writer: b.fieldWriters?.[field] }
					);
					expect(ab[field]).toEqual(expected);
				}
			}),
			{ numRuns: 200 }
		);
	});

	it('mergeTwoNotes converges identically across all 3-way merge orders for scalar & CRDT bodies', () => {
		const editStepArb = fc.string({ maxLength: 16 });
		fc.assert(
			fc.property(
				fc.string({ maxLength: 16 }),
				editStepArb,
				editStepArb,
				editStepArb,
				noteArb(),
				noteArb(),
				noteArb(),
				(initialBody, editA, editB, editC, baseA, baseB, baseC) => {
					// Three devices start from the same Yjs body base and make concurrent edits
					const seedAuthor = new BodyAuthor();
					const origin = seedAuthor.edit('note-1', { body: initialBody }, initialBody, {
						time: 10,
						writer: 'origin'
					});
					const authorA = new BodyAuthor();
					const authorB = new BodyAuthor();
					const authorC = new BodyAuthor();

					const a: Note = {
						...baseA,
						...authorA.edit('note-1', origin, `${initialBody}${editA}`),
						imageTombstones: undefined,
						images: []
					};
					const b: Note = {
						...baseB,
						...authorB.edit('note-1', origin, `${editB}${initialBody}`),
						imageTombstones: undefined,
						images: []
					};
					const c: Note = {
						...baseC,
						...authorC.edit('note-1', origin, `${initialBody}:${editC}`),
						imageTombstones: undefined,
						images: []
					};

					const ab_c = mergeTwoNotes(mergeTwoNotes(a, b), c);
					const a_bc = mergeTwoNotes(a, mergeTwoNotes(b, c));
					const ca_b = mergeTwoNotes(mergeTwoNotes(c, a), b);

					expect(ab_c.body).toBe(a_bc.body);
					expect(ab_c.body).toBe(ca_b.body);
					expect({ ...ab_c, bodyDoc: undefined }).toEqual({ ...a_bc, bodyDoc: undefined });
					expect({ ...ab_c, bodyDoc: undefined }).toEqual({ ...ca_b, bodyDoc: undefined });
				}
			),
			{ numRuns: 75 }
		);
	});

	it('mergeTwoLabels and mergeLabelLists are commutative, associative, and idempotent', () => {
		fc.assert(
			fc.property(labelArb(), labelArb(), labelArb(), (a, b, c) => {
				expect(mergeTwoLabels(a, b)).toEqual(mergeTwoLabels(b, a));
				expect(mergeTwoLabels(a, a)).toEqual(a);
				expect(mergeTwoLabels(mergeTwoLabels(a, b), c)).toEqual(
					mergeTwoLabels(a, mergeTwoLabels(b, c))
				);

				const list1 = mergeLabelLists([a], [b, c]).toSorted((x, y) => x.id.localeCompare(y.id));
				const list2 = mergeLabelLists([c, b], [a]).toSorted((x, y) => x.id.localeCompare(y.id));
				expect(list1).toEqual(list2);
			}),
			{ numRuns: 150 }
		);
	});

	it('retargetLocalNotes eliminates all note and attachment collisions with remote state and tombstones', () => {
		fc.assert(
			fc.property(
				fc.uniqueArray(fc.constantFrom('n1', 'n2', 'n3', 'n4'), { maxLength: 4 }),
				fc.uniqueArray(fc.constantFrom('n1', 'n2', 'n3', 'n4'), { maxLength: 4 }),
				fc.dictionary(fc.constantFrom('n1', 'n2', 'n3', 'n4'), fc.integer({ min: 1, max: 100 })),
				(localIds, remoteIds, remoteTombstones) => {
					const make = (id: string, imgId: string): Note => ({
						id,
						title: `title-${id}`,
						body: '',
						color: 'default',
						pinned: false,
						archived: false,
						trashed: false,
						trashedAt: null,
						createdAt: 1,
						updatedAt: 1,
						reminder: null,
						labels: [],
						images: [{ id: imgId, mime: 'image/png', dataUrl: '', createdAt: 1 }]
					});
					const local = localIds.map((id) => make(id, `img-${id}`));
					const remote = remoteIds.map((id) => make(id, `img-${id}`));
					let seq = 0;
					const retargeted = retargetLocalNotes(
						local,
						remote,
						remoteTombstones,
						() => `fresh-${++seq}`
					);

					expect(retargeted).toHaveLength(local.length);
					const remoteNoteSet = new Set(remote.map((n) => n.id));
					const remoteImgSet = new Set(remote.flatMap((n) => (n.images ?? []).map((i) => i.id)));
					for (const note of retargeted) {
						expect(remoteNoteSet.has(note.id)).toBe(false);
						expect(isTombstoned(note.id, remoteTombstones)).toBe(false);
						for (const img of note.images ?? []) {
							expect(remoteImgSet.has(img.id)).toBe(false);
						}
					}
					// Merging after retargeting preserves every local note's title
					const merged = withoutTombstoned(mergeNoteLists(remote, retargeted), remoteTombstones);
					for (const note of retargeted) {
						expect(merged.some((m) => m.id === note.id && m.title === note.title)).toBe(true);
					}
				}
			),
			{ numRuns: 150 }
		);
	});
});
