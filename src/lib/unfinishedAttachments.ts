// What is on its way into a note and not in it yet: photos and files still being
// converted, and the drawing on the open canvas. Kept in the workspace's own database,
// so an app stopped part-way puts it in the note at its next start. Never leaves the
// device: it reaches the relay only as the encrypted attachment it becomes.
import { storableScene, type CanvasScene } from './canvasAttachment.js';
import {
	deleteSyncState,
	getSyncStateEntries,
	mergeWorkspaceState,
	UNFINISHED_PREFIX
} from './db/idb.js';
import { canvasFromScene } from './excalidrawFile.js';
import type { ImageQuality } from './imageOptimize.js';
import { isTombstoned, uid } from './model/index.js';
import { fileToNoteImage, MAX_ATTACHMENT_BYTES } from './noteImages.js';
import { NOTE_IDB, sanitizeTombstones } from './syncTombstones.js';
import type { NoteImage } from './types.js';

const LOCK_PREFIX = 'scrapscache-unfinished-attachments:';
/** A photo that stops the app each time it is converted is let go after this many starts. */
const MAX_STOPS = 3;
/**
 * Set for an attachment while it is converted, so one still there at a start stopped the
 * app: how many times in a row. Not in its entry: taking it out has to work on a full
 * disk, or a photo that only could not be saved would be let go of.
 */
const CONVERTING_PREFIX = 'scrapscache-converting:';

type Work =
	| { kind: 'file'; name: string; type: string; bytes: Uint8Array; quality: ImageQuality }
	| {
			kind: 'canvas';
			name: string;
			scene: CanvasScene;
			/** The content hash it was last being saved into the note under, if it was. */
			savedAs?: string;
	  };

export type UnfinishedAttachment = Work & {
	noteId: string;
	/** The window at work on it, if any. While that window lives, no other takes it over. */
	owner: string;
	/** When it was accepted, which is also the order it goes into the note in. */
	at: number;
};

const windowId = uid();
let holding = false;
let lastAt = 0;
/** The entries this window is at work on, or could not finish, and the note each is for. */
const atWork = new Map<string, string>();

/** Whether something is still on its way into this note: a blank one is then not to be dropped. */
export function isAwaitingAttachment(noteId: string): boolean {
	return [...atWork.values()].includes(noteId);
}

/**
 * Write an entry, unless its note was deleted for good meanwhile: the delete took the
 * note's entries with it, and one written after that would leave its bytes behind.
 */
async function put(pid: string, key: string, item: UnfinishedAttachment): Promise<void> {
	await mergeWorkspaceState(pid, [NOTE_IDB], (current) => ({
		value: isTombstoned(item.noteId, sanitizeTombstones(current[NOTE_IDB])) ? {} : { [key]: item }
	}));
}

function forget(pid: string, key: string): Promise<void> {
	atWork.delete(key);
	return deleteSyncState(pid, key).catch(() => undefined);
}

/** The id an entry's attachment has in its note, however often putting it there is started over. */
export function attachmentIdOf(key: string): string {
	return key.slice(key.lastIndexOf(':') + 1);
}

/** Mark this window as alive for as long as it is open. The browser lets go with the page. */
function holdWindowLock(): void {
	const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
	if (holding || !locks?.request) return;
	holding = true;
	void locks
		.request(`${LOCK_PREFIX}${windowId}`, () => new Promise<never>(() => undefined))
		.catch(() => undefined);
}

async function isWindowLive(owner: string): Promise<boolean> {
	if (owner === windowId) return true;
	const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
	if (!locks?.request) return false;
	return locks
		.request(`${LOCK_PREFIX}${owner}`, { ifAvailable: true }, (lock) => !lock)
		.catch(() => false);
}

function begin(noteId: string): { key: string; owner: string; at: number } {
	holdWindowLock();
	lastAt = Math.max(Date.now(), lastAt + 1);
	const key = `${UNFINISHED_PREFIX}${noteId}:${uid()}`;
	atWork.set(key, noteId);
	return { key, owner: windowId, at: lastAt };
}

/** Accepted files, kept until they are in the note. */
export type KeptFiles = {
	/** Settles once the device holds them, or could not take them. */
	saved: Promise<unknown>;
	/** The id a file has as an attachment: what is left of it here is then known to be in the note. */
	idOf(file: File): string | undefined;
	/** Let them go, all but the ones it is given: those are tried again at the next start. */
	release(failed?: readonly File[]): Promise<void>;
};

/**
 * Keep accepted files until they are in the note. Going away, Safari fails every read
 * under way, so a failure need not be the file's fault. A device with no room for them
 * adds them all the same, only without this to fall back on.
 */
