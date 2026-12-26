import diff from 'fast-diff';
import { isClosingCodeFence, matchOpeningCodeFence } from './codeFence.js';
import { markdownTableCellRanges } from './markdown.js';

export type RowPoint = { line: number; offset: number };
export type RowSpan = { start: RowPoint; end: RowPoint };
/** A table or code block the editor draws: its first row and the row just past its last. */
export type DrawnBlock = { type: 'code' | 'table'; lineIndex: number; end: number };

/** What a row inside a block gives a range: nothing, code that joins its block's code, or cells. */
type Role = 'hidden' | { code: DrawnBlock } | { cells: { start: number; end: number }[] };

export function compare(a: RowPoint, b: RowPoint): number {
	return a.line - b.line || a.offset - b.offset;
}

/** Follow the selected text through an external edit, excluding insertions at its edges. */
export function mapRowSpan(
	range: RowSpan,
	before: readonly string[],
	after: readonly string[]
): RowSpan {
	let prefix = 0;
	while (prefix < before.length && before[prefix] === after[prefix]) prefix++;
	let oldEnd = before.length;
	let newEnd = after.length;
	while (oldEnd > prefix && newEnd > prefix && before[oldEnd - 1] === after[newEnd - 1]) {
		oldEnd--;
		newEnd--;
	}
	const changes = diff(
		before.slice(prefix, oldEnd).join('\n'),
		after.slice(prefix, newEnd).join('\n')
	);
	function map(point: RowPoint, right: boolean): RowPoint {
		if (point.line < prefix) return point;
		if (point.line >= oldEnd) return { ...point, line: point.line + newEnd - oldEnd };
		let remaining = point.offset;
		for (let i = prefix; i < point.line; i++) remaining += before[i].length + 1;
		let offset = 0;
		for (const [kind, text] of changes) {
			if (!remaining && !right) break;
			if (kind === diff.INSERT) offset += text.length;
			else {
				if (kind === diff.EQUAL) offset += Math.min(remaining, text.length);
				if (remaining < text.length) break;
				remaining -= text.length;
			}
		}
		if (prefix >= after.length) return { line: after.length - 1, offset: after.at(-1)!.length };
		let line = prefix;
		while (line + 1 < after.length && offset > after[line].length)
			offset -= after[line++].length + 1;
		return { line, offset };
	}
	const start = map(range.start, true);
	const end = compare(range.start, range.end) ? map(range.end, false) : start;
	return { start, end: compare(start, end) > 0 ? start : end };
}

/** The code rows of a block. Empty when a fence pair has no code rows yet. */
function codeBody(block: DrawnBlock, rows: readonly string[]): { first: number; last: number } {
	const opening = matchOpeningCodeFence(rows[block.lineIndex] ?? '');
	const closed =
		block.end - 1 > block.lineIndex &&
		!!opening &&
		isClosingCodeFence(rows[block.end - 1] ?? '', opening.marker);
	return { first: block.lineIndex + 1, last: closed ? block.end - 2 : block.end - 1 };
}

/**
 * Whether a range takes a table whole: from the start of its first cell, or before it, to
 * the end of its last cell, or past it. A range that starts or ends among the cells takes
 * only the text it covers. The delimiter row is not drawn, so it is never the last row.
 * A row of pipes alone has no cell: it starts and ends where the row does.
 */
export function coversTable(range: RowSpan, block: DrawnBlock, rows: readonly string[]): boolean {
	const lastRow = block.end - 1 > block.lineIndex + 1 ? block.end - 1 : block.lineIndex;
	const firstCells = markdownTableCellRanges(rows[block.lineIndex] ?? '');
	const lastCells = markdownTableCellRanges(rows[lastRow] ?? '');
	const fromStart = compare(range.start, {
		line: block.lineIndex,
		offset: firstCells[0]?.start ?? 0
	});
	const toEnd = compare(range.end, {
		line: lastRow,
		offset: lastCells.at(-1)?.end ?? (rows[lastRow] ?? '').length
	});
	if (fromStart > 0 || toEnd < 0) return false;
	// The text of a table's only cell is that cell's: the table goes with a range that reaches past it.
	const oneCell = lastRow === block.lineIndex && firstCells.length === 1;
	return !oneCell || fromStart < 0 || toEnd > 0;
}

