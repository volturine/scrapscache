import { describe, expect, it } from 'vitest';
import { buildForcePushSnapshot } from './syncForcePush';
import { applyNoteEdit, createEditContext, mergeNoteLists, withoutTombstoned } from './model';
import { syncSnapshot, type SyncSnapshot } from './syncRecords';
import type { Note } from './types';
import { photoMarker } from './photoMarker';
import { createKanbanBoard } from './kanban';

function note(id: string, title: string, at: number): Note {
	return {
		id,
		title,
		body: '',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		reminder: null,
		createdAt: 1,
		updatedAt: at,
		labels: [],
		images: []
	};
}
function snapshot(notes: Note[]): SyncSnapshot {
	return syncSnapshot({ notes });
}

describe('force push workspace', () => {
	it('overrides newer remote fields and removes cloud-only notes on the next device merge', () => {
		const local = snapshot([note('shared', 'Local wins', 10)]);
		const remote = snapshot([
			{
				...note('shared', 'Remote loses', 9000),
				body: 'old body',
				fieldTimes: { title: 10000, body: 11000 }
			},
			note('remote-only', 'Remove me', 9000)
		]);
		const forced = buildForcePushSnapshot(
			local,
			remote,
			createEditContext(() => 100)
		);
		const received = withoutTombstoned(
			mergeNoteLists(remote.notes, forced.notes),
			forced.tombstones
		);
		expect(received).toHaveLength(1);
		expect(received[0].title).toBe('Local wins');
		expect(received[0].body).toBe('');
		expect(received[0].updatedAt).toBeGreaterThan(11000);
		expect(forced.tombstones['remote-only']).toBeGreaterThan(11000);
		expect(local.notes[0].updatedAt).toBe(10);
	});
	it('replaces cloud body text and attachments that merging would otherwise keep', () => {
		const author = createEditContext(() => 50);
		const shared = applyNoteEdit(note('shared', 'Shared', 10), { body: 'base' }, author);
		const cloud = applyNoteEdit(
			shared,
			{
				body: 'base + cloud edit',
				images: [{ id: 'cloud-photo', mime: 'image/png', dataUrl: '', createdAt: 2 }]
			},
			createEditContext(() => 60)
		);
		const local = applyNoteEdit(
			shared,
			{ body: 'base + local edit' },
			createEditContext(() => 55)
		);

		const forced = buildForcePushSnapshot(
			snapshot([local]),
			snapshot([cloud]),
			createEditContext(() => 100)
		);
		const [received] = mergeNoteLists([cloud], forced.notes);
		expect(received.body).toBe('base + local edit');
		expect(received.images).toEqual([]);
	});

	it('replaces the crop another device made of a photo this one still has whole', () => {
		const photo = { id: 'photo', mime: 'image/png', dataUrl: '', createdAt: 2 };
		const whole = { ...note('shared', 'Shared', 10), images: [{ ...photo, contentHash: 'whole' }] };
		const cropped = applyNoteEdit(
			whole,
			{ images: [{ ...photo, contentHash: 'crop' }] },
			createEditContext(() => 60)
		);

		const forced = buildForcePushSnapshot(
			snapshot([whole]),
			snapshot([cropped]),
			createEditContext(() => 50)
		);
		expect(mergeNoteLists([cropped], forced.notes)[0].images?.[0].contentHash).toBe('whole');
	});

	it.each(['local', 'cloud'])(
		'keeps the existing body document when only the %s copy has one',
		(side) => {
			const documented = applyNoteEdit(
				note('shared', 'Shared', 10),
				{ body: 'alpha\nbeta\n' },
				createEditContext(() => 50)
			);
			const { bodyDoc: _bodyDoc, ...plain } = documented;
			const local = side === 'local' ? documented : plain;
			const cloud = side === 'cloud' ? documented : plain;

			const forced = buildForcePushSnapshot(
				snapshot([local]),
				snapshot([cloud]),
				createEditContext(() => 100)
			);
			expect(forced.notes[0].body).toBe('alpha\nbeta\n');
			expect(forced.notes[0].bodyDoc === documented.bodyDoc).toBe(true);
			expect(mergeNoteLists([cloud], forced.notes)[0].body).toBe('alpha\nbeta\n');
		}
	);
	it('restores a locally present note that another device permanently deleted', () => {
		const local = snapshot([note('deleted', 'Restore me', 10)]);
		const remote = { ...snapshot([]), tombstones: { deleted: 200 } };
		const forced = buildForcePushSnapshot(
			local,
			remote,
			createEditContext(() => 100)
		);
		expect(forced.notes[0].id).not.toBe('deleted');
		expect(withoutTombstoned(forced.notes, remote.tombstones)).toHaveLength(1);
		expect(forced.tombstones.deleted).toBe(200);
	});
	it('carries a returning note\u2019s photo markers and board cards over to its new ids', () => {
		const returning: Note = {
			...note('deleted', 'Restore me', 10),
			body: `Before\n${photoMarker({ id: 'shot', name: 'shot.png' })}\nAfter`,
			images: [{ id: 'shot', mime: 'image/png', dataUrl: '', createdAt: 1, name: 'shot.png' }]
		};
		const board = {
			...createKanbanBoard('Board'),
			columns: [{ id: 'column', labelId: null, order: ['deleted', 'kept'] }]
		};
		const forced = buildForcePushSnapshot(
			syncSnapshot({ notes: [returning, note('kept', 'Kept', 10)], boards: [board] }),
			{ ...snapshot([]), tombstones: { deleted: 200 } },
			createEditContext(() => 100)
		);

		const [returned] = forced.notes;
		const [photo] = returned.images!;
		expect(returned.id).not.toBe('deleted');
		expect(photo.id).not.toBe('shot');
		expect(returned.body).toBe(`Before\n${photoMarker({ id: photo.id, name: 'shot.png' })}\nAfter`);
		expect(forced.boards[0].columns[0].order).toEqual([returned.id, 'kept']);
	});
	it('publishes an empty workspace as deletions for all cloud notes', () => {
		const forced = buildForcePushSnapshot(
			snapshot([]),
			snapshot([note('cloud', 'Delete', 10)]),
			createEditContext(() => 100)
		);
		expect(forced.notes).toEqual([]);
		expect(forced.tombstones).toEqual({ cloud: 100 });
	});

	it('publishes the local library over the cloud', () => {
		const item = (id: string, updatedAt: number) => ({
			id,
			updatedAt,
			item: { id, created: 1, elements: [] }
		});
		const local = syncSnapshot({
			libraryItems: [item('mine', 5)]
		});
		const remote = syncSnapshot({
			libraryItems: [item('mine', 50), item('cloud-only', 60)]
		});
		const pushed = buildForcePushSnapshot(
			local,
			remote,
			createEditContext(() => 100)
		);
		expect(pushed.libraryItems).toEqual([{ ...item('mine', 5), updatedAt: 100 }]);
		expect(pushed.libraryTombstones).toEqual({ 'cloud-only': 100 });
	});
});