export function keepFiles(
	pid: string,
	noteId: string,
	files: readonly File[],
	quality: ImageQuality
): KeptFiles {
	const kept = files.map((file) => {
		const { key, owner, at } = begin(noteId);
		const saved = file
			.arrayBuffer()
			.then((buffer) =>
				put(pid, key, {
					kind: 'file',
					name: file.name,
					type: file.type,
					bytes: new Uint8Array(buffer),
					quality,
					noteId,
					owner,
					at
				})
			)
			.then(
				() => true,
				() => false
			);
		return { file, key, saved };
	});
	return {
		saved: Promise.all(kept.map(({ saved }) => saved)),
		idOf(file) {
			const entry = kept.find((candidate) => candidate.file === file);
			return entry && attachmentIdOf(entry.key);
		},
		async release(failed = []) {
			await Promise.all(
				kept.map(async ({ file, key, saved }) => {
					// A blank note is not dropped while the device holds the original for it.
					if (!(await saved) || !failed.includes(file)) await forget(pid, key);
				})
			);
		}
	};
}

/** Keeps the drawing on one open canvas, as last given, until it is saved or thrown away. */
export function keepDrawing(pid: string, noteId: string, name: string) {
	const { key, owner, at } = begin(noteId);
	const keep = (scene: CanvasScene, owner: string, savedAs?: string): Promise<void> =>
		put(pid, key, {
			kind: 'canvas',
			name,
			scene: storableScene(scene),
			...(savedAs ? { savedAs } : {}),
			noteId,
			owner,
			at
		}).catch(() => undefined);
	return {
		/** `savedAs` is its content hash when the note is about to get it, or got it, as it is. */
		save: (scene: CanvasScene, savedAs?: string) => keep(scene, owner, savedAs),
		clear: () => forget(pid, key),
		/** The canvas was taken down with nothing said about the drawing: it goes into the note. */
		leave: (scene: CanvasScene, savedAs?: string) => keep(scene, '', savedAs)
	};
}

/** What windows that are gone left unfinished, in the order it was accepted. */
export async function abandonedAttachments(
	pid: string
): Promise<{ key: string; item: UnfinishedAttachment }[]> {
	const entries = await getSyncStateEntries<UnfinishedAttachment>(pid, UNFINISHED_PREFIX);
	const abandoned: { key: string; item: UnfinishedAttachment }[] = [];
	for (const [key, item] of entries) {
		if (!(await isWindowLive(item.owner))) abandoned.push({ key, item });
	}
	return abandoned.sort((a, b) => a.item.at - b.item.at);
}

/** Whether the device still holds something for this note, whichever window is at work on it. */
export async function hasUnfinished(pid: string, noteId: string): Promise<boolean> {
	return (await getSyncStateEntries(pid, `${UNFINISHED_PREFIX}${noteId}:`)).length > 0;
}

/**
 * Finish what is unfinished in one window at a time. A browser that brings back two
 * starts both at once: each would add the attachments, and write their lines in the text
 * into the other's. The one that comes second leaves all of it to the first.
 */
export async function inOneWindow(pid: string, work: () => Promise<void>): Promise<void> {
	const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
	if (!locks?.request) return work();
	await locks.request(`${LOCK_PREFIX}finish:${pid}`, { ifAvailable: true }, (lock) =>
		lock ? work() : undefined
	);
}

/** The attachment this becomes, under the entry's own id; null when there is nothing to add. */
export async function finishAttachment(
	pid: string,
	key: string,
	item: UnfinishedAttachment
): Promise<NoteImage | null> {
	const id = attachmentIdOf(key);
	const converting = `${CONVERTING_PREFIX}${id}`;
	const stops = Number(localStorage.getItem(converting));
	if (stops >= MAX_STOPS) {
		localStorage.removeItem(converting);
		return null;
	}
	holdWindowLock();
	atWork.set(key, item.noteId);
	try {
		localStorage.setItem(converting, String(stops + 1));
	} catch {
		// No room to count in is no reason to keep the photo out of its note.
	}
	try {
		await put(pid, key, { ...item, owner: windowId });
		if (item.kind === 'canvas') {
			return item.scene.elements.length > 0
				? { ...(await canvasFromScene(item.scene, item.name)), id }
				: null;
		}
		const file = new File([item.bytes.slice()], item.name, { type: item.type });
		const image = await fileToNoteImage(file, item.quality);
		return (image.byteSize ?? 0) > MAX_ATTACHMENT_BYTES ? null : { ...image, id };
	} finally {
		// The app is still here, whether it could be converted or not.
		localStorage.removeItem(converting);
	}
}

export { forget as dropUnfinished };
