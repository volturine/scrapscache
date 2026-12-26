import { isCanvasAttachment } from '#lib/canvasAttachment.js';
import { plainLine } from '#lib/noteLine.js';
import { isPhotoMarkerLine } from '#lib/photoMarker.js';
import type { Note } from '#lib/types.js';
import { reminderWords, trashCountdown } from '#lib/utils.js';

/** The row that opens a code block says nothing of what is in it. */
const FENCE = /^\s*(?:```|~~~)/;
/** As much of a first line as a name needs. */
const NAME_MAX = 80;

/**
 * What a card's controls call its note: its title, or else its first line, or else what
 * it holds. A hidden preview keeps its text to itself here too.
 */
export function noteName(note: Note): string {
	const title = note.title.trim();
	if (title) return title;
	if (note.secret) return 'untitled note';
	for (const raw of (note.body ?? '').split('\n')) {
		if (isPhotoMarkerLine(raw) || FENCE.test(raw)) continue;
		// A table is named by its cells, not by the bars between them.
		const line = plainLine(
			raw
				.trim()
				.replace(/^\||\|$/g, '')
				.replace(/\s*\|\s*/g, ', ')
		);
		if (line) return line.slice(0, NAME_MAX);
	}
	const attachments = note.images ?? [];
	if (attachments.some(isCanvasAttachment)) return 'drawing';
	if (attachments.some((attachment) => attachment.mime.startsWith('image/'))) return 'photo note';
	return 'untitled note';
}

/** The open control is what assistive technology lands on, so it says what the card shows. */
export function openNoteLabel(note: Note, now: number): string {
	const parts = [`Open ${noteName(note)}`];
	const reminder = reminderWords(note, now);
	if (reminder) parts.push(reminder.aria[0].toLowerCase() + reminder.aria.slice(1));
	if (note.trashed) parts.push(trashCountdown(note.trashedAt, now).label.toLowerCase());
	return parts.join(', ');
}
