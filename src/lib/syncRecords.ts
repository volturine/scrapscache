import { boardOutlives, type KanbanBoard } from '#lib/kanban.js';
import type { Label, Note, NoteImage } from '#lib/types.js';
import { sha256 } from '#lib/syncHash.js';
import { isCanvasLibraryEntry, type CanvasLibraryEntry } from '#lib/canvasLibrary.js';
import { isReadableBodyDoc } from './model/bodyDoc.js';

/** Everything of a workspace that syncs. */
export type SyncSnapshot = {
	notes: Note[];
	labels: Label[];
	boards: KanbanBoard[];
	tombstones: Record<string, number>;
	labelTombstones: Record<string, number>;
	boardTombstones: Record<string, number>;
	libraryItems: CanvasLibraryEntry[];
	libraryTombstones: Record<string, number>;
};

export function syncSnapshot(parts: Partial<SyncSnapshot> = {}): SyncSnapshot {
	return {
		notes: [],
		labels: [],
		boards: [],
		tombstones: {},
		labelTombstones: {},
		boardTombstones: {},
		libraryItems: [],
		libraryTombstones: {},
		...parts
	};
}

/** Note image metadata on the wire — bytes live in a separate attachment record. */
export type SyncImageRef = {
	id: string;
	mime: string;
	name?: string;
	createdAt: number;
	editedAt?: number;
	hash: string;
	width?: number;
	height?: number;
	byteSize?: number;
	encodingVersion?: number;
};

export type SyncNote = Omit<Note, 'images'> & { images?: SyncImageRef[] };

export type SyncAttachment = SyncImageRef & {
	dataUrl: string;
};

export type SyncRecordPayload =
	| { kind: 'note'; value: SyncNote }
	| { kind: 'attachment'; value: SyncAttachment }
	| { kind: 'label'; value: Label }
	| { kind: 'board'; value: KanbanBoard }
	| { kind: 'note-tombstone'; id: string; deletedAt: number }
	| { kind: 'label-tombstone'; id: string; deletedAt: number }
	| { kind: 'board-tombstone'; id: string; deletedAt: number }
	| { kind: 'library-item'; value: CanvasLibraryEntry }
	| { kind: 'library-item-tombstone'; id: string; deletedAt: number }
	/** The profile's local display name; exactly one per account, key `profile-meta`. */
	| { kind: 'profile-meta'; value: { name: string } };

export type SyncRecord = { key: RecordKey; payload: SyncRecordPayload; fingerprint: string };

export const PROFILE_META_KEY = 'profile-meta';

/**
 * The kinds of record a workspace syncs. A record's key is its kind and its id,
 * `note:<id>`; the workspace's name is the one record without an id.
 */
export type RecordKind = Exclude<SyncRecordPayload['kind'], 'profile-meta'>;

const RECORD_KINDS: ReadonlySet<string> = new Set<RecordKind>([
	'note',
	'attachment',
	'label',
	'board',
	'library-item',
	'note-tombstone',
	'label-tombstone',
	'board-tombstone',
	'library-item-tombstone'
]);

/** Canonical record key: `<kind>:<id>` or the singleton `profile-meta` key. */
export type RecordKey = `${RecordKind}:${string}` | typeof PROFILE_META_KEY;

/** The key of the record of `kind` with this id. */
export function recordKey(kind: RecordKind, id: string): RecordKey {
	return `${kind}:${id}`;
}

/** The kind and id a key names. Null for the workspace's name, and for what is no record key. */
export function parseRecordKey(key: string): { kind: RecordKind; id: string } | null {
	const at = key.indexOf(':');
	const kind = at < 0 ? '' : key.slice(0, at);
	return RECORD_KINDS.has(kind) ? { kind: kind as RecordKind, id: key.slice(at + 1) } : null;
}

/** The id a key names when it is of `kind`, and null otherwise. */
export function recordId(key: string, kind: RecordKind): string | null {
	const parsed = parseRecordKey(key);
	return parsed?.kind === kind ? parsed.id : null;
}

export function syncRecordKey(payload: SyncRecordPayload): RecordKey {
	switch (payload.kind) {
		case 'profile-meta':
			return PROFILE_META_KEY;
		case 'note':
		case 'attachment':
		case 'label':
		case 'board':
		case 'library-item':
			return recordKey(payload.kind, payload.value.id);
		default:
			return recordKey(payload.kind, payload.id);
	}
}

function validTombstones(value: Record<string, number>): [string, number][] {
	return Object.entries(value)
		.filter(
			([id, deletedAt]) => typeof id === 'string' && Number.isFinite(deletedAt) && deletedAt > 0
		)
		.sort(([left], [right]) => left.localeCompare(right));
}

