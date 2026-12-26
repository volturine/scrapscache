// The bytes of the attachments a backup lists. A backup is made of what this device
// holds at that moment, and it may list an attachment whose bytes never got here.
import {
	getSyncStateEntries,
	readStoredAttachmentVersions,
	UNFINISHED_PREFIX,
	type HeldBytes
} from '#lib/db/idb.js';
import { loadCurrentAttachment } from '#lib/historyClient.js';
import { uid } from '#lib/model/index.js';
import type { SyncAccount } from '#lib/relayClient.js';
import { withinTime } from '#lib/syncRetry.js';
import type { Note, NoteImage } from '#lib/types.js';
import { attachmentIdOf, type UnfinishedAttachment } from '#lib/unfinishedAttachments.js';

/** How long a backup waits for the relay to hand over everything it still lacks. */
const RELAY_MS = 15_000;

/** What is on its way into notes of a workspace, by its key in the database. */
export type Unfinished = [key: string, item: UnfinishedAttachment][];

export function readUnfinished(pid: string): Promise<Unfinished> {
	return getSyncStateEntries<UnfinishedAttachment>(pid, UNFINISHED_PREFIX);
}

function lackingBytes(notes: Note[]): NoteImage[] {
	return notes.flatMap((note) => note.images ?? []).filter((image) => !image.dataUrl);
}

/**
 * The notes with the bytes the relay has for what they list without any. A backup is
 * made offline too, so the first thing the relay does not answer ends the asking.
 */
export async function withRelayBytes(notes: Note[], account: SyncAccount): Promise<Note[]> {
	const found = new Map<NoteImage, string>();
	await withinTime(RELAY_MS, null, async (signal) => {
		for (const image of lackingBytes(notes)) {
			const held = await loadCurrentAttachment(account, image.id, signal);
			if (held && (!image.contentHash || held.hash === image.contentHash))
				found.set(image, held.dataUrl);
		}
	}).catch(() => undefined);
	if (found.size === 0) return notes;
	return notes.map((note) => ({
		...note,
		images: (note.images ?? []).map((image) => {
			const dataUrl = found.get(image);
			return dataUrl ? { ...image, dataUrl } : image;
		})
	}));
}

/**
 * Whether what is on its way in is this attachment. A drawing that goes over the canvas
 * it was made on is known by what it was saved as.
 */
function isOnItsWay(
	[key, item]: Unfinished[number],
	image: Pick<NoteImage, 'id' | 'contentHash'>
): boolean {
	const savedAs = item.kind === 'canvas' ? item.savedAs : undefined;
	return (
		image.id === attachmentIdOf(key) || (savedAs !== undefined && image.contentHash === savedAs)
	);
}

/** How many attachments of these notes a backup of them goes without, listed yet or not. */
export function countMissing(notes: Note[], unfinished: Unfinished): number {
	const byId = new Map(notes.map((note) => [note.id, note]));
	const onTheirWay = unfinished.filter((entry) => {
		const [key, item] = entry;
		const note = byId.get(item.noteId);
		// Taken out of its note again, it is on its way nowhere.
		if (!note || note.imageTombstones?.[attachmentIdOf(key)]) return false;
		return !note.images?.some((image) => isOnItsWay(entry, image));
	});
	return lackingBytes(notes).length + onTheirWay.length;
}

/** How many attachments a backup lists that neither it nor this device has the bytes of. */
export async function countNowhere(pid: string, notes: Note[]): Promise<number> {
	const lacking = lackingBytes(notes);
	if (lacking.length === 0) return 0;
	const unfinished = await readUnfinished(pid);
	const held = new Set(
		[...(await readStoredAttachmentVersions(pid)).keys()].map((key) => key.split('::')[1])
	);
	return lacking.filter(
		(image) => !held.has(image.id) && !unfinished.some((entry) => isOnItsWay(entry, image))
	).length;
}

/**
 * What an import stores the bytes of from this device: whatever the backup lists without
 * any. A replacement clears them, and a copy would come without. `imported` are the notes
 * of `backup` in the same order, their attachments too. An attachment is looked for by
 * its own id, since an earlier restore of the same backup gave its note another. Bytes of
 * another version than the one listed are stored as the version they are, and the note
 * goes on listing its own: the relay may hold that one, and settling then takes it, or
 * lists the version held when it is nowhere.
 */
export function bytesToTake(backup: Note[], imported: Note[]): HeldBytes[] {
	return backup.flatMap((note, index) =>
		(note.images ?? []).flatMap((image, at) =>
			image.dataUrl
				? []
				: [
						{
							imageId: image.id,
							contentHash: image.contentHash,
							to: { noteId: imported[index].id, imageId: imported[index].images![at].id }
						}
					]
		)
	);
}

/**
 * What was on its way into the notes a replacement brings back, as the state that puts
 * it on its way into them under the ids they get: its original may be the only copy
 * there is. No window is at work on it any more, so the next load puts it in.
 * `imported` are the notes of `backup` in the same order.
 */
export function unfinishedUnderNewIds(
	unfinished: Unfinished,
	backup: Note[],
	imported: Note[]
): Record<string, UnfinishedAttachment> {
	return Object.fromEntries(
		unfinished.flatMap((entry) => {
			const [key, item] = entry;
			const id = attachmentIdOf(key);
			// The note that lists it, when an earlier restore gave its note another id.
			const own = backup.findIndex((note) => note.id === item.noteId);
			const index =
				own === -1
					? backup.findIndex((note) => note.images?.some((image) => isOnItsWay(entry, image)))
					: own;
			if (index === -1 || backup[index].imageTombstones?.[id]) return [];
			const noteId = imported[index].id;
			return [[`${UNFINISHED_PREFIX}${noteId}:${id}`, { ...item, noteId, owner: '' }]];
		})
	);
}

/**
 * The same for the copies an import adds, of what they list without bytes: the note it is
 * on its way into keeps its own.
 */
export function unfinishedForCopies(
	unfinished: Unfinished,
	backup: Note[],
	imported: Note[]
): Record<string, UnfinishedAttachment> {
	return Object.fromEntries(
		bytesToTake(backup, imported).flatMap(({ imageId, contentHash, to: { noteId, ...to } }) =>
			unfinished
				.filter((entry) => isOnItsWay(entry, { id: imageId, contentHash }))
				.map(([key, item]) => {
					// A drawing made over a canvas goes in beside it, so not under its id.
					const id = attachmentIdOf(key) === imageId ? to.imageId : uid();
					return [`${UNFINISHED_PREFIX}${noteId}:${id}`, { ...item, noteId, owner: '' }];
				})
		)
	);
}
