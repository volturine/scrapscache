import type { Note, NoteColor } from './types.js';
import { noteAttachments } from './checklistBody.js';
import { isImageAttachment } from './noteImages.js';
import { isCanvasAttachment } from './canvasAttachment.js';
import { extractHttpUrls } from './linkPreview.js';
import { parseMarkdownBlocks } from './markdown.js';
import { noteContentTime } from './model/index.js';

/** What a note holds, as the Type filter narrows a search by it. */
export type SearchType = 'checklist' | 'image' | 'drawing' | 'link';

export const SEARCH_TYPES: readonly SearchType[] = ['checklist', 'image', 'drawing', 'link'];

export const TYPE_NAMES: Record<SearchType, string> = {
	checklist: 'Checklist',
	image: 'Image',
	drawing: 'Drawing',
	link: 'Link'
};

/** How recently a note was edited, as the Edited filter narrows a search by it. */
export type SearchEdited = 'today' | 'week' | 'month' | 'year';

export const SEARCH_EDITED: readonly SearchEdited[] = ['today', 'week', 'month', 'year'];

export const EDITED_NAMES: Record<SearchEdited, string> = {
	today: 'Today',
	week: 'Past week',
	month: 'Past month',
	year: 'Past year'
};

const DAY_MS = 86_400_000;

/** The filters in the search field; null/false is "any". */
export type SearchFilters = {
	label: string | null;
	color: NoteColor | null;
	type: SearchType | null;
	edited: SearchEdited | null;
	reminder: boolean;
};

export const NO_FILTERS: SearchFilters = {
	label: null,
	color: null,
	type: null,
	edited: null,
	reminder: false
};

export function activeFilterCount(filters: SearchFilters): number {
	return (
		[filters.label, filters.color, filters.type, filters.edited].filter((value) => value !== null)
			.length + (filters.reminder ? 1 : 0)
	);
}

export function noteHasType(note: Note, type: SearchType): boolean {
	switch (type) {
		case 'checklist':
			// Parsed as the card shows it: a task-shaped line inside a code fence is code.
			return parseMarkdownBlocks(note.body ?? '').some(
				(block) => block.type === 'line' && block.segment.type === 'check'
			);
		case 'image':
			return noteAttachments(note).some(
				(attachment) => isImageAttachment(attachment) && !isCanvasAttachment(attachment)
			);
		case 'drawing':
			return noteAttachments(note).some(isCanvasAttachment);
		case 'link':
			return extractHttpUrls(note.body ?? '').length > 0;
	}
}

function editedSince(edited: SearchEdited, now: number): number {
	switch (edited) {
		case 'today': {
			const start = new Date(now);
			start.setHours(0, 0, 0, 0);
			return start.getTime();
		}
		case 'week':
			return now - 7 * DAY_MS;
		case 'month':
			return now - 30 * DAY_MS;
		case 'year':
			return now - 365 * DAY_MS;
	}
}

export function matchesFilters(note: Note, filters: SearchFilters, now = Date.now()): boolean {
	if (filters.label !== null && !note.labels.includes(filters.label)) return false;
	if (filters.color !== null && note.color !== filters.color) return false;
	if (filters.type !== null && !noteHasType(note, filters.type)) return false;
	if (filters.edited !== null && noteContentTime(note) < editedSince(filters.edited, now))
		return false;
	if (filters.reminder && note.reminder === null) return false;
	return true;
}

const ACCENTS = /[\u0300-\u036f]/g;
/** A character with its marks. The letters of a Hangul syllable fold into one, so they are one. */
const CHARACTERS =
	/(?:(?:[\u1100-\u1112][\u1161-\u1175]|[\uac00-\ud7a3])[\u11a8-\u11c2]?|\P{M})\p{M}*|\p{M}+/gu;

/**
 * Text as a search compares it: "cafe" finds "Café", however its é is stored. The
 * whole text is lowercased at once, so Greek final sigma folds by its context.
 */
export function foldText(text: string): string {
	return text.toLowerCase().normalize('NFD').replace(ACCENTS, '').normalize('NFC');
}

export type MatchSegment = { text: string; match: boolean };
export type MatchRange = { start: number; end: number };

/**
 * Where `query` occurs in `text`, as ranges of the original string. Folded text can be
 * shorter or longer than what it came from, so every folded code unit keeps the bounds
 * of its character, accents included: a match starts where its first unit's character
 * starts and ends where its last unit's character ends.
 */
export function matchRanges(text: string, query: string): MatchRange[] {
	const needle = foldText(query.trim());
	if (!needle || !text) return [];
	const folded = foldText(text);
	if (!folded.includes(needle)) return [];
	// Per folded unit, the original character's bounds. Each character folds to as
	// many units on its own as in the whole, so the per-character lengths lay out the
	// whole-string fold; should they ever disagree, units map one to one.
	const starts: number[] = [];
	const ends: number[] = [];
	let at = 0;
	for (const [character] of text.matchAll(CHARACTERS)) {
		const units = character.length === 1 && character < '\x80' ? 1 : foldText(character).length;
		for (let unit = 0; unit < units; unit += 1) {
			starts.push(at);
			ends.push(at + character.length);
		}
		at += character.length;
	}
	const aligned = starts.length === folded.length;
	const ranges: MatchRange[] = [];
	let from = 0;
	for (;;) {
		const hit = folded.indexOf(needle, from);
		if (hit < 0) break;
		const last = hit + needle.length - 1;
		const start = aligned ? starts[hit] : hit;
		const end = aligned ? ends[last] : last + 1;
		const previous = ranges[ranges.length - 1];
		if (previous && start < previous.end) previous.end = Math.max(previous.end, end);
		else ranges.push({ start, end });
		from = hit + needle.length;
	}
	return ranges;
}

/** `text` cut by `ranges` (which cover `offset` onwards of a longer string) into matched and plain runs. */
function cut(text: string, offset: number, ranges: MatchRange[]): MatchSegment[] {
	if (!text) return [];
	const segments: MatchSegment[] = [];
	let from = 0;
	for (const range of ranges) {
		const start = Math.max(0, range.start - offset);
		const end = Math.min(text.length, range.end - offset);
		if (end <= from || start >= text.length) continue;
		if (start > from) segments.push({ text: text.slice(from, start), match: false });
		segments.push({ text: text.slice(start, end), match: true });
		from = end;
	}
	if (from < text.length) segments.push({ text: text.slice(from), match: false });
	return segments;
}

/**
 * `text` cut into the runs that match `query` (as `foldText` compares, every occurrence) and
 * the runs between them, so a card can mark why it was found. An empty query is one
 * unmatched run; empty text is no runs.
 */
export function matchSegments(text: string, query: string): MatchSegment[] {
	return cut(text, 0, matchRanges(text, query));
}

/**
 * Mark `query` across a run of display tokens as one text, so a match that crosses
 * a token boundary (a Markdown marker, a code token) is still marked in each part.
 */
export function markTokens<T extends { text: string }>(
	tokens: readonly T[],
	query: string
): { token: T; segments: MatchSegment[] }[] {
	const ranges = matchRanges(tokens.map((token) => token.text).join(''), query);
	let offset = 0;
	return tokens.map((token) => {
		const segments = cut(token.text, offset, ranges);
		offset += token.text.length;
		return { token, segments };
	});
}

/** "1 note" / "12 notes", for search announcements. */
export function noteCount(count: number): string {
	return `${count} ${count === 1 ? 'note' : 'notes'}`;
}
