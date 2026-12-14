// The one way to change a note. Every writer (the app, imports, the MCP server)
// uses the same patch logic, so none can stamp a field it did not change: a
// stamped but unchanged field would carry a stale value past a newer edit made
// elsewhere.
import type { Note, NoteField, NoteFieldTimes, NoteImage } from './types.js';
import { stableStringify } from './stableStringify.js';
import { BodyAuthor, mergeBodies } from './bodyDoc.js';
import { NOTE_FIELDS, fieldTime, sortAttachments } from './merge.js';
import { uid } from './uid.js';
import { sameRepeat } from './reminderRepeat.js';

/** A patch's `repeat` is written with the reminder; a reminder taken away takes its repeat. */
export type NotePatch = Partial<Pick<Note, NoteField | 'trashedAt' | 'repeat'>>;

/** Who writes, and on which clock. */
export type EditContext = {
	now(): number;
	/** Breaks ties between equal field times; unique per writer. */
	writer: string;
	author: BodyAuthor;
};

export function createEditContext(now: () => number): EditContext {
	return { now, writer: uid(), author: new BodyAuthor() };
}

/**
 * Stamp a note that did not exist before: every field written by this writer at
 * the note's creation time. With nothing earlier to come after, equal times keep
 * it reading as created, not edited; its first edit stamps past them.
 */
export function stampNewNote(note: Note, writer: string): Note {
	const at = note.createdAt;
	return {
		...note,
		updatedAt: at,
		fieldTimes: Object.fromEntries(NOTE_FIELDS.map((field) => [field, at])),
		fieldWriters: Object.fromEntries(NOTE_FIELDS.map((field) => [field, writer]))
	};
}

/** Stamp fields as written now by this writer, each strictly after its previous time. */
export function touchNoteFields(note: Note, fields: NoteField[], context: EditContext): Note {
	const at = context.now();
	// Untouched fields keep the times they have now. Left implicit, they would
	// fall back to the bumped updatedAt and look as new as this edit.
	const fieldTimes: NoteFieldTimes = Object.fromEntries(
		NOTE_FIELDS.map((field) => [field, fieldTime(note, field)])
	);
	const fieldWriters = { ...note.fieldWriters };
	for (const field of fields) {
		fieldTimes[field] = Math.max(at, fieldTime(note, field) + 1);
		fieldWriters[field] = context.writer;
	}
	return {
		...note,
		updatedAt: Math.max(note.updatedAt, ...Object.values(fieldTimes)),
		fieldTimes,
		fieldWriters
	};
}

/**
 * Whether two copies of one attachment hold different content. Metadata that
 * only fills in later (hashes, sizes, loaded bytes) is not a change.
 */
function attachmentContentChanged(before: NoteImage, after: NoteImage): boolean {
	if (before.contentHash && after.contentHash) return before.contentHash !== after.contentHash;
	if (before.dataUrl && after.dataUrl) return before.dataUrl !== after.dataUrl;
	return false;
}

function sameAttachments(before: NoteImage[], after: NoteImage[]): boolean {
	if (before.length !== after.length) return false;
	const byId = new Map(before.map((image) => [image.id, image]));
	return after.every((image) => {
		const previous = byId.get(image.id);
		return !!previous && !attachmentContentChanged(previous, image);
	});
}

function sameValue(field: NoteField, note: Note, patch: NotePatch): boolean {
	switch (field) {
		case 'images':
			return sameAttachments(note.images ?? [], patch.images ?? []);
		case 'linkPreviews':
			return stableStringify(note.linkPreviews ?? []) === stableStringify(patch.linkPreviews ?? []);
		case 'secret':
			return Boolean(note.secret) === Boolean(patch.secret);
		case 'reminder': {
			const next = patchedReminder(note, patch);
			return (note.reminder ?? null) === next.reminder && sameRepeat(note.repeat, next.repeat);
		}
		default:
			return stableStringify(note[field]) === stableStringify(patch[field]);
	}
}

/** The reminder and repeat a patch leaves: a patch may change either one, or both. */
function patchedReminder(note: Note, patch: NotePatch): Pick<Note, 'reminder' | 'repeat'> {
	const reminder = 'reminder' in patch ? (patch.reminder ?? null) : (note.reminder ?? null);
	if (reminder == null) return { reminder };
	const repeat = 'repeat' in patch ? patch.repeat : note.repeat;
	return repeat ? { reminder, repeat } : { reminder };
}