function object(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function versioned(value: unknown): value is { id: string; updatedAt: number } {
	if (!object(value)) return false;
	const record = value as { id?: unknown; updatedAt?: unknown };
	return (
		typeof record.id === 'string' &&
		typeof record.updatedAt === 'number' &&
		Number.isFinite(record.updatedAt)
	);
}

async function imageHash(dataUrl: string): Promise<string> {
	return sha256(dataUrl);
}

/** Strip inline bytes from a note and emit a separate attachment payload for each photo/file. */
export async function splitNoteForSync(
	note: Note
): Promise<{ note: SyncNote; attachments: SyncAttachment[] }> {
	const attachments: SyncAttachment[] = [];
	const images: SyncImageRef[] = [];
	for (const image of note.images ?? []) {
		if (!image?.id) continue;
		const hasBytes = typeof image.dataUrl === 'string' && image.dataUrl.length > 0;
		const hash = hasBytes ? await imageHash(image.dataUrl) : image.contentHash;
		if (!hash) continue;
		const meta: SyncImageRef = {
			id: image.id,
			mime: image.mime || 'application/octet-stream',
			createdAt: Number(image.createdAt) || 0,
			hash,
			...(image.editedAt != null ? { editedAt: image.editedAt } : {}),
			...(image.name ? { name: image.name } : {}),
			...(image.width != null ? { width: image.width } : {}),
			...(image.height != null ? { height: image.height } : {}),
			...(image.byteSize != null ? { byteSize: image.byteSize } : {}),
			...(image.encodingVersion != null ? { encodingVersion: image.encodingVersion } : {})
		};
		images.push(meta);
		if (hasBytes) {
			const { editedAt: _editedAt, ...bytes } = meta;
			attachments.push({ ...bytes, dataUrl: image.dataUrl });
		}
	}
	const { images: _drop, ...rest } = note;
	return { note: { ...rest, ...(images.length ? { images } : {}) }, attachments };
}

export function attachmentToImage(attachment: SyncAttachment): NoteImage {
	return {
		id: attachment.id,
		mime: attachment.mime,
		dataUrl: attachment.dataUrl,
		createdAt: attachment.createdAt,
		...(attachment.name ? { name: attachment.name } : {}),
		...(attachment.width != null ? { width: attachment.width } : {}),
		...(attachment.height != null ? { height: attachment.height } : {}),
		...(attachment.byteSize != null ? { byteSize: attachment.byteSize } : {}),
		contentHash: attachment.hash,
		...(attachment.encodingVersion != null ? { encodingVersion: attachment.encodingVersion } : {})
	};
}

/** A stable lookup key for one version of a global attachment slot. */
export function attachmentRefKey(id: string, hash: string): string {
	return JSON.stringify([id, hash]);
}

/** Reattach local/remote bytes onto a note that may only carry image refs. */
export function hydrateNoteImages(
	note: Note | SyncNote,
	attachments: Map<string, NoteImage>
): Note {
	const images = (note.images ?? []).map((image) => {
		const expectedHash = 'hash' in image ? image.hash : image.contentHash;
		const byId = attachments.get(image.id);
		const byHash = expectedHash
			? attachments.get(attachmentRefKey(image.id, expectedHash))
			: undefined;
		const fallback = expectedHash
			? byHash?.contentHash === expectedHash
				? byHash
				: byId?.contentHash === expectedHash
					? byId
					: undefined
			: byId;
		const imageDataUrl =
			'dataUrl' in image && typeof image.dataUrl === 'string' && image.dataUrl.length
				? image.dataUrl
				: '';
		// A matching version in the attachment map can repair bytes from an earlier
		// id-only hydration. Otherwise keep the note's own bytes and never borrow a
		// different crop just because it has the same attachment id.
		const dataUrl = fallback?.dataUrl || imageDataUrl;
		const thumbUrl = ('thumbUrl' in image ? image.thumbUrl : undefined) || fallback?.thumbUrl;
		return {
			id: image.id,
			mime: image.mime || fallback?.mime || 'application/octet-stream',
			dataUrl,
			createdAt: Number(image.createdAt) || fallback?.createdAt || 0,
			...(image.editedAt != null ? { editedAt: image.editedAt } : {}),
			...(image.name || fallback?.name ? { name: image.name || fallback?.name } : {}),
			...(thumbUrl ? { thumbUrl } : {}),
			...((image.width ?? fallback?.width) != null
				? { width: image.width ?? fallback?.width }
				: {}),
			...((image.height ?? fallback?.height) != null
				? { height: image.height ?? fallback?.height }
				: {}),
			...((image.byteSize ?? fallback?.byteSize) != null
				? { byteSize: image.byteSize ?? fallback?.byteSize }
				: {}),
			contentHash: ('hash' in image ? image.hash : image.contentHash) ?? fallback?.contentHash,
			...((image.encodingVersion ?? fallback?.encodingVersion) != null
				? { encodingVersion: image.encodingVersion ?? fallback?.encodingVersion }
				: {})
		} satisfies NoteImage;
	});
	return { ...(note as Note), images };
}

/**
 * Converts local state into independently encrypted sync records.
 * Photos are global attachment records; notes only reference them by id+hash.
 */
export async function buildSyncRecords(
	snapshot: SyncSnapshot,
	onlyKeys?: ReadonlySet<string>
): Promise<SyncRecord[]> {
	const {
		notes,
		labels,
		boards,
		tombstones,
		labelTombstones,
		boardTombstones,
		libraryItems,
		libraryTombstones
	} = snapshot;
	const values: { key: RecordKey; payload: SyncRecordPayload }[] = [];
	const seenAttachments = new Set<string>();

	for (const note of notes.filter((item) => !(Number(tombstones[item.id]) || 0))) {
		const noteKey = recordKey('note', note.id);
		// An attachment travels with a note that lists it, so wanting one wants the other.
		const wanted =
			!onlyKeys ||
			onlyKeys.has(noteKey) ||
			(note.images ?? []).some((image) => onlyKeys.has(recordKey('attachment', image.id)));
		if (!wanted) continue;
		const split = await splitNoteForSync(note);
		values.push({ key: noteKey, payload: { kind: 'note', value: split.note } });
		for (const attachment of split.attachments) {
			if (onlyKeys && !onlyKeys.has(recordKey('attachment', attachment.id))) continue;
			if (seenAttachments.has(attachment.id)) continue;
			seenAttachments.add(attachment.id);
			values.push({
				key: recordKey('attachment', attachment.id),
				payload: { kind: 'attachment', value: attachment }
			});
		}
	}

	for (const label of labels.filter((item) => !(Number(labelTombstones[item.id]) || 0))) {
		if (onlyKeys && !onlyKeys.has(recordKey('label', label.id))) continue;
		values.push({ key: recordKey('label', label.id), payload: { kind: 'label', value: label } });
	}
	for (const board of boards.filter((item) => boardOutlives(item, boardTombstones))) {
		if (onlyKeys && !onlyKeys.has(recordKey('board', board.id))) continue;
		values.push({ key: recordKey('board', board.id), payload: { kind: 'board', value: board } });
	}
	for (const [id, deletedAt] of validTombstones(tombstones)) {
		if (onlyKeys && !onlyKeys.has(recordKey('note-tombstone', id))) continue;
		values.push({
			key: recordKey('note-tombstone', id),
			payload: { kind: 'note-tombstone', id, deletedAt }
		});
	}
	for (const [id, deletedAt] of validTombstones(labelTombstones)) {
		if (onlyKeys && !onlyKeys.has(recordKey('label-tombstone', id))) continue;
		values.push({
			key: recordKey('label-tombstone', id),
			payload: { kind: 'label-tombstone', id, deletedAt }
		});
	}
	for (const [id, deletedAt] of validTombstones(boardTombstones)) {
		if (onlyKeys && !onlyKeys.has(recordKey('board-tombstone', id))) continue;
		values.push({
			key: recordKey('board-tombstone', id),
			payload: { kind: 'board-tombstone', id, deletedAt }
		});
	}
	for (const entry of libraryItems) {
		if (entry.updatedAt <= (Number(libraryTombstones[entry.id]) || 0)) continue;
		if (onlyKeys && !onlyKeys.has(recordKey('library-item', entry.id))) continue;
		values.push({
			key: recordKey('library-item', entry.id),
			payload: { kind: 'library-item', value: entry }
		});
	}
	for (const [id, deletedAt] of validTombstones(libraryTombstones)) {
		if (onlyKeys && !onlyKeys.has(recordKey('library-item-tombstone', id))) continue;
		values.push({
			key: recordKey('library-item-tombstone', id),
			payload: { kind: 'library-item-tombstone', id, deletedAt }
		});
	}

	return Promise.all(
		values.map(async ({ key, payload }) => ({ key, payload, fingerprint: await sha256(payload) }))
	);
}

export function fingerprintMap(records: SyncRecord[]): Record<string, string> {
	return Object.fromEntries(records.map((record) => [record.key, record.fingerprint]));
}

export function changedRecords(
	records: SyncRecord[],
	baseline: Record<string, string>
): SyncRecord[] {
	return records.filter((record) => baseline[record.key] !== record.fingerprint);
}

function isImageRef(value: unknown): value is SyncImageRef {
	if (!object(value)) return false;
	const image = value as Partial<SyncImageRef>;
	return (
		typeof image.id === 'string' &&
		typeof image.mime === 'string' &&
		typeof image.hash === 'string' &&
		typeof image.createdAt === 'number'
	);
}

function isAttachment(value: unknown): value is SyncAttachment {
	if (!object(value)) return false;
	const attachment = value as Partial<SyncAttachment>;
	return (
		typeof attachment.id === 'string' &&
		typeof attachment.mime === 'string' &&
		typeof attachment.hash === 'string' &&
		typeof attachment.createdAt === 'number' &&
		typeof attachment.dataUrl === 'string' &&
		attachment.dataUrl.length > 0
	);
}

function isSyncNote(value: unknown): value is SyncNote {
	if (!versioned(value)) return false;
	const note = value as {
		title?: unknown;
		body?: unknown;
		color?: unknown;
		pinned?: unknown;
		archived?: unknown;
		trashed?: unknown;
		createdAt?: unknown;
		labels?: unknown;
		images?: unknown;
		bodyDoc?: unknown;
		imageTombstones?: unknown;
		fieldWriters?: unknown;
	};
	if (typeof note.title !== 'string' || typeof note.body !== 'string') return false;
	if (Object.hasOwn(note, 'bodyDoc') && !isReadableBodyDoc(note.bodyDoc, note.body)) return false;
	if (
		note.imageTombstones != null &&
		!(
			object(note.imageTombstones) &&
			Object.values(note.imageTombstones).every(
				(time) => typeof time === 'number' && Number.isFinite(time)
			)
		)
	)
		return false;
	if (
		note.fieldWriters != null &&
		!(
			object(note.fieldWriters) &&
			Object.values(note.fieldWriters).every((writer) => typeof writer === 'string')
		)
	)
		return false;
	if (typeof note.color !== 'string') return false;
	if (typeof note.pinned !== 'boolean' || typeof note.archived !== 'boolean') return false;
	if (typeof note.trashed !== 'boolean') return false;
	if (typeof note.createdAt !== 'number' || !Number.isFinite(note.createdAt)) return false;
	if (note.labels != null && !Array.isArray(note.labels)) return false;
	if (note.images == null) return true;
	return (
		Array.isArray(note.images) &&
		note.images.every(
			(image) =>
				isImageRef(image) ||
				(object(image) &&
					typeof image.id === 'string' &&
					typeof image.mime === 'string' &&
					typeof (image as { dataUrl?: unknown }).dataUrl === 'string')
		)
	);
}

/** Reject malformed decrypted records instead of letting a bad envelope alter local state. */
export function isSyncRecordPayload(value: unknown): value is SyncRecordPayload {
	if (!object(value) || typeof value.kind !== 'string') return false;
	if (value.kind === 'note') return isSyncNote(value.value);
	if (value.kind === 'attachment') return isAttachment(value.value);
	if (value.kind === 'label') {
		return versioned(value.value) && typeof (value.value as { name?: unknown }).name === 'string';
	}
	if (value.kind === 'board') {
		const board = value.value as { name?: unknown; columns?: unknown };
		return versioned(value.value) && typeof board.name === 'string' && Array.isArray(board.columns);
	}
	if (value.kind === 'profile-meta') {
		const meta = value.value as { name?: unknown };
		return object(meta) && typeof meta.name === 'string';
	}
	if (value.kind === 'library-item') return isCanvasLibraryEntry(value.value);
	const tombstone = value as { id?: unknown; deletedAt?: unknown };
	return (
		(value.kind === 'note-tombstone' ||
			value.kind === 'label-tombstone' ||
			value.kind === 'board-tombstone' ||
			value.kind === 'library-item-tombstone') &&
		typeof tombstone.id === 'string' &&
		typeof tombstone.deletedAt === 'number' &&
		Number.isFinite(tombstone.deletedAt) &&
		tombstone.deletedAt > 0
	);
}

/** Approximate serialized byte size of outgoing records — used by tests for title-only edits. */
export function approximatePayloadBytes(records: SyncRecord[]): number {
	return records.reduce((total, record) => total + JSON.stringify(record.payload).length, 0);
}