/**
 * The stretches of drawn text inside a range, in reading order. Rows join only inside
 * one stretch: a paragraph never joins code across a fence, and a table row gives up
 * only the text of its cells. A block the range takes whole counts as ordinary rows,
 * hidden syntax included. A range no hidden syntax splits comes back as itself.
 */
export function rangePieces(
	range: RowSpan,
	rows: readonly string[],
	blocks: readonly DrawnBlock[]
): RowSpan[] {
	if (compare(range.start, range.end) >= 0) return [];
	let { start, end } = range;
	const roles = new Map<number, Role>();
	for (const block of blocks) {
		if (block.end <= range.start.line || block.lineIndex > range.end.line) continue;
		let whole: boolean;
		if (block.type === 'code') {
			// A selection wholly inside one fence or code row is an ordinary edit of that row.
			if (range.start.line === range.end.line) continue;
			const body = codeBody(block, rows);
			// All its code, and a row beyond it (or the whole frame when it has no code):
			// the block goes with the selection.
			whole =
				body.first <= body.last
					? compare(range.start, { line: body.first, offset: 0 }) <= 0 &&
						compare(range.end, { line: body.last, offset: (rows[body.last] ?? '').length }) >= 0 &&
						(range.start.line < body.first || range.end.line > body.last)
					: compare(range.start, { line: block.lineIndex, offset: 0 }) <= 0 &&
						compare(range.end, {
							line: block.end - 1,
							offset: (rows[block.end - 1] ?? '').length
						}) >= 0;
			if (!whole) {
				for (let line = block.lineIndex; line < block.end; line++) {
					roles.set(line, line >= body.first && line <= body.last ? { code: block } : 'hidden');
				}
			}
		} else {
			whole = coversTable(range, block, rows);
			if (!whole) {
				for (let line = block.lineIndex; line < block.end; line++) {
					roles.set(
						line,
						line === block.lineIndex + 1
							? 'hidden'
							: { cells: markdownTableCellRanges(rows[line] ?? '') }
					);
				}
			}
		}
		if (whole) {
			const first = { line: block.lineIndex, offset: 0 };
			const last = { line: block.end - 1, offset: (rows[block.end - 1] ?? '').length };
			if (compare(start, first) > 0) start = first;
			if (compare(end, last) < 0) end = last;
		}
	}

	const pieces: RowSpan[] = [];
	let open: RowSpan | null = null;
	let openBlock: DrawnBlock | null = null;
	const close = () => {
		// An empty row between two blocks is still a row the range covers.
		const covered = open && open.start.line > start.line && open.start.line < end.line;
		if (open && (compare(open.start, open.end) < 0 || covered)) pieces.push(open);
		open = null;
	};
	for (let line = start.line; line <= end.line; line++) {
		const from = line === start.line ? start.offset : 0;
		const to = line === end.line ? end.offset : (rows[line] ?? '').length;
		const role = roles.get(line);
		if (role === 'hidden') {
			close();
			continue;
		}
		if (role && 'cells' in role) {
			close();
			for (const cell of role.cells) {
				const cellStart = Math.max(cell.start, from);
				const cellEnd = Math.min(cell.end, to);
				// Even an empty cell contributes a column to a copied selection.
				if (cellStart < cellEnd || (cell.start === cell.end && cellStart === cellEnd)) {
					pieces.push({ start: { line, offset: cellStart }, end: { line, offset: cellEnd } });
				}
			}
			continue;
		}
		const block = role ? role.code : null;
		if (open && openBlock === block) {
			open.end = { line, offset: to };
		} else {
			close();
			open = { start: { line, offset: from }, end: { line, offset: to } };
			openBlock = block;
		}
	}
	close();
	return pieces;
}
