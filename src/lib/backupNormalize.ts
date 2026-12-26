// Reading a backup file back in. Kept apart from backup.ts so the validation, and
// the Effect Schema it uses, load only when someone imports a backup.
import { Schema } from 'effect';
import type { ScrapsCacheBackup } from '#lib/backup.js';
import { normalizeBoard } from '#lib/kanban.js';
import { copyLabel, copyNote, isReadableBodyDoc } from './model';
import type { LinkPreview } from './model/types';
import { sanitizeTombstones } from '#lib/syncTombstones.js';
import { NOTE_COLOR_ORDER, type Label, type Note } from '#lib/types.js';
import { isCanvasLibraryItem } from '#lib/canvasLibrary.js';
import { isReminderHistoryEntry } from '#lib/reminderHistory.js';

function normalizeLinkPreview(value: unknown): LinkPreview | null {
	if (!value || typeof value !== 'object') return null;
	const preview = value as Partial<LinkPreview>;
	if (
		typeof preview.url !== 'string' ||
		typeof preview.hostname !== 'string' ||
		typeof preview.title !== 'string'
	) {
		return null;
	}
	return {
		url: preview.url,
		hostname: preview.hostname,
		title: preview.title,
		...(typeof preview.description === 'string' ? { description: preview.description } : {}),
		...(typeof preview.image === 'string' ? { image: preview.image } : {}),
		...(typeof preview.icon === 'string' ? { icon: preview.icon } : {})
	};
}

const Items = Schema.Array(Schema.Unknown);
const Fields = Schema.Record(Schema.String, Schema.Unknown);
const backupFields = {
	exportedAt: Schema.Number,
	notes: Items,
	labels: Items,
	boards: Items,
	activeBoardId: Schema.String,
	tombstones: Fields,
	labelTombstones: Fields,
	boardTombstones: Fields,
	ui: Fields
};

const isCurrentBackupRaw = Schema.is(
	Schema.Union([
		/** Version 4 predates the canvas library and reminder history; it imports with neither. */
		Schema.Struct({
			...backupFields,
			version: Schema.Literal(4),
			canvasLibrary: Schema.optional(Items),
			reminderHistory: Schema.optional(Items)
		}),
		Schema.Struct({
			...backupFields,
			version: Schema.Literal(5),
			canvasLibrary: Items,
			reminderHistory: Items
		})
	])
);

/** Validate and normalize the current backup format into a safe in-memory shape. */
export function normalizeBackup(data: unknown): ScrapsCacheBackup | null {
	if (!isCurrentBackupRaw(data)) return null;
	const raw = data;
	const notes = raw.notes.flatMap((item): Note[] => {
		if (!item || typeof item !== 'object') return [];
		const note = item as Note;
		if (typeof note.id !== 'string') return [];
		return [
			copyNote({
				...note,
				bodyDoc: isReadableBodyDoc(note.bodyDoc, String(note.body ?? ''))
					? note.bodyDoc
					: undefined,
				color: NOTE_COLOR_ORDER.includes(note.color) ? note.color : 'default',
				labels: Array.isArray(note.labels) ? note.labels : [],
				images: Array.isArray(note.images)
					? note.images.filter((image) => typeof image?.id === 'string')
					: [],
				linkPreviews: Array.isArray(note.linkPreviews)
					? note.linkPreviews.flatMap((preview) => {
							const normalized = normalizeLinkPreview(preview);
							return normalized ? [normalized] : [];
						})
					: []
			})
		];
	});
	const labels = (raw.labels as Label[]).flatMap((label): Label[] => {
		if (!label || typeof label !== 'object' || typeof label.id !== 'string') return [];
		return [copyLabel(label)];
	});
	const uiRaw = raw.ui;
	return {
		version: 5,
		exportedAt: Number(raw.exportedAt) || Date.now(),
		notes,
		labels,
		boards: raw.boards.flatMap((board) => {
			const normalized = normalizeBoard(board);
			return normalized ? [normalized] : [];
		}),
		activeBoardId: raw.activeBoardId,
		tombstones: sanitizeTombstones(raw.tombstones),
		labelTombstones: sanitizeTombstones(raw.labelTombstones),
		boardTombstones: sanitizeTombstones(raw.boardTombstones),
		canvasLibrary: (raw.canvasLibrary ?? []).filter(isCanvasLibraryItem),
		reminderHistory: (raw.reminderHistory ?? []).filter(isReminderHistoryEntry),
		ui: {
			sidebarOpen: typeof uiRaw.sidebarOpen === 'boolean' ? uiRaw.sidebarOpen : true,
			dark:
				typeof uiRaw.dark === 'boolean' || uiRaw.dark === null
					? (uiRaw.dark as boolean | null)
					: null,
			layout: uiRaw.layout === 'list' ? 'list' : 'grid',
			rawMarkdown: uiRaw.rawMarkdown === true
		}
	};
}
