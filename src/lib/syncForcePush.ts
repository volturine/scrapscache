import type { SyncSnapshot } from '#lib/syncRecords.js';
import {
	mergeTwoNotes,
	NOTE_FIELDS,
	retargetLocalNotes,
	touchNoteFields,
	uid,
	type EditContext
} from '#lib/model/index.js';
import { renamePhotoMarkers } from '#lib/photoMarker.js';
import type { Note } from '#lib/types.js';

/**
 * Local content over the cloud copy. Body and attachments merge rather than
 * replace, so the local version must also delete what only the cloud holds:
 * the merged body is edited back to the local text, cloud-only attachments are
 * removed, and an attachment the cloud holds in another version is stamped as
 * edited after it.
 */
function overCloudCopy(local: Note, cloud: Note | undefined, context: EditContext): Note {
	if (!cloud) return local;
	const body =
		local.bodyDoc || cloud.bodyDoc
			? context.author.edit(local.id, mergeTwoNotes(local, cloud), local.body)
			: { body: local.body };
	const at = context.now();
	const inCloud = new Map((cloud.images ?? []).map((image) => [image.id, image]));
	const images = (local.images ?? []).map((image) => {
		const other = inCloud.get(image.id);
		if (!other || other.contentHash === image.contentHash) return image;
		return { ...image, editedAt: Math.max(at, (other.editedAt ?? other.createdAt ?? 0) + 1) };
	});
	const kept = new Set(images.map((image) => image.id));
	const imageTombstones = { ...cloud.imageTombstones, ...local.imageTombstones };
	for (const image of cloud.images ?? []) if (!kept.has(image.id)) imageTombstones[image.id] = at;
	return {
		...local,
		...body,
		images,
		...(Object.keys(imageTombstones).length ? { imageTombstones } : {})
	};
}

/**
 * A note that returns under a new id has new attachment ids too. Its body's photo
 * markers follow them, or every chip would read as a missing photo; the body
 * document goes with the old text and is made again from the new one.
 */
function withMarkersFollowing(before: Note, after: Note): Note {
	const ids = new Map<string, string>();
	(before.images ?? []).forEach((image, index) => {
		const next = after.images?.[index]?.id;
		if (next && next !== image.id) ids.set(image.id, next);
	});
	const body = renamePhotoMarkers(after.body ?? '', ids);
	if (body === (after.body ?? '')) return after;
	const { bodyDoc: _document, ...rest } = after;
	return { ...rest, body };
}

/** Publish the local dataset over the observed cloud version, including field clocks and deletes. */
export function buildForcePushSnapshot(
	local: SyncSnapshot,
	remote: SyncSnapshot,
	context: EditContext
): SyncSnapshot {
	let at = context.now();
	for (const snapshot of [local, remote]) {
		for (const note of snapshot.notes) {
			at = Math.max(
				at,
				note.updatedAt + 1,
				...Object.values(note.fieldTimes ?? {}).map((time) => time + 1)
			);
		}
		for (const record of [...snapshot.labels, ...snapshot.boards, ...snapshot.libraryItems])
			at = Math.max(at, record.updatedAt + 1);
		for (const map of [
			snapshot.tombstones,
			snapshot.labelTombstones,
			snapshot.boardTombstones,
			snapshot.libraryTombstones
		]) {
			for (const time of Object.values(map)) at = Math.max(at, time + 1);
		}
	}
	const labelIds = new Map(
		local.labels.map((label) => [label.id, remote.labelTombstones[label.id] ? uid() : label.id])
	);
	const labels = local.labels.map((label) => ({
		...label,
		id: labelIds.get(label.id)!,
		updatedAt: at
	}));
	// Permanent deletes are irrevocable for an ID. Restore local versions under fresh IDs.
	const cloudNotes = new Map(remote.notes.map((note) => [note.id, note]));
	const stamp: EditContext = { ...context, now: () => at };
	const returned = retargetLocalNotes(local.notes, [], remote.tombstones, uid);
	const noteIds = new Map(local.notes.map((note, index) => [note.id, returned[index].id]));
	const notes = returned.map((returnedNote, index) => {
		const note = withMarkersFollowing(local.notes[index], returnedNote);
		return touchNoteFields(
			{
				...overCloudCopy(note, cloudNotes.get(note.id), stamp),
				labels: note.labels.map((id) => labelIds.get(id) ?? id)
			},
			NOTE_FIELDS,
			stamp
		);
	});
	const boards = local.boards.map((board) => ({
		...board,
		id: remote.boardTombstones[board.id] ? uid() : board.id,
		updatedAt: at,
		columns: board.columns.map((column) => ({
			...column,
			labelId: column.labelId ? (labelIds.get(column.labelId) ?? column.labelId) : null,
			// Cards follow a note that returned under a new id.
			order: column.order.map((id) => noteIds.get(id) ?? id)
		})),
		backlogFilter: {
			...board.backlogFilter,
			labelIds: board.backlogFilter.labelIds.map((id) => labelIds.get(id) ?? id)
		},
		noteFilter: {
			...board.noteFilter,
			labelIds: board.noteFilter.labelIds.map((id) => labelIds.get(id) ?? id)
		}
	}));
	const libraryItems = local.libraryItems.map((entry) => ({ ...entry, updatedAt: at }));
	function deletions(
		localMap: Record<string, number>,
		remoteMap: Record<string, number>,
		current: { id: string }[],
		previous: { id: string }[]
	) {
		const ids = new Set(current.map((record) => record.id));
		const result = { ...localMap, ...remoteMap };
		for (const record of previous) if (!ids.has(record.id)) result[record.id] = at;
		for (const id of ids) delete result[id];
		return result;
	}
	const tombstones = deletions(local.tombstones, remote.tombstones, notes, remote.notes);
	return {
		notes,
		labels,
		boards,
		tombstones,
		labelTombstones: deletions(
			local.labelTombstones,
			remote.labelTombstones,
			labels,
			remote.labels
		),
		boardTombstones: deletions(
			local.boardTombstones,
			remote.boardTombstones,
			boards,
			remote.boards
		),
		// Library items are last-write-wins by id, so a later version outlives any delete.
		libraryItems,
		libraryTombstones: deletions(
			local.libraryTombstones,
			remote.libraryTombstones,
			libraryItems,
			remote.libraryItems
		)
	};
}