/**
 * Removed attachments are remembered; a changed attachment records when its content
 * changed. Both are stamped past what they come after, like the field itself: on a
 * clock that is behind, a removal would otherwise lose to the copy it was made on,
 * and a content edit to the content it replaced.
 */
function editAttachments(note: Note, next: NoteImage[], at: number): Partial<Note> {
	const before = new Map((note.images ?? []).map((image) => [image.id, image]));
	const kept = new Set(next.map((image) => image.id));
	const imageTombstones = { ...note.imageTombstones };
	const removedAt = Math.max(at, fieldTime(note, 'images') + 1);
	for (const id of before.keys()) if (!kept.has(id)) imageTombstones[id] = removedAt;
	// An edit that still lists an attachment is putting it back, tombstone or not.
	for (const id of kept) delete imageTombstones[id];
	const images = next.map((image) => {
		const previous = before.get(image.id);
		if (!previous) return { ...image };
		// The stored copy may know more (a hash, a size) than an editor's draft of it.
		return attachmentContentChanged(previous, image)
			? { ...image, editedAt: Math.max(at, (previous.editedAt ?? previous.createdAt ?? 0) + 1) }
			: { ...previous, ...(image.dataUrl ? { dataUrl: image.dataUrl } : {}) };
	});
	return {
		images: sortAttachments(images),
		...(Object.keys(imageTombstones).length ? { imageTombstones } : {})
	};
}

/**
 * Apply a patch, stamping only the fields whose value actually changes.
 * Returns the same note object when nothing changed.
 */
export function applyNoteEdit(note: Note, patch: NotePatch, context: EditContext): Note {
	return applyDraftEdit(note, patch, context).merged;
}

/** An editor still composing may have to keep editing its own text until it can show the merge. */
export function applyDraftEdit(
	note: Note,
	patch: NotePatch,
	context: EditContext,
	bodyBase: Note = note
): { authored: Note; merged: Note } {
	const changed = NOTE_FIELDS.filter(
		(field) =>
			(field in patch || (field === 'reminder' && 'repeat' in patch)) &&
			!sameValue(field, note, patch) &&
			(field !== 'body' || patch.body !== bodyBase.body)
	);
	const trashedAt = 'trashedAt' in patch ? (patch.trashedAt ?? null) : note.trashedAt;
	if (changed.length === 0 && trashedAt === note.trashedAt) return { authored: note, merged: note };

	const next: Note = { ...note, trashedAt };
	const at = context.now();
	for (const field of changed) {
		switch (field) {
			case 'body': {
				// Diff only the document the writer saw. A diff against a newer
				// document would explicitly delete its concurrent insertions.
				const base = bodyBase.body === note.body ? note : bodyBase;
				const edited = context.author.edit(note.id, base, patch.body ?? '', {
					time: fieldTime(base, 'body'),
					writer: base.fieldWriters?.body
				});
				Object.assign(next, edited);
				break;
			}
			case 'images': {
				const attachments = editAttachments(note, patch.images ?? [], at);
				Object.assign(next, attachments);
				// Assigning does not remove a key the edit cleared.
				if (!attachments.imageTombstones) delete next.imageTombstones;
				break;
			}
			case 'secret':
				if (patch.secret) next.secret = true;
				else delete next.secret;
				break;
			case 'labels':
				next.labels = [...(patch.labels ?? [])];
				break;
			case 'reminder': {
				const { reminder, repeat } = patchedReminder(note, patch);
				next.reminder = reminder;
				if (repeat)
					next.repeat = {
						...repeat,
						...(repeat.weekdays ? { weekdays: [...repeat.weekdays] } : {})
					};
				else delete next.repeat;
				break;
			}
			case 'linkPreviews':
				if (patch.linkPreviews?.length) {
					next.linkPreviews = patch.linkPreviews.map((preview) => ({ ...preview }));
				} else delete next.linkPreviews;
				break;
			default:
				Object.assign(next, { [field]: patch[field] });
		}
	}
	const authored = touchNoteFields(next, changed, context);
	if (
		bodyBase.body === note.body ||
		!changed.includes('body') ||
		!note.bodyDoc ||
		!authored.bodyDoc
	)
		return { authored, merged: authored };
	const body = mergeBodies(
		{ body: authored.body, bodyDoc: authored.bodyDoc },
		{ body: note.body, bodyDoc: note.bodyDoc },
		'left'
	);
	return { authored, merged: { ...authored, ...body } };
}
