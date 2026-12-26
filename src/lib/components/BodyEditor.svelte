<script lang="ts">
	import { flushSync, onMount, tick, untrack } from 'svelte';
	import {
		adjustTextIndent,
		BULLET_RE,
		CHECK_RE,
		formatBulletLine,
		formatCheckLine,
		MAX_LIST_INDENT,
		parseBulletLine,
		parseCheckLine,
		toggleCheckEntries
	} from '#lib/checklistBody.js';
	import { composing as composingKey } from '#lib/imeEnter.js';
	import { offsetNearestX, sameVisualLine, type CaretStop } from '#lib/caretLines.js';
	import { revealEditorField, scrollTopForReveal } from '#lib/editorVisibility.js';
	import {
		findMatches,
		findShortcut,
		matchFrom,
		replaceInRow,
		type FindMatch,
		type FindShortcut
	} from '#lib/findInNote.js';
	import {
		allOccurrences,
		applyCursorEdit,
		multiCursorShortcut,
		nextOccurrence,
		sameCursor,
		wordAt,
		type Cursor,
		type CursorEdit
	} from '#lib/multiCursor.js';
	import { pressOnTouchRelease } from '#lib/touchPress.js';
	import { isApplePlatform } from '#lib/platform.js';
	import { coversTable, mapRowSpan, rangePieces, type RowSpan } from '#lib/rangePieces.js';
	import { matchTrailingEmoticon } from '#lib/emoticons.js';
	import { css } from 'styled-system/css';
	import { checklist, noteBody } from 'styled-system/recipes';
	import { editorFindStyles, markdownStyles, multiCursorStyles } from '$panda/styles';
	import {
		emptyMarkdownTableRow,
		formatMarkdownTable,
		isClosingCodeFence,
		isEscaped,
		isMarkdownTableHeaderRow,
		markdownTableCellRanges,
		markdownTableCells,
		markdownTableDelimiterRow,
		markdownTokenClass,
		matchOpeningCodeFence,
		parseEditorMarkdownBlocks,
		parseInlineMarkdown,
		parseMarkdownBlocks,
		tableCellText,
		tokenizeMarkdownTableRow,
		type CodeToken,
		type EditorMarkdownBlockInfo,
		type MarkdownBlock
	} from '#lib/markdown.js';
	import { codeHighlightVersion, highlightCodeBlock } from '#lib/codeHighlight.svelte.js';
	import { joinWrappedHttpUrls } from '#lib/linkPreview.js';
	import { isPhotoMarkerLine, splitPhotoMarkers } from '#lib/photoMarker.js';
	import { shortcutLetter } from '#lib/shortcutLetter.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { actionUndo, undoStamp } from '#lib/stores/actionUndo.svelte.js';
	import { tableScroll } from '#lib/tableScroll.js';
	import EditorFindBar from './EditorFindBar.svelte';
	import MarkdownCopyButton from './MarkdownCopyButton.svelte';

	const MAX_TASK_INDENT = 1;
	/** Gives an empty line a text node Chrome can draw a caret in. Stripped before it is saved. */
	const CARET_HOLDER = '\u200b';
	// Rows render in fixed-size chunks that the browser skips while offscreen.
	const CHUNK_SIZE = 64;

	let {
		body = $bindable(''),
		title = '',
		onRestoreTitle,
		oninput,
		placeholder = '',
		readOnly = false,
		transformPaste,
		onOpenPhoto,
		hasPhoto
	}: {
		body?: string;
		title?: string;
		/** Title restored by undo. A selection means the caret belongs in the title. */
		onRestoreTitle?: (title: string, selection: { start: number; end: number } | null) => void;
		oninput?: () => void;
		placeholder?: string;
		readOnly?: boolean;
		transformPaste?: (text: string) => string | null;
		/** A photo chip in the text was pressed. */
		onOpenPhoto?: (id: string) => void;
		/** Whether a chip's photo is still attached; a missing one is drawn inert. */
		hasPhoto?: (id: string) => boolean;
	} = $props();

	type Line = {
		id: number;
		text: string;
		checked: boolean;
		isCheck: boolean;
		isBullet: boolean;
		indent: number;
		/** Bumped when the browser edited this row's DOM natively, so Svelte rebuilds it. */
		rev: number;
		/** The row as the note spells it, and as this editor would: see `rowText`. */
		source?: { text: string; ownText: string };
	};
	type EditorPoint = { line: number; offset: number };
	type EditorRange = { start: EditorPoint; end: EditorPoint; collapsed: boolean };
	type HistoryEntry = {
		body: string;
		title: string;
		editsTitle: boolean;
		origin: 'body' | 'title';
		titleStart: number;
		titleEnd: number;
		startLine: number;
		startOffset: number;
		endLine: number;
		endOffset: number;
		/** The first row is text, even one spelled as a list while a word in it is replaced. */
		startIsText: boolean;
		/** Shared with app actions, so undo takes whichever step is newer. */
		at: number;
	};

	let lineIdCounter = 0;
	function newLine(
		text = '',
		isCheck = false,
		checked = false,
		indent = 0,
		isBullet = false
	): Line {
		const maxIndent = isBullet ? MAX_LIST_INDENT : MAX_TASK_INDENT;
		return {
			id: lineIdCounter++,
			text,
			isCheck,
			isBullet,
			checked,
			indent: Math.max(0, Math.min(maxIndent, indent)),
			rev: 0
		};
	}

	/** Find literal rows before list parsing can strip any source characters. */
	function codeRows(parts: string[], opener?: string): Set<number> {
		const rows = new Set<number>();
		const source = opener ? [opener, ...parts] : parts;
		for (const block of parseEditorMarkdownBlocks(source)) {
			if (block.type !== 'code') continue;
			for (let i = block.lineIndex; i < block.end; i++) rows.add(opener ? i - 1 : i);
		}
		return rows;
	}

	function parseBodyToLines(text: string): Line[] {
		if (!text) return [newLine()];
		const parts = text.split('\n');
		const code = codeRows(parts);
		return parts.map((line, index) => {
			if (code.has(index)) return newLine(line);
			const check = parseCheckLine(line);
			const bullet = check ? null : parseBulletLine(line);
			if (!check && !bullet) return newLine(line, false);
			const row = check
				? newLine(check.text, true, check.checked, check.indent)
				: newLine(bullet!.text, false, false, bullet!.indent, true);
			return { ...row, source: { text: line, ownText: rowText(row) } };
		});
	}

	/**
	 * A row this editor would write its own way (`- [ ]` as `[ ]`, a `*` bullet as `-`)
	 * keeps the note's own spelling until the row itself changes. Two devices that each
	 * rewrote a row nobody touched would merge into both rewrites, `* Milk` into `-- Milk`.
	 */
	function rowText(line: Line): string {
		const ownText = line.isCheck
			? formatCheckLine(line.indent, line.checked, line.text)
			: line.isBullet
				? formatBulletLine(line.indent, line.text)
				: line.text;
		return line.source?.ownText === ownText ? line.source.text : ownText;
	}

	function serializeLines(rows: Line[]): string {
		return rows.map(rowText).join('\n');
	}

	let lines = $state<Line[]>(parseBodyToLines(body));
	/** A table or code block with the row index just past its last row. */
	type EditorMarkdownBlock = EditorMarkdownBlockInfo & {
		startLineId: number;
		/** A code block's rows between its fences, highlighted as one piece. Empty for a table. */
		tokenRows: CodeToken[][];
	};
	type EditorTableBlock = Extract<EditorMarkdownBlock, { type: 'table' }>;
	type EditorCodeBlock = Extract<EditorMarkdownBlock, { type: 'code' }>;

	/**
	 * Table and code blocks, re-parsed directly on every edit.
	 */
	const parsedMarkdownBlocks = $derived.by(() => parseEditorMarkdownBlocks(lines));
	let settledHighlightVersion = codeHighlightVersion();
	const activeHighlightVersion = $derived.by(() => {
		if (!composing) settledHighlightVersion = codeHighlightVersion();
		return settledHighlightVersion;
	});
	let renderedHighlightVersion = settledHighlightVersion;
	let pendingHighlightCaret: { range: EditorRange; reversed: boolean } | null = null;

	/**
	 * A code block is highlighted once per edit, not once per row. The rows ride on the block
	 * every row already depends on: a derived of their own that all code rows read would have
	 * each changed row mark every code row, which is quadratic in a long note. The row texts
	 * are read untracked because the parse above re-runs on any of them.
	 */
	function highlightedRows(block: EditorMarkdownBlockInfo): CodeToken[][] {
		if (block.type !== 'code') return [];
		const bodyStart = block.lineIndex + 1;
		const hasCloser = block.end - 1 > block.lineIndex && isCodeFenceLine(block, block.end - 1);
		const bodyEnd = hasCloser ? block.end - 1 : block.end;
		// A block without rows still starts loading its grammar, ready for the first one.
		if (bodyEnd <= bodyStart) {
			highlightCodeBlock('', block.language);
			return [];
		}
		const body: string[] = [];
		for (let index = bodyStart; index < bodyEnd; index++) body.push(lines[index]?.text ?? '');
		return highlightCodeBlock(body.join('\n'), block.language);
	}
	const markdownBlocks = $derived.by<EditorMarkdownBlock[]>(() => {
		void activeHighlightVersion;
		return parsedMarkdownBlocks.map((block) => ({
			...block,
			startLineId: lines[block.lineIndex]?.id ?? -1,
			tokenRows: untrack(() => highlightedRows(block))
		}));
	});
	let container: HTMLDivElement | null = $state(null);
	/**
	 * An empty task the editor opened with Enter. It is not part of the
	 * note until it has text, and goes away once the caret leaves it.
	 */
	let draftTaskId = $state<number | null>(null);
	/** The task holding the caret while the editor has focus. */
	let focusedTaskId = $state<number | null>(null);
	let checklistPointerId: number | null = null;
	let composing = $state(false);
	let applyingEdit = false;
	/** Caret and row text when an IME composition started, to restore the caret after it. */
	let compositionStart: EditorRange | null = null;
	/** Consecutive typing on one row shares an undo step. */
	let lastTyping: { kind: 'insert' | 'delete'; line: number; offset: number; at: number } | null =
		null;
	let nativeHistory: HistoryEntry | null = null;
	/** The end of the cell text a composition follows by spaces that are not drawn. */
	let composedCell: EditorPoint | null = null;
	/** Consecutive title typing shares an undo step. */
	let lastTitleTyping: { kind: 'insert' | 'delete'; at: number } | null = null;
	/** Where the newest emoticon became an emoji: its row, and that row's text up to it. */
	let convertedEmoticon: { line: number; before: string } | null = null;
	/** The row and text of one that undo turned back, which stays text. */
	let keptEmoticon: { lineId: number; before: string } | null = null;
	/** An edit happened since tables were last formatted. */
	let tablesNeedFormat = false;
	/** First line id of the table edited with the caret in it, so leaving it formats it. */
	let caretTableId: number | null = null;
	const undoStack: HistoryEntry[] = [];
	const redoStack: HistoryEntry[] = [];

	// Resolved once per block shape so rendering each line is a lookup, not a scan.
	const markdownBlockLayout = $derived.by(() => {
		const blockAt: (EditorMarkdownBlock | null)[] = new Array(lines.length).fill(null);
		for (const block of markdownBlocks) {
			for (let index = block.lineIndex; index < block.end; index++) blockAt[index] = block;
		}
		return blockAt;
	});

	function markdownBlockAt(index: number): EditorMarkdownBlock | null {
		return markdownBlockLayout[index] ?? null;
	}

	/** Read at copy time: a reused block object may carry stale code text. */
	function markdownBlockCopyText(block: EditorMarkdownBlock): string {
		const source = serializeLines(lines.slice(block.lineIndex, block.end));
		if (block.type === 'table') return source;
		return parseMarkdownBlocks(source).find((parsed) => parsed.type === 'code')?.code ?? '';
	}

	function isCodeFenceLine(block: Pick<EditorCodeBlock, 'lineIndex' | 'end'>, index: number) {
		if (index === block.lineIndex) return true;
		if (index !== block.end - 1) return false;
		const opening = matchOpeningCodeFence(lines[block.lineIndex]?.text ?? '');
		return !!opening && isClosingCodeFence(lines[index]?.text ?? '', opening.marker);
	}

	/** A row that is in the note and never on screen: a table's delimiter. */
	function hiddenRow(index: number): boolean {
		const block = markdownBlockAt(index);
		return block?.type === 'table' && index === block.lineIndex + 1;
	}

	function splitCodeFence(text: string): { marker: string; info: string } {
		const match = text.match(/^( {0,3}(?:`{3,}|~{3,}))(.*)$/);
		return match ? { marker: match[1], info: match[2] } : { marker: text, info: '' };
	}

	/** The first drawn row at `from` or beyond it in `direction`, or null. */
	function drawnRow(from: number, direction: 1 | -1): number | null {
		for (let index = from; index >= 0 && index < lines.length; index += direction) {
			if (!hiddenRow(index)) return index;
		}
		return null;
	}

	/** An escaped pipe in a table cell is drawn as one character: nothing stands between it and its backslash. */
	function splitsEscapedPipe(text: string, offset: number): boolean {
		return text[offset] === '|' && isEscaped(text, offset);
	}

	/** The end of the cell text that `offset` follows by spaces only, in a table row. */
	function paddedCellEnd(text: string, offset: number): number | undefined {
		const end = markdownTableCellRanges(text).findLast((cell) => cell.end < offset)?.end;
		return end !== undefined && !text.slice(end, offset).trim() ? end : undefined;
	}

	/**
	 * Where `offset` may stand in a drawn table row. Its pipes and padding are not drawn,
	 * so an offset among them becomes the edge of the nearest cell, `toward` first.
	 */
	function tableOffset(text: string, offset: number, toward?: 1 | -1): number {
		const cells = markdownTableCellRanges(text);
		if (cells.some((cell) => offset >= cell.start && offset <= cell.end)) {
			return splitsEscapedPipe(text, offset) ? offset - 1 : offset;
		}
		// A space typed after a cell's text is that cell's once a character follows it:
		// a bare caret among such spaces stays there.
		if (toward === undefined && paddedCellEnd(text, offset) !== undefined) return offset;
		const before = cells.findLast((candidate) => candidate.end < offset)?.end;
		const after = cells.find((candidate) => candidate.start > offset)?.start;
		return (toward === 1 ? (after ?? before) : (before ?? after)) ?? offset;
	}

	/**
	 * A point on text that is not drawn has no place on screen, so it becomes the nearest
	 * drawn position. `toward` picks the side tried first; a bare caret goes into the block.
	 */
	function drawnPoint(point: EditorPoint, toward?: 1 | -1): EditorPoint {
		let drawn = point;
		if (hiddenRow(point.line)) {
			const first = toward ?? (markdownBlockAt(point.line)?.lineIndex === point.line ? 1 : -1);
			for (const direction of first === 1 ? ([1, -1] as const) : ([-1, 1] as const)) {
				const line = drawnRow(point.line + direction, direction);
				if (line === null) continue;
				drawn = { line, offset: direction > 0 ? 0 : lines[line].text.length };
				break;
			}
		}
		if (markdownBlockAt(drawn.line)?.type !== 'table' || hiddenRow(drawn.line)) return drawn;
		const offset = tableOffset(lines[drawn.line].text, drawn.offset, toward);
		return offset === drawn.offset ? drawn : { line: drawn.line, offset };
	}

	type TableSpan = { start: number; end: number };

	function tableSpanAt(index: number): TableSpan | null {
		const block = markdownBlockAt(index);
		if (block?.type !== 'table') return null;
		const span = { start: block.lineIndex, end: block.end };
		// Task and bullet rows keep their own prefixes; never rewrite those as table source.
		const rows = lines.slice(span.start, span.end);
		return rows.some((line) => line.isCheck || line.isBullet) ? null : span;
	}

	/** Source of each table as last formatted, keyed by its first row, to skip clean tables. */
	const formattedTables = new Map<number, string>();

	function removeTable(span: TableSpan): EditorPoint {
		const startId = lines[span.start]?.id;
		if (startId !== undefined) formattedTables.delete(startId);
		lines.splice(span.start, span.end - span.start);
		if (lines.length === 0) lines.push(newLine());
		caretTableId = null;
		const line = Math.min(span.start, lines.length - 1);
		syncBody();
		// The row now in the table's place may be the fence of a code block.
		return drawnPoint({ line, offset: 0 });
	}

	function formatTable({ start, end }: TableSpan): boolean {
		const rows = lines.slice(start, end);
		const firstId = rows[0]?.id;
		const source = rows.map((line) => line.text);
		if (firstId === undefined || formattedTables.get(firstId) === source.join('\n')) return false;
		const formatted = formatMarkdownTable(source);
		formattedTables.set(firstId, formatted.join('\n'));
		let changed = false;
		rows.forEach((line, offset) => {
			const text = formatted[offset] ?? line.text;
			if (line.text === text) return;
			line.text = text;
			changed = true;
		});
		return changed;
	}

	/** A point by its table cell and the offset in that: formatting the table changes neither. */
	function cellPoint({ line, offset }: EditorPoint) {
		const cells = tableSpanAt(line) ? markdownTableCellRanges(lines[line].text) : [];
		const cell = cells.findLastIndex(({ start }) => start <= offset);
		return { line, cell, offset: offset - (cells[cell]?.start ?? 0) };
	}

	function pointInCell({ line, cell, offset }: ReturnType<typeof cellPoint>): EditorPoint {
		const range = markdownTableCellRanges(lines[line]?.text ?? '')[cell];
		return { line, offset: range ? Math.min(range.start + offset, range.end) : offset };
	}

	/**
	 * Pretty-print tables once the caret is elsewhere, like editor table formatters:
	 * after an edit, or when the caret leaves a table. The table being edited is left
	 * alone so typing never shifts text under the caret.
	 */
	function formatSettledTables(caretInEditor = true) {
		if (applyingEdit || composing || !container) return;
		const range = caretInEditor ? editorRange() : null;
		if (caretInEditor && !range) return;
		const current = range ? tableSpanAt(range.start.line) : null;
		const currentId = current ? (lines[current.start]?.id ?? null) : null;
		const leftTable = caretTableId !== null && caretTableId !== currentId;
		if (!tablesNeedFormat && !leftTable) return;
		// The table holding the caret is skipped below; it formats once the caret leaves it.
		// Only an edit makes it wait: stepping through a table never rewrites it.
		caretTableId = tablesNeedFormat ? currentId : null;
		tablesNeedFormat = false;

		const left = !range && lastSelection;
		const anchor = left && cellPoint(left.anchor);
		const focus = left && cellPoint(left.focus);
		let changed = false;
		for (const block of markdownBlocks) {
			if (block.type !== 'table') continue;
			const span = tableSpanAt(block.lineIndex);
			if (!span) continue;
			if (range && range.end.line >= span.start && range.start.line < span.end) continue;
			if (formatTable(span)) changed = true;
		}
		if (!changed) return;
		if (anchor && focus) lastSelection = { anchor: pointInCell(anchor), focus: pointInCell(focus) };
		syncBody();
		tablesNeedFormat = false;
		if (range) {
			selectAt(
				range.start.line,
				range.start.offset,
				range.end.line,
				range.end.offset,
				selectionIsReversed()
			);
		}
	}

	function selectTableCell(row: number, cell: number) {
		const range = markdownTableCellRanges(lines[row]?.text ?? '')[cell];
		if (range) selectAt(row, range.start, row, range.end);
	}

	/** Tab / Shift+Tab: format the table and select the next or previous cell, adding a row at the end. */
	function moveTableCell(range: EditorRange, direction: 1 | -1): boolean {
		const span = tableSpanAt(range.start.line);
		if (!span) return false;
		const caretCell = markdownTableCellRanges(lines[range.start.line].text).findIndex(
			(candidate) => range.start.offset <= candidate.end
		);
		let changed = formatTable(span);
		const columns = markdownTableCells(lines[span.start].text).length;
		const positions: { row: number; cell: number }[] = [];
		for (let row = span.start; row < span.end; row++) {
			if (row === span.start + 1) continue;
			for (let cell = 0; cell < columns; cell++) positions.push({ row, cell });
		}

		let current: number;
		if (range.start.line === span.start + 1) {
			current = direction > 0 ? columns - 1 : columns;
		} else {
			const cell = caretCell < 0 ? columns - 1 : Math.min(caretCell, columns - 1);
			current = positions.findIndex(
				(position) => position.row === range.start.line && position.cell === cell
			);
		}

		let target = positions[Math.max(0, current + direction)];
		if (!target) {
			changed = true;
			lines.splice(span.end, 0, newLine(emptyMarkdownTableRow(columns)));
			formatTable({ start: span.start, end: span.end + 1 });
			target = { row: span.end, cell: 0 };
		}
		if (changed) syncBody();
		tablesNeedFormat = false;
		selectTableCell(target.row, target.cell);
		return true;
	}

	function cellTextParts(source: string): { text: string; hidden: boolean }[] {
		const parts: { text: string; hidden: boolean }[] = [];
		let plain = '';
		for (let index = 0; index < source.length; index++) {
			if (splitsEscapedPipe(source, index + 1)) {
				if (plain) parts.push({ text: plain, hidden: false });
				plain = '';
				parts.push({ text: '\\', hidden: true });
				parts.push({ text: '|', hidden: false });
				index++;
				continue;
			}
			plain += source[index];
		}
		if (plain || parts.length === 0) parts.push({ text: plain, hidden: false });
		return parts;
	}

	function writeTableRow(cells: string[]): string {
		return `| ${cells.join(' | ')} |`;
	}

	function insertTableColumn(span: TableSpan, column: number, focusRow: number) {
		for (let row = span.start; row < span.end; row++) {
			const cells = markdownTableCells(lines[row].text);
			const filler = row === span.start + 1 ? '---' : '';
			while (cells.length < column) cells.push(filler);
			cells.splice(column, 0, filler);
			lines[row].text = writeTableRow(cells);
		}
		formatTable(span);
		syncBody();
		tablesNeedFormat = false;
		selectTableCell(focusRow, column);
	}

	function columnIsEmpty(span: TableSpan, column: number): boolean {
		for (let row = span.start; row < span.end; row++) {
			if (row === span.start + 1) continue;
			if ((markdownTableCells(lines[row].text)[column] ?? '').trim() !== '') return false;
		}
		return true;
	}

	function removeTableColumn(span: TableSpan, column: number, focusRow: number) {
		for (let row = span.start; row < span.end; row++) {
			const cells = markdownTableCells(lines[row].text);
			cells.splice(column, 1);
			lines[row].text = writeTableRow(cells);
		}
		formatTable(span);
		syncBody();
		tablesNeedFormat = false;
		const next = Math.min(column, markdownTableCells(lines[focusRow].text).length - 1);
		selectTableCell(focusRow, Math.max(0, next));
	}

	/**
	 * Enter inside a table adds a row below and moves to its first cell; Enter on an
	 * empty last row leaves the table. Enter at the end of a lone `| a | b |` header
	 * creates the delimiter row and a first body row.
	 */
	function handleTableEnter(range: EditorRange): boolean {
		if (!range.collapsed) return false;
		const index = range.start.line;
		const line = lines[index];
		if (!line || line.isCheck || line.isBullet || markdownBlockAt(index)?.type === 'code') {
			return false;
		}
		const span = tableSpanAt(index);

		if (!span) {
			if (range.start.offset !== line.text.length || !isMarkdownTableHeaderRow(line.text)) {
				return false;
			}
			const columns = markdownTableCells(line.text).length;
			const delimiter = newLine(markdownTableDelimiterRow(columns));
			const row = newLine(emptyMarkdownTableRow(columns));
			lines.splice(index + 1, 0, delimiter, row);
			formatTable({ start: index, end: index + 3 });
			syncBody();
			tablesNeedFormat = false;
			caretTableId = line.id;
			selectTableCell(index + 2, 0);
			return true;
		}

		const columns = markdownTableCells(lines[span.start].text).length;
		const isLastBodyRow = index === span.end - 1 && index >= span.start + 2;
		if (isLastBodyRow && markdownTableCells(line.text).every((cell) => cell.trim() === '')) {
			const exit = newLine();
			lines.splice(index, 1, exit);
			formatTable({ start: span.start, end: index });
			syncBody();
			tablesNeedFormat = false;
			caretTableId = null;
			focusAt(index, 0, exit.id);
			return true;
		}

		const insertAt = Math.max(index + 1, span.start + 2);
		lines.splice(insertAt, 0, newLine(emptyMarkdownTableRow(columns)));
		formatTable({ start: span.start, end: span.end + 1 });
		syncBody();
		tablesNeedFormat = false;
		selectTableCell(insertAt, 0);
		return true;
	}

	/** Mod+Enter anywhere in a table starts a paragraph right below it. */
	function exitTable(range: EditorRange): boolean {
		const span = tableSpanAt(range.start.line);
		if (!span) return false;
		const line = newLine();
		lines.splice(span.end, 0, line);
		syncBody();
		focusAt(span.end, 0, line.id);
		return true;
	}

	/**
	 * ArrowUp / ArrowDown open a paragraph when a table touches the note's edge.
	 * In a rendered table they also keep the cell column and skip the hidden
	 * delimiter row, landing on the cell's edge like plain rows do.
	 */
	function moveTableRow(range: EditorRange, direction: 1 | -1): boolean {
		if (!range.collapsed) return false;
		const index = range.start.line;
		const span = tableSpanAt(index);
		if (!span) return false;
		const cells = markdownTableCellRanges(lines[index].text);
		const found = cells.findIndex((cell) => range.start.offset <= cell.end);
		const cellIndex = found < 0 ? cells.length - 1 : found;
		let target = index + direction;
		if (target === span.start + 1) target += direction;

		if (target >= span.start && target < span.end) {
			const targetCells = markdownTableCellRanges(lines[target].text);
			const cell = targetCells[Math.min(cellIndex, targetCells.length - 1)];
			// The caret keeps its column within the cell, measured or counted from the cell's start.
			const goal = goalFor(range.start);
			const inCell = { ...goal, column: range.start.offset - (cells[cellIndex]?.start ?? 0) };
			landVertical(target, offsetAtGoal(target, direction, inCell, cell?.start, cell?.end), goal);
			return true;
		}
		if (target < 0 || target >= lines.length) {
			rememberEdit(range);
			const line = newLine();
			const insertAt = target < 0 ? 0 : lines.length;
			lines.splice(insertAt, 0, line);
			syncBody();
			focusAt(insertAt, 0, line.id);
			return true;
		}
		const goal = goalFor(range.start);
		if (focusNeighboringBlock(target, direction)) return true;
		focusRowAtGoal(target, direction, goal);
		return true;
	}

	function codeBodyIndexes(block: EditorCodeBlock): number[] {
		const indexes: number[] = [];
		for (let index = block.lineIndex; index < block.end; index++) {
			if (!isCodeFenceLine(block, index)) indexes.push(index);
		}
		return indexes;
	}

	function focusLineAt(index: number, offset: number) {
		const line = lines[index];
		if (!line) return;
		focusAt(index, offset, line.id);
	}

	/** The caret at the end of a row's drawn text: in a table that is the end of its last cell. */
	function focusRowEnd(index: number) {
		const end = drawnPoint({ line: index, offset: lines[index].text.length });
		focusLineAt(end.line, end.offset);
	}

	function focusTableEdge(span: TableSpan, edge: 'start' | 'end'): boolean {
		let row = edge === 'start' ? span.start : span.end - 1;
		if (row === span.start + 1) row += edge === 'start' ? 1 : -1;
		if (row < span.start || row >= span.end) return false;
		const cell = markdownTableCellRanges(lines[row]?.text ?? '')[0];
		focusLineAt(row, cell?.start ?? 0);
		return true;
	}

	/** Land inside a table instead of on its hidden delimiter. */
	function focusNeighboringBlock(index: number, direction: 1 | -1): boolean {
		const table = tableSpanAt(index);
		return table ? focusTableEdge(table, direction > 0 ? 'start' : 'end') : false;
	}

	type FenceBlock = {
		lineIndex: number;
		end: number;
		marker: string;
		openerText: string;
		closerIndex: number | null;
		closerText: string | null;
	};

	function openingFenceAt(index: number): { marker: string } | null {
		const line = lines[index];
		return line && !line.isCheck && !line.isBullet ? matchOpeningCodeFence(line.text) : null;
	}

	function isClosingFenceRow(line: Line | undefined, marker: string): boolean {
		return !!line && !line.isCheck && !line.isBullet && isClosingCodeFence(line.text, marker);
	}

	function snapshotFenceBlocks(): FenceBlock[] {
		const blocks: FenceBlock[] = [];
		for (const block of parsedMarkdownBlocks) {
			if (block.type !== 'code') continue;
			const opening = openingFenceAt(block.lineIndex);
			if (!opening) continue;
			const last = block.end - 1;
			const hasCloser = last > block.lineIndex && isClosingFenceRow(lines[last], opening.marker);
			blocks.push({
				lineIndex: block.lineIndex,
				end: block.end,
				marker: opening.marker,
				openerText: lines[block.lineIndex].text,
				closerIndex: hasCloser ? last : null,
				closerText: hasCloser ? lines[last].text : null
			});
		}
		return blocks;
	}

	/** Seal a new opening fence unless it pairs with a lone unclosed trailing fence. */
	function sealOpeningFence(index: number, before: readonly FenceBlock[]): boolean {
		const opening = openingFenceAt(index);
		if (!opening) return false;
		const blockAfter = snapshotFenceBlocks().find((block) => block.lineIndex === index);
		if (!blockAfter) return false;
		if (blockAfter.closerIndex !== null) {
			const paired = before.find(
				(block) => blockAfter.closerIndex! >= block.lineIndex && blockAfter.closerIndex! < block.end
			);
			// A lone unclosed fence at the end of the note has no body or closer of its own.
			if (
				paired &&
				paired.lineIndex === blockAfter.closerIndex &&
				paired.closerIndex === null &&
				paired.end === paired.lineIndex + 1
			) {
				return false;
			}
		}
		lines.splice(index + 1, 0, newLine(opening.marker));
		return true;
	}

	/**
	 * Keep a single-row text edit from changing the role of any other row (text, code line,
	 * opening or closing fence) or moving it to another block. Returns the edited row's new index.
	 */
	function repairCodeFences(index: number, before: readonly FenceBlock[]): number {
		const blockBefore = before.find((block) => index >= block.lineIndex && index < block.end);
		if (!blockBefore) {
			if (sealOpeningFence(index, before)) syncBody();
			return index;
		}
		if (index === blockBefore.lineIndex) {
			if (blockBefore.closerIndex === null) return index;
			const opening = openingFenceAt(index);
			const closer = lines[blockBefore.closerIndex];
			if (!opening) {
				lines.splice(blockBefore.closerIndex, 1);
				syncBody();
			} else if (closer && !isClosingFenceRow(closer, opening.marker)) {
				const indent = closer.text.match(/^ {0,3}/)?.[0] ?? '';
				closer.text = `${indent}${opening.marker}`;
				syncBody();
			}
			return index;
		}
		if (index === blockBefore.closerIndex) {
			if (isClosingFenceRow(lines[index], blockBefore.marker)) return index;
			if (
				blockBefore.closerText !== null &&
				lines[index].text.length < blockBefore.closerText.length
			) {
				lines.splice(blockBefore.lineIndex, 1);
				syncBody();
				return index - 1;
			}
			lines.splice(index + 1, 0, newLine(blockBefore.marker));
			syncBody();
			return index;
		}
		if (blockBefore.closerIndex === null || !isClosingFenceRow(lines[index], blockBefore.marker)) {
			return index;
		}
		if (blockBefore.closerIndex === index + 1) {
			lines.splice(blockBefore.closerIndex, 1);
		} else {
			lines.splice(index + 1, 0, newLine(blockBefore.openerText));
		}
		syncBody();
		return index;
	}

	function moveCodeRow(range: EditorRange, direction: 1 | -1): boolean {
		if (!range.collapsed) return false;
		const index = range.start.line;
		const block = markdownBlockAt(index);
		if (block?.type !== 'code') return false;
		const next = index + direction;
		if (next < 0 || next >= lines.length) {
			rememberEdit(range);
			if (direction > 0) return exitCode(range);
			lines.unshift(newLine());
			syncBody();
			focusLineAt(0, 0);
			return true;
		}
		const goal = goalFor(range.start);
		if (focusNeighboringBlock(next, direction)) return true;
		focusRowAtGoal(next, direction, goal);
		return true;
	}

	function movePlainRow(range: EditorRange, direction: 1 | -1): boolean {
		if (!range.collapsed || markdownBlockAt(range.start.line)) return false;
		const index = range.start.line;
		const next = index + direction;
		if (next < 0 || next >= lines.length) {
			// The first line's ArrowUp goes to its start and the last line's ArrowDown to its end.
			landVertical(index, direction < 0 ? 0 : lines[index].text.length, goalFor(range.start));
			return true;
		}
		if (focusNeighboringBlock(next, direction)) return true;
		focusRowAtGoal(next, direction, goalFor(range.start));
		return true;
	}

	/**
	 * Where the caret is drawn for a text offset, or null when that offset has no box.
	 * It is read from the neighbouring character's box: a collapsed caret at a soft
	 * wrap is drawn at the end of the line above, though the text after it starts the next.
	 */
	function caretRect(index: number, offset: number): DOMRect | null {
		const length = lines[index]?.text.length ?? 0;
		const after = offset < length ? characterBox(index, offset) : null;
		if (after) return new DOMRect(after.left, after.top, 0, after.height);
		const before =
			offset > 0 ? characterBox(index, graphemeBefore(lines[index].text, offset)) : null;
		if (before) return new DOMRect(before.right, before.top, 0, before.height);
		const point = caretNode(index, offset);
		if (!point) return null;
		const range = document.createRange();
		try {
			range.setStart(point.node, point.offset);
		} catch {
			return null;
		}
		const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
		return rect.height > 0 ? rect : null;
	}

	function characterBox(index: number, offset: number): DOMRect | null {
		const start = caretNode(index, offset);
		const end = caretNode(index, graphemeAfter(lines[index]?.text ?? '', offset));
		if (!start || !end) return null;
		const range = document.createRange();
		try {
			range.setStart(start.node, start.offset);
			range.setEnd(end.node, end.offset);
		} catch {
			return null;
		}
		return [...range.getClientRects()].find((rect) => rect.width > 0 && rect.height > 0) ?? null;
	}

	function caretStop(index: number, offset: number): CaretStop | null {
		const rect = caretRect(index, offset);
		return rect ? { offset, x: rect.left, top: rect.top, bottom: rect.bottom } : null;
	}

	/**
	 * The caret stops of the visual line holding `offset`, within `from`…`to` of the row.
	 * It measures outward from `offset` until the line changes, so a long wrapped
	 * paragraph costs one visual line, not the whole row. It steps by whole graphemes: a
	 * browser can draw a caret inside an emoji, and a key pressed there would split it.
	 */
	function visualLineAt(
		index: number,
		offset: number,
		from = 0,
		to = lines[index]?.text.length ?? 0
	): CaretStop[] {
		const anchor = caretStop(index, offset);
		if (!anchor) return [];
		const text = lines[index].text;
		const before: CaretStop[] = [];
		for (let cursor = offset; cursor > from;) {
			cursor = graphemeBefore(text, cursor);
			const stop = cursor < from ? null : caretStop(index, cursor);
			if (!stop) continue;
			if (!sameVisualLine(anchor, stop)) break;
			before.push(stop);
		}
		const after: CaretStop[] = [];
		for (let cursor = offset; cursor < to;) {
			cursor = graphemeAfter(text, cursor);
			const stop = cursor > to ? null : caretStop(index, cursor);
			if (!stop) continue;
			if (!sameVisualLine(anchor, stop)) break;
			after.push(stop);
		}
		return [...before.reverse(), anchor, ...after];
	}

	/**
	 * Set while End holds the caret behind the last character of a line that wraps without a
	 * space. Its offset is also the start of the next visual line, and measures as that one.
	 */
	let wrapEnd: EditorPoint | null = null;

	function atWrapEnd(point: EditorPoint): boolean {
		return wrapEnd !== null && comparePoints(wrapEnd, point) === 0;
	}

	/** The caret stops of the visual line a caret is drawn on. */
	function visualLineOf(point: EditorPoint): CaretStop[] {
		const { line, offset } = point;
		return visualLineAt(line, atWrapEnd(point) ? graphemeBefore(lines[line].text, offset) : offset);
	}

	/**
	 * End on a line that wraps without a space (Chinese, Japanese, a long link, emoji): only the
	 * browser's own move leaves the caret behind its last character. False on any other line,
	 * where `lineEnd` is the place.
	 */
	function moveToWrapEnd(alter: 'move' | 'extend', { line, offset }: EditorPoint): boolean {
		const text = lines[line].text;
		const selection = window.getSelection();
		if (!selection || offset >= text.length || /\s/.test(text[offset])) return false;
		selection.modify(alter, 'forward', 'lineboundary');
		const placed = selectionEnds()?.focus;
		wrapEnd = placed && placed.offset < text.length ? placed : null;
		return true;
	}

	/**
	 * The horizontal position a run of ArrowUp / ArrowDown aims for. It is kept while each
	 * press lands where the last one left the caret, so a short row does not pull later rows
	 * to its end. `column` stands in for `x` where the browser draws nothing to measure.
	 */
	type VerticalGoal = { lineId: number; offset: number; x: number | null; column: number };
	let verticalGoal: VerticalGoal | null = null;

	function goalFor(point: EditorPoint): VerticalGoal {
		const lineId = lines[point.line]?.id ?? -1;
		if (verticalGoal?.lineId === lineId && verticalGoal.offset === point.offset)
			return verticalGoal;
		const x = atWrapEnd(point)
			? characterBox(point.line, graphemeBefore(lines[point.line].text, point.offset))?.right
			: caretRect(point.line, point.offset)?.left;
		return { lineId, offset: point.offset, x: x ?? null, column: point.offset };
	}

	function landVertical(index: number, offset: number, goal: VerticalGoal) {
		focusLineAt(index, offset);
		verticalGoal = { ...goal, lineId: lines[index]?.id ?? -1, offset };
	}

	/** The offset in `from`…`to` of a row nearest the goal, on its first visual line going down or last going up. */
	function offsetAtGoal(
		index: number,
		direction: 1 | -1,
		goal: VerticalGoal,
		from = 0,
		to = lines[index]?.text.length ?? 0
	): number {
		const visualLine =
			goal.x === null ? [] : visualLineAt(index, direction > 0 ? from : to, from, to);
		if (visualLine.length > 0 && goal.x !== null) return offsetNearestX(visualLine, goal.x);
		return Math.min(from + goal.column, to);
	}

	function focusRowAtGoal(index: number, direction: 1 | -1, goal: VerticalGoal) {
		landVertical(index, offsetAtGoal(index, direction, goal), goal);
	}

	/** ArrowUp / ArrowDown inside a row that wraps: the caret moves one visual line and stays in the row. */
	function moveWithinRow(range: EditorRange, direction: 1 | -1): boolean {
		if (!range.collapsed || tableSpanAt(range.start.line)) return false;
		const { line } = range.start;
		const text = lines[line].text;
		const current = visualLineOf(range.start);
		if (current.length === 0) return false;
		// The next visual line starts past this one's edge; hidden markdown there has no box.
		let target: CaretStop[] = [];
		let edge = direction < 0 ? current[0].offset : current.at(-1)!.offset;
		while (target.length === 0 && (direction < 0 ? edge > 0 : edge < text.length)) {
			edge = direction < 0 ? graphemeBefore(text, edge) : graphemeAfter(text, edge);
			target = visualLineAt(line, edge);
		}
		if (target.length === 0) return false;
		const goal = goalFor(range.start);
		landVertical(line, goal.x === null ? edge : offsetNearestX(target, goal.x), goal);
		return true;
	}

	/** Home as in VS Code: the start of the visual line, then the first non-blank character, then column 0. */
	function homeOffset(point: EditorPoint): number {
		const text = lines[point.line]?.text ?? '';
		const firstText = text.length - text.trimStart().length;
		const lineStart = visualLineOf(point)[0]?.offset ?? 0;
		if (lineStart > 0 && point.offset !== lineStart) return lineStart;
		return point.offset === firstText ? 0 : firstText;
	}

	/** End as in VS Code: the end of the visual line, then the end of the row. */
	function endOffset(point: EditorPoint): number {
		const length = lines[point.line]?.text.length ?? 0;
		if (atWrapEnd(point)) return length;
		const lineEnd = visualLineAt(point.line, point.offset).at(-1)?.offset ?? length;
		return point.offset === lineEnd ? length : lineEnd;
	}

	const applePlatform = isApplePlatform();
	let findOpen = $state(false);
	let findQuery = $state('');
	let findReplacement = $state('');
	let findCaseSensitive = $state(false);
	let findReplaceOpen = $state(false);
	let findCurrent = $state(-1);
	let findField = $state<HTMLInputElement>();
	let replaceField = $state<HTMLInputElement>();
	/** Where the caret was when find opened; a new query searches from here, as in VS Code. */
	let findOrigin: EditorPoint = { line: 0, offset: 0 };
	/**
	 * The rows as find and the extra cursors search them: drawn text only. Hidden syntax
	 * keeps its length as a character no query holds, so a match's offsets are the note's.
	 */
	function searchRows(): string[] {
		function visibleText(text: string) {
			// A chip's name is part of the marker too. Replacing it could break the link.
			return isPhotoMarkerLine(text) ? '\u0000'.repeat(text.length) : text;
		}
		return lines.map((line, index) => {
			if (hiddenRow(index)) return '';
			const block = markdownBlockAt(index);
			if (block?.type === 'code') return line.text;
			if (!block) return visibleText(line.text);
			let drawn = '';
			for (const cell of markdownTableCellRanges(line.text)) {
				drawn +=
					'\u0000'.repeat(cell.start - drawn.length) +
					visibleText(line.text.slice(cell.start, cell.end));
			}
			return drawn + '\u0000'.repeat(line.text.length - drawn.length);
		});
	}

	const findResults = $derived(
		findOpen ? findMatches(searchRows(), findQuery, findCaseSensitive) : []
	);
	const findIndex = $derived(
		findResults.length === 0 ? -1 : Math.min(Math.max(findCurrent, 0), findResults.length - 1)
	);

	async function openFind(withReplace: boolean) {
		const range = editorRange();
		if (range && !range.collapsed && range.start.line === range.end.line) {
			findQuery = lines[range.start.line].text.slice(range.start.offset, range.end.offset);
		}
		findOrigin = range?.start ?? { line: 0, offset: 0 };
		findOpen = true;
		if (withReplace) findReplaceOpen = true;
		findCurrent = matchFrom(findResults, findOrigin.line, findOrigin.offset);
		await tick();
		const field = withReplace && findQuery.length > 0 ? replaceField : findField;
		field?.focus();
		field?.select();
	}

	function closeFind(selectMatch: boolean) {
		const match = findResults[findIndex];
		findOpen = false;
		if (selectMatch && match) selectAt(match.line, match.start, match.line, match.end);
		else if (selectMatch) selectAt(findOrigin.line, findOrigin.offset);
	}

	function searchFromOrigin() {
		findCurrent = matchFrom(findResults, findOrigin.line, findOrigin.offset);
		revealMatch(findResults[findIndex]);
	}

	function stepMatch(direction: 1 | -1) {
		const total = findResults.length;
		if (total === 0) return;
		findCurrent = (findIndex + direction + total) % total;
		const match = findResults[findCurrent];
		findOrigin = { line: match.line, offset: match.start };
		// From the editor the match becomes the selection; from the bar the bar keeps focus.
		if (document.activeElement === container) {
			selectAt(match.line, match.start, match.line, match.end);
		}
		revealMatch(match);
	}

	function replaceCurrentMatch() {
		const match = findResults[findIndex];
		if (!match) return;
		rememberEdit();
		const replacement = tableSpanAt(match.line) ? tableCellText(findReplacement) : findReplacement;
		lines[match.line].text = replaceInRow(lines[match.line].text, [match], replacement);
		syncBody();
		findOrigin = { line: match.line, offset: match.start + replacement.length };
		searchFromOrigin();
	}

	function replaceAllMatches() {
		if (findResults.length === 0) return;
		rememberEdit();
		const byLine = new Map<number, FindMatch[]>();
		for (const match of findResults)
			byLine.set(match.line, [...(byLine.get(match.line) ?? []), match]);
		for (const [line, matches] of byLine) {
			const replacement = tableSpanAt(line) ? tableCellText(findReplacement) : findReplacement;
			lines[line].text = replaceInRow(lines[line].text, matches, replacement);
		}
		syncBody();
		findCurrent = -1;
	}

	/** Runs a find shortcut. False when it does not apply, so the key keeps its usual meaning. */
	function runFindShortcut(shortcut: FindShortcut): boolean {
		if (shortcut === 'find' || shortcut === 'replace') {
			void openFind(shortcut === 'replace');
			return true;
		}
		if (shortcut === 'replaceAll') {
			if (!findOpen) return false;
			replaceAllMatches();
			return true;
		}
		if (!findOpen) {
			void openFind(false);
			return true;
		}
		stepMatch(shortcut === 'next' ? 1 : -1);
		return true;
	}

	/** The DOM range of every match, as last drawn. */
	let findRanges = $state.raw<(Range | null)[]>([]);

	function matchRange(match: FindMatch): Range | null {
		const start = caretNode(match.line, match.start);
		const end = caretNode(match.line, match.end);
		if (!start || !end) return null;
		const range = document.createRange();
		try {
			range.setStart(start.node, start.offset);
			range.setEnd(end.node, end.offset);
		} catch {
			return null;
		}
		return range;
	}

	/** Scrolls the note so a match sits below the find bar. */
	function revealMatch(match: FindMatch | undefined) {
		const scroller = container?.closest('.scrollable') as HTMLElement | null;
		const range = match ? matchRange(match) : null;
		if (!scroller || !range) return;
		const viewport = scroller.getBoundingClientRect();
		const bar = findField?.closest('[data-editor-find]');
		const padding = (bar?.getBoundingClientRect().height ?? 0) + 24;
		scroller.scrollTop = scrollTopForReveal(
			scroller.scrollTop,
			range.getBoundingClientRect(),
			viewport,
			padding
		);
	}

	$effect(() => {
		if (!findOpen || typeof CSS === 'undefined' || !('highlights' in CSS)) return;
		void editorItems;
		const ranges = findResults.map(matchRange);
		findRanges = ranges;
		const matches = new Highlight();
		for (const range of ranges) if (range) matches.add(range);
		CSS.highlights.set('note-find-match', matches);
		return () => {
			CSS.highlights.delete('note-find-match');
		};
	});

	// Apart from the ranges above, so a step through a long list of matches moves one range
	// and does not draw every match again.
	$effect(() => {
		const range = findRanges[findIndex];
		const matches = range && CSS.highlights.get('note-find-match');
		if (!range || !matches) return;
		matches.delete(range);
		CSS.highlights.set('note-find-current', new Highlight(range));
		return () => {
			CSS.highlights.delete('note-find-current');
			matches.add(range);
		};
	});

	/**
	 * Mod+D cursors. The primary cursor is the DOM selection; the extra ones live in
	 * the model, are drawn by the highlight API and a caret layer, and take every
	 * typed character, Backspace, Delete, and single-line paste with the primary.
	 */
	let extraCursors = $state<Cursor[]>([]);
	let primaryCursor: Cursor | null = null;
	let lastAddedCursor: Cursor | null = null;
	/** Mod+D from a bare caret matches whole words, as in VS Code. */
	let cursorWholeWord = false;
	/** The run of edits since the cursors were placed shares one undo step per kind. */
	let cursorEditKind: CursorEdit['kind'] | null = null;
	let cursorLayer = $state<HTMLElement>();
	/**
	 * Where each extra caret is drawn. The key changes only when the cursors
	 * themselves change, so a caret is redrawn (and its blink restarted) on a move
	 * or an edit, and merely shifted when the note scrolls or resizes under it.
	 */
	let cursorMarks = $state<{ key: string; left: number; top: number; height: number }[]>([]);
	let cursorEpoch = 0;

	function cursorFromRange(range: EditorRange | null): Cursor | null {
		if (!range || range.start.line !== range.end.line) return null;
		return { line: range.start.line, start: range.start.offset, end: range.end.offset };
	}

	function placeCursors(primary: Cursor, extras: Cursor[]) {
		primaryCursor = primary;
		extraCursors = extras;
		cursorEditKind = null;
		selectAt(primary.line, primary.start, primary.line, primary.end);
	}

	function clearExtraCursors() {
		if (extraCursors.length === 0) return;
		extraCursors = [];
		lastAddedCursor = null;
		cursorEditKind = null;
	}

	/** The selection Mod+D and Mod+Shift+L search for: the selected text, or the word at the caret. */
	function cursorNeedle(): { cursor: Cursor; wholeWord: boolean } | null {
		const current = cursorFromRange(editorRange());
		if (!current) return null;
		if (current.start !== current.end) return { cursor: current, wholeWord: false };
		const word = wordAt(lines[current.line].text, current.start);
		return word ? { cursor: { line: current.line, ...word }, wholeWord: true } : null;
	}

	function addNextOccurrence() {
		const current = cursorFromRange(editorRange());
		if (!current) return;
		if (current.start === current.end) {
			const needle = cursorNeedle();
			if (!needle) return;
			cursorWholeWord = true;
			lastAddedCursor = needle.cursor;
			placeCursors(needle.cursor, []);
			return;
		}
		if (!primaryCursor || !sameCursor(primaryCursor, current)) {
			primaryCursor = current;
			extraCursors = [];
			cursorWholeWord = false;
			lastAddedCursor = current;
		}
		const rows = searchRows();
		const needle = lines[current.line].text.slice(current.start, current.end);
		const next = nextOccurrence(
			rows,
			needle,
			lastAddedCursor ?? current,
			[current, ...extraCursors],
			cursorWholeWord
		);
		if (!next) return;
		lastAddedCursor = next;
		cursorEditKind = null;
		extraCursors = [...extraCursors, next];
		revealMatch(next);
	}

	function selectAllOccurrences() {
		const needle = cursorNeedle();
		if (!needle) return;
		const { line, start, end } = needle.cursor;
		const occurrences = allOccurrences(
			searchRows(),
			lines[line].text.slice(start, end),
			needle.wholeWord
		);
		cursorWholeWord = needle.wholeWord;
		lastAddedCursor = occurrences.at(-1) ?? null;
		placeCursors(
			needle.cursor,
			occurrences.filter((cursor) => !sameCursor(cursor, needle.cursor))
		);
	}

	function editAllCursors(primary: Cursor, edit: CursorEdit) {
		const cursors = [primary, ...extraCursors];
		const result = applyCursorEdit(
			lines.map((line) => line.text),
			cursors,
			edit,
			new Set(cursors.filter((cursor) => tableSpanAt(cursor.line)).map((cursor) => cursor.line))
		);
		if (!result.changed.size) return;
		if (cursorEditKind !== edit.kind) rememberEdit();
		cursorEditKind = edit.kind;
		lastTyping = null;
		for (const [line, text] of result.changed) lines[line].text = text;
		syncBody();
		const [next, ...rest] = result.cursors;
		primaryCursor = next;
		extraCursors = rest;
		selectAt(next.line, next.end);
	}

	/**
	 * Typing, Backspace, and Delete at every cursor. False for any other input, which ends the
	 * extra cursors. Composed text is typing too, and joins in once it is committed.
	 */
	function inputAtAllCursors(event: InputEvent): boolean {
		const type = event.inputType;
		let edit: CursorEdit | null = null;
		if (type === 'insertText' && event.data && !/[\r\n]/.test(event.data)) {
			edit = { kind: 'insert', text: event.data };
		} else if (type === 'deleteContentBackward') edit = { kind: 'deleteBackward' };
		else if (type === 'deleteContentForward') edit = { kind: 'deleteForward' };
		const primary = cursorFromRange(editorRange());
		if (!edit || !primary) return false;
		event.preventDefault();
		editAllCursors(primary, edit);
		return true;
	}

	function paintCursors(restartBlink = false) {
		if (!cursorLayer || extraCursors.length === 0) {
			cursorMarks = [];
			return;
		}
		if (restartBlink) cursorEpoch += 1;
		const origin = cursorLayer.getBoundingClientRect();
		cursorMarks = extraCursors.flatMap((cursor, index) => {
			const rect = caretRect(cursor.line, cursor.end);
			if (!rect) return [];
			return [
				{
					key: `${cursorEpoch}:${index}`,
					left: rect.left - origin.left,
					top: rect.top - origin.top,
					height: rect.height
				}
			];
		});
	}

	$effect(() => {
		void editorItems;
		void uiStore.rawMarkdown;
		void activeHighlightVersion;
		// The cursors or the text changed: every caret is drawn afresh.
		paintCursors(true);
		if (typeof CSS === 'undefined' || !('highlights' in CSS)) return;
		const selections = new Highlight();
		for (const cursor of extraCursors) {
			const range = cursor.start === cursor.end ? null : matchRange(cursor);
			if (range) selections.add(range);
		}
		CSS.highlights.set('note-extra-selection', selections);
		return () => CSS.highlights.delete('note-extra-selection');
	});

	// Keep the caret intact when an async grammar load swaps text nodes for coloured
	// spans inside a code block (activeHighlightVersion already defers during composing).
	$effect.pre(() => {
		const version = activeHighlightVersion;
		if (version === renderedHighlightVersion) return;
		renderedHighlightVersion = version;
		if (applyingEdit) return;
		const caret = container && document.activeElement === container ? editorRange() : null;
		if (
			caret &&
			markdownBlocks.some(
				(block) =>
					block.type === 'code' && caret.start.line < block.end && caret.end.line >= block.lineIndex
			)
		) {
			pendingHighlightCaret = { range: caret, reversed: selectionIsReversed() };
		}
	});

	$effect(() => {
		void activeHighlightVersion;
		const pending = pendingHighlightCaret;
		if (!pending) return;
		pendingHighlightCaret = null;
		if (composing || applyingEdit || !container || document.activeElement !== container) return;
		const { start, end } = pending.range;
		const startDom = caretNode(start.line, start.offset);
		const endDom = caretNode(end.line, end.offset);
		if (!startDom || !endDom) return;
		const selection = window.getSelection();
		if (pending.reversed) {
			selection?.setBaseAndExtent(endDom.node, endDom.offset, startDom.node, startDom.offset);
		} else {
			selection?.setBaseAndExtent(startDom.node, startDom.offset, endDom.node, endDom.offset);
		}
	});

	onMount(() => {
		if (!container) return;
		const observer = new ResizeObserver(() => paintCursors());
		observer.observe(container);
		return () => observer.disconnect();
	});

	let caretLockFrame: number | null = null;
	function lockCaret(line: number, offset: number) {
		cancelCaretLock();
		caretLockFrame = requestAnimationFrame(() => {
			caretLockFrame = null;
			if (document.activeElement !== container) return;
			const now = editorRange();
			if (now?.collapsed && now.start.line === line && now.start.offset === offset) return;
			selectAt(line, offset);
		});
	}

	function cancelCaretLock() {
		if (caretLockFrame === null) return;
		cancelAnimationFrame(caretLockFrame);
		caretLockFrame = null;
	}

	function paragraphAfter(block: EditorMarkdownBlock): number {
		let index = block.end;
		if (
			block.type === 'code' &&
			!(index - 1 > block.lineIndex && isCodeFenceLine(block, index - 1))
		) {
			const opening = matchOpeningCodeFence(lines[block.lineIndex].text);
			if (opening) lines.splice(index++, 0, newLine(opening.marker));
		}
		lines.splice(index, 0, newLine());
		syncBody();
		focusLineAt(index, 0);
		return index;
	}

	function exitCode(range: EditorRange): boolean {
		const block = markdownBlockAt(range.start.line);
		if (block?.type !== 'code') return false;
		paragraphAfter(block);
		return true;
	}

	function codeFenceBetween(index: number, nextIndex: number): boolean {
		const current = markdownBlockAt(index);
		const next = markdownBlockAt(nextIndex);
		if (current?.type === 'code' && isCodeFenceLine(current, index)) return true;
		if (next?.type === 'code' && isCodeFenceLine(next, nextIndex)) return true;
		if (current?.type === 'code' && next !== current) return true;
		if (next?.type === 'code' && current !== next) return true;
		return false;
	}

	// A dragged handle can land on either side of the checkbox or level arrow.
	// The model reads that as offset zero, but iOS draws the handle at the DOM
	// boundary. Move only those endpoints, keeping the native selection direction.
	function taskTextBoundary(node: Node, offset: number): DomPoint | null {
		const row = closestLineElement(node);
		if (!row?.hasAttribute('data-task-row')) return null;
		const text = row.querySelector('[data-line-text]');
		if (!text || text.contains(node)) return null;
		const after =
			node === row
				? offset > Array.prototype.indexOf.call(row.childNodes, text)
				: !!(text.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
		const index = Number(row.dataset.editorLine);
		return caretNode(index, after ? lines[index].text.length : 0);
	}

	let pendingHorizontalMoves = 0;
	function alignTaskSelection() {
		const selection = window.getSelection();
		if (!selection || !container) return;
		const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
		if (
			!anchorNode ||
			!focusNode ||
			!container.contains(anchorNode) ||
			!container.contains(focusNode)
		)
			return;
		const anchor = taskTextBoundary(anchorNode, anchorOffset);
		const focus = selection.isCollapsed ? anchor : taskTextBoundary(focusNode, focusOffset);
		if (!anchor && !focus) return;
		selection.setBaseAndExtent(
			anchor?.node ?? anchorNode,
			anchor?.offset ?? anchorOffset,
			focus?.node ?? focusNode,
			focus?.offset ?? focusOffset
		);
	}

	function handleSelectionChange() {
		if (!container) return;
		if (
			document.activeElement === container &&
			!composing &&
			!applyingEdit &&
			!pendingHorizontalMoves
		)
			alignTaskSelection();
		if (wrapEnd) {
			const focus = selectionEnds()?.focus;
			if (!focus || !atWrapEnd(focus)) wrapEnd = null;
		}
		const line = editorRange()?.start.line;
		const inBlock = line !== undefined && markdownBlockAt(line) !== null;
		container.spellcheck = !inBlock;
		if (document.activeElement !== container) return;
		lastSelection = selectionEnds() ?? lastSelection;
		// A selection the cursors did not place, from a drag or the keyboard, ends them.
		if (extraCursors.length > 0 && !composing) {
			const primary = cursorFromRange(editorRange());
			if (!primary || !primaryCursor || !sameCursor(primary, primaryCursor)) clearExtraCursors();
		}
		formatSettledTables();
		followCaret();
	}

	let lastSerializedBody = body;
	/** Every row but an empty draft task. */
	function savedLines(): Line[] {
		return lines.filter((line) => line.id !== draftTaskId || line.text.trim() !== '');
	}

	function serializedBody(): string {
		return serializeLines(savedLines());
	}

	let syncBodyTimer: ReturnType<typeof setTimeout> | null = null;
	let bodyRevision = 0;
	function syncBody(immediate = false) {
		if (immediate) {
			if (syncBodyTimer) {
				clearTimeout(syncBodyTimer);
				syncBodyTimer = null;
			}
			lastSerializedBody = serializedBody();
			// Only a real change is input. The owner's save timer calls syncBodyNow,
			// and reporting input there re-armed that timer forever.
			if (lastSerializedBody === body) return;
			tablesNeedFormat = true;
			body = lastSerializedBody;
			oninput?.();
			return;
		}
		bodyRevision++;
		tablesNeedFormat = true;
		oninput?.();
		if (syncBodyTimer) clearTimeout(syncBodyTimer);
		syncBodyTimer = setTimeout(() => {
			syncBodyTimer = null;
			lastSerializedBody = serializedBody();
			body = lastSerializedBody;
		}, 300);
	}

	/** Write the body out now, and give it back for an owner whose binding is going. */
	export function syncBodyNow(): string {
		syncBody(true);
		return lastSerializedBody;
	}

	/** End an open composition and keep its text; the editor is about to close. */
	export function finishInput(): string {
		if (composing) {
			setComposing(false);
			compositionStart = null;
			// Closing or blurring must never put the caret back and reopen the keyboard.
			clearExtraCursors();
			reconcileDom(null, 0);
		}
		return syncBodyNow();
	}

	/** When the newest text step that `adoptBody` dropped was made. */
	let droppedUndoAt = 0;

	/**
	 * The row to hold still while the text above it changes: the one with the caret when
	 * it is in view, else the first one in view. None while the top of the text shows,
	 * where what is added there is to be seen.
	 */
	function rowInView(scroller: HTMLElement, caretLine: number | null): number | null {
		const view = scroller.getBoundingClientRect();
		const caretRow = caretLine === null ? null : lineElement(caretLine)?.getBoundingClientRect();
		if (caretRow && caretRow.bottom > view.top && caretRow.top < view.bottom) return caretLine;
		const showing = (element: Element) => element.getBoundingClientRect().bottom > view.top;
		for (const item of container?.children ?? []) {
			if (!showing(item)) continue;
			const row = [...item.querySelectorAll('[data-editor-line]')].find(showing);
			// Only the padding below a block's last row shows.
			if (!row) continue;
			const line = lineIndexOfElement(row);
			return line === 0 && row.getBoundingClientRect().top >= view.top ? null : line;
		}
		return null;
	}

	let holdFrame = 0;

	/**
	 * Scroll so that `line` shows at `top`. A chunk that was offscreen has no height until
	 * the browser has drawn it, so the note can be too short to scroll that far: the space
	 * is kept for the two frames that takes, and the row is measured again after them. A
	 * note that did not scroll has no such chunk: space kept there would show the title
	 * scrolled away and back.
	 */
	function holdRow(scroller: HTMLElement, line: number, top: number, scrolled: boolean) {
		cancelAnimationFrame(holdFrame);
		const off = () => (lineElement(line)?.getBoundingClientRect().top ?? top) - top;
		if (!container) return;
		if (scrolled) {
			const above = off() + top - container.getBoundingClientRect().top;
			container.style.minHeight = `${above + scroller.clientHeight}px`;
		}
		scroller.scrollTop += off();
		const scrolledTo = scroller.scrollTop;
		holdFrame = requestAnimationFrame(() => {
			holdFrame = requestAnimationFrame(() => {
				if (!container) return;
				// Scrolled since, by the person or by the browser holding the text still itself.
				if (scroller.scrollTop === scrolledTo) scroller.scrollTop += off();
				container.style.minHeight = '';
			});
		});
	}

	/**
	 * Show a body that changed elsewhere (another device, MCP). Refused while
	 * typing is still settling, so input the model has not caught up with is
	 * never replaced. Undo history belongs to the replaced text, so it is dropped.
	 * Every row is drawn anew, so the browser cannot hold its scroll position itself:
	 * the text the person is at stays where it is on screen. The empty task they opened is
	 * not in any body, so it is put back below the row it stood under.
	 */
	export function adoptBody(text: string): boolean {
		if (composing || syncBodyTimer) return false;
		if (text === lastSerializedBody) return true;
		clearExtraCursors();
		const focused = !!container && document.activeElement === container;
		const left = focused ? null : lastSelection;
		const reversed = left ? comparePoints(left.anchor, left.focus) > 0 : selectionIsReversed();
		const caret: RowSpan | null = left
			? { start: reversed ? left.focus : left.anchor, end: reversed ? left.anchor : left.focus }
			: focused
				? editorRange()
				: null;
		const scroller = container?.closest<HTMLElement>('.scrollable');
		const held = scroller
			? rowInView(scroller, focused && caret ? (reversed ? caret.start : caret.end).line : null)
			: null;
		const heldTop = held === null ? 0 : (lineElement(held)?.getBoundingClientRect().top ?? 0);
		const scrolled = !!scroller && scroller.scrollHeight > scroller.clientHeight;
		const draftLine = caret && !comparePoints(caret.start, caret.end) ? caret.start.line : -1;
		const caretRow = lines[draftLine];
		const draft = caretRow?.id === draftTaskId && !caretRow?.text.trim() ? caretRow : null;
		const previous = lines.map((row) => row.text);
		applyingEdit = true;
		try {
			lines = parseBodyToLines(text);
			let draftAt = 0;
			if (draft && draftLine > 0) {
				const line = draftLine - 1;
				const above = {
					start: { line, offset: 0 },
					end: { line, offset: previous[line].length }
				};
				const kept = previous.filter((_, index) => index !== draftLine);
				const rows = lines.map((row) => row.text);
				draftAt = mapRowSpan(above, kept, rows).end.line + 1;
			}
			if (draft) lines.splice(draftAt, 0, draft);
			else draftTaskId = null;
			lastSerializedBody = text;
			body = text;
			droppedUndoAt = Math.max(droppedUndoAt, undoStack.at(-1)?.at ?? 0);
			undoStack.length = 0;
			redoStack.length = 0;
			lastTyping = null;
			lastTitleTyping = null;
			// A body from elsewhere is shown as written; tables format after the next edit.
			tablesNeedFormat = false;
			caretTableId = null;
			const next = lines.map((row) => row.text);
			if (caret) {
				const inDraft = { line: draftAt, offset: caret.start.offset };
				const mapped = draft ? { start: inDraft, end: inDraft } : mapRowSpan(caret, previous, next);
				const start = drawnPoint(mapped.start);
				const end = drawnPoint(mapped.end);
				if (focused) selectAt(start.line, start.offset, end.line, end.offset, reversed);
				else
					lastSelection = reversed ? { anchor: end, focus: start } : { anchor: start, focus: end };
			}
			if (scroller && held !== null) {
				const point = { line: held, offset: 0 };
				const { line } =
					draft && held === draftLine
						? { line: draftAt }
						: drawnPoint(mapRowSpan({ start: point, end: point }, previous, next).start);
				flushSync();
				holdRow(scroller, line, heldTop, scrolled);
			}
		} finally {
			applyingEdit = false;
		}
		return true;
	}

	function lineElement(index: number): HTMLElement | null {
		return container?.querySelector(`[data-editor-line="${index}"]`) as HTMLElement | null;
	}

	function textElement(index: number): HTMLElement | null {
		return lineElement(index)?.querySelector('[data-line-text]') as HTMLElement | null;
	}

	function closestLineElement(node: Node | null): HTMLElement | null {
		const element = node instanceof Element ? node : node?.parentElement;
		return element?.closest('[data-editor-line]') as HTMLElement | null;
	}

	function lineIndexOfElement(node: Node | null): number | null {
		const row = closestLineElement(node);
		if (!row || !container?.contains(row)) return null;
		const index = Number(row.dataset.editorLine);
		return Number.isInteger(index) && lines[index] ? index : null;
	}

	function comparePoints(a: EditorPoint, b: EditorPoint): number {
		if (a.line !== b.line) return a.line - b.line;
		return a.offset - b.offset;
	}

	/** Resolve a boundary between the host's or a chunk's children to a line point. */
	function pointBetweenRows(parent: Element, offset: number): EditorPoint | null {
		for (
			let child: ChildNode | null = parent.childNodes[offset] ?? null;
			child;
			child = child.nextSibling
		) {
			if (!(child instanceof Element)) continue;
			const row = child.closest('[data-editor-line]') ?? child.querySelector('[data-editor-line]');
			const line = lineIndexOfElement(row);
			if (line !== null) return { line, offset: 0 };
		}
		const rows = parent.querySelectorAll('[data-editor-line]');
		const line = lineIndexOfElement(rows[rows.length - 1] ?? null) ?? lines.length - 1;
		return { line, offset: lines[line]?.text.length ?? 0 };
	}

	/** Only an empty row or cell owns a synthetic space. Native input can land on either side. */
	function domText(element: HTMLElement, range?: Range): string {
		const text = range ? range.toString() : (element.textContent ?? '');
		if (!text.includes(CARET_HOLDER)) return text;
		if (element.hasAttribute('data-caret-holder')) return text.replace(CARET_HOLDER, '');
		if (!element.querySelector('[data-caret-holder]')) return text;
		const copy = range ? range.cloneContents() : (element.cloneNode(true) as HTMLElement);
		for (const holder of copy.querySelectorAll('[data-caret-holder]')) {
			holder.textContent = (holder.textContent ?? '').replace(CARET_HOLDER, '');
		}
		return copy.textContent ?? '';
	}

	function pointFromDom(node: Node | null, offset: number): EditorPoint | null {
		if (!container || !node) return null;
		if (node === container || (node instanceof HTMLElement && node.dataset.editorChunk === '')) {
			return pointBetweenRows(node as Element, offset);
		}

		const row = closestLineElement(node);
		if (!row || !container.contains(row)) {
			if (node instanceof Element && container.contains(node)) {
				return pointBetweenRows(node, offset);
			}
			return null;
		}
		const line = lineIndexOfElement(row);
		if (line === null || !lines[line]) return null;
		const text = row.querySelector('[data-line-text]') as HTMLElement | null;
		if (!text) return null;

		if (node === row) {
			const local = offset >= row.childNodes.length ? domText(text).length : 0;
			return { line, offset: local };
		}

		let local = 0;
		try {
			if (text === node || text.contains(node)) {
				const range = document.createRange();
				range.selectNodeContents(text);
				range.setEnd(node, offset);
				local = domText(text, range).length;
			} else if (row.contains(node)) {
				const position = text.compareDocumentPosition(node);
				local = position & Node.DOCUMENT_POSITION_FOLLOWING ? lines[line].text.length : 0;
			} else if (node.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING) {
				local = lines[line].text.length;
			}
		} catch {
			local = 0;
		}
		return { line, offset: local };
	}

	function rangeOverlapsLine(nativeRange: Range, row: Element): boolean {
		const text = row.querySelector('[data-line-text]');
		if (!text) return false;
		const lineRange = document.createRange();
		try {
			const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
			const first = walker.nextNode();
			if (first) {
				let last = first;
				for (let next = walker.nextNode(); next; next = walker.nextNode()) last = next;
				lineRange.setStart(first, 0);
				lineRange.setEnd(last, last.textContent?.length ?? 0);
			} else {
				lineRange.selectNode(text);
			}
			// Exclusive overlap against the text node. A Shift+ArrowUp caret parked at
			// the end of the previous line is the same visual start as this row, but
			// Range.intersectsNode still reports that previous line as selected.
			return (
				nativeRange.compareBoundaryPoints(Range.END_TO_START, lineRange) < 0 &&
				nativeRange.compareBoundaryPoints(Range.START_TO_END, lineRange) > 0
			);
		} catch {
			return false;
		}
	}

	function intersectingLines(selection: Selection, startLine: number, endLine: number): number[] {
		if (!container || selection.rangeCount === 0) return [];
		const nativeRange = selection.getRangeAt(0);
		const indices: number[] = [];
		const min = Math.max(0, Math.min(startLine, endLine));
		const max = Math.min(lines.length - 1, Math.max(startLine, endLine));
		for (let index = min; index <= max; index++) {
			const row = lineElement(index);
			if (!row || !rangeOverlapsLine(nativeRange, row)) continue;
			if (lines[index]) indices.push(index);
		}
		return indices;
	}

	/**
	 * Whether a selection means just what it spans, a line break at either end included. A fence
	 * or a table row moves the ends to drawn text. So does a selection from the start of a row
	 * to the start of a later one: that is how a triple click takes a row, and the break after
	 * it is not part of it. On an empty row there is nothing but the break to select.
	 */
	function spansBreaks(start: EditorPoint, end: EditorPoint): boolean {
		for (let index = start.line; index <= end.line; index++) {
			if (markdownBlockAt(index)) return false;
		}
		return start.offset > 0 || end.offset > 0 || blankRow(lines[start.line]);
	}

	/** `wholeRows` leaves out a row the selection only touches at a line break, as Tab does. */
	function editorRange(wholeRows = false): EditorRange | null {
		const selection = window.getSelection();
		if (!selection || selection.rangeCount === 0) return null;
		if (selection.isCollapsed) {
			const point = pointFromDom(selection.focusNode, selection.focusOffset);
			if (!point) return null;
			// A caret is read where it stands, also on a row its own typing has just hidden:
			// the rest of that row is still to be typed there. Only an escaped pipe has no inside.
			const inEscape =
				markdownBlockAt(point.line)?.type === 'table' &&
				splitsEscapedPipe(lines[point.line].text, point.offset);
			const caret = inEscape ? { line: point.line, offset: point.offset - 1 } : point;
			return { start: caret, end: caret, collapsed: true };
		}
		const anchor = pointFromDom(selection.anchorNode, selection.anchorOffset);
		const focus = pointFromDom(selection.focusNode, selection.focusOffset);
		if (!anchor || !focus) return null;
		let [start, end] = comparePoints(anchor, focus) <= 0 ? [anchor, focus] : [focus, anchor];
		let collapsed = start.line === end.line && start.offset === end.offset;
		if (!collapsed) {
			start = photoEdge(start, 'start');
			end = photoEdge(end, 'end');
			if (!wholeRows && spansBreaks(start, end)) return { start, end, collapsed };
			// A line break alone has no intersecting text node, but is still editable.
			if (
				end.line === start.line + 1 &&
				end.offset === 0 &&
				start.offset === lines[start.line].text.length &&
				!markdownBlockAt(start.line) &&
				!markdownBlockAt(end.line)
			) {
				return { start, end, collapsed };
			}
			const indices = intersectingLines(selection, start.line, end.line);
			if (indices.length > 0) {
				const first = indices[0];
				const last = indices[indices.length - 1];
				if (start.line !== first) start = { line: first, offset: 0 };
				if (end.line !== last) {
					const offset = lines[last]?.text.length ?? 0;
					end = { line: last, offset };
				}
			} else if (start.line < end.line) {
				if (start.offset >= (lines[start.line]?.text.length ?? 0)) {
					start = { line: start.line + 1, offset: 0 };
				}
				if (end.offset === 0 && end.line > start.line) {
					const line = end.line - 1;
					const offset = lines[line]?.text.length ?? 0;
					end = { line, offset };
				}
			}
			// The ends step off hidden rows toward each other. A selection that held only
			// such rows or a bare line break is a caret at the next drawn position.
			start = drawnPoint(start, 1);
			end = drawnPoint(end, -1);
			if (comparePoints(start, end) >= 0) {
				end = start;
				collapsed = true;
			}
		}
		return { start, end, collapsed };
	}

	/**
	 * A photo's chip is one thing, though its name is text a caret can stand in. A point in its
	 * row counts as before or after it; an end of a selection that covers part of it takes it all.
	 */
	function photoEdge(point: EditorPoint, end?: 'start' | 'end'): EditorPoint {
		const text = lines[point.line]?.text ?? '';
		if (!isPhotoMarkerLine(text)) return point;
		const before = end === 'start' ? point.offset < text.lastIndexOf('](') : point.offset <= 2;
		return { line: point.line, offset: before ? 0 : text.length };
	}

	/**
	 * Text written into a photo's row, or joined to it, goes to a row of its own, and a marker
	 * written into a task or a bullet is neither, so the marker stays a chip. `caret` is in that
	 * row; it comes back where it stood in the text.
	 */
	function separatePhotos(caret: EditorPoint): EditorPoint {
		const line = lines[caret.line];
		const parts = markdownBlockAt(caret.line) ? [] : splitPhotoMarkers(line?.text ?? '');
		const leavesList = isPhotoMarkerLine(parts[0] ?? '') && (line.isCheck || line.isBullet);
		if (leavesList) {
			lines[caret.line] = newLine(parts[0]);
			syncBody();
		}
		if (parts.length < 2) return caret;
		if (!leavesList) line.text = parts[0];
		// A photo put before a task's text leaves the checkmark with the text.
		const rows = parts
			.slice(1)
			.map((part, index) =>
				isPhotoMarkerLine(part)
					? newLine(part)
					: newLine(
							part,
							line.isCheck,
							leavesList && index === 0 && line.checked,
							line.indent,
							line.isBullet
						)
			);
		lines.splice(caret.line + 1, 0, ...rows);
		let row = 0;
		let { offset } = caret;
		while (offset > parts[row].length && row < parts.length - 1) offset -= parts[row++].length;
		// A list pasted behind a chip starts on a row of its own, so that row is one of the list.
		rows.forEach((_, index) => {
			const consumed = applyLinePrefix(caret.line + 1 + index);
			if (row === index + 1) offset = Math.max(0, offset - consumed);
		});
		syncBody();
		return { line: caret.line + row, offset };
	}

	/**
	 * A selection of hidden rows only reads as a caret, yet the browser still holds a range.
	 * None of it is drawn, so a delete or a copy has nothing to take from it.
	 */
	function holdsNothingDrawn(range: EditorRange): boolean {
		if (!range.collapsed) return false;
		const ends = selectionEnds();
		return !!ends && comparePoints(ends.anchor, ends.focus) !== 0;
	}

	function historyEntry(range = editorRange()): HistoryEntry {
		const snapshotBody = syncBodyTimer ? serializedBody() : lastSerializedBody;
		// An empty draft is not in the body, so its caret is kept as the end of the row above.
		const draft = range?.collapsed ? lines[range.start.line] : undefined;
		if (range && range.start.line > 0 && draft?.id === draftTaskId && !draft?.text.trim()) {
			const line = range.start.line - 1;
			const above = { line, offset: lines[line].text.length };
			range = { start: above, end: above, collapsed: true };
		}
		const fallbackLine = Math.max(0, lines.length - 1);
		const fallbackOffset = lines[fallbackLine]?.text.length ?? 0;
		const startRow = lines[range?.start.line ?? fallbackLine];
		return {
			body: snapshotBody,
			title,
			editsTitle: false,
			origin: 'body',
			titleStart: 0,
			titleEnd: 0,
			startLine: range?.start.line ?? fallbackLine,
			startOffset: range?.start.offset ?? fallbackOffset,
			endLine: range?.end.line ?? fallbackLine,
			endOffset: range?.end.offset ?? fallbackOffset,
			startIsText: !startRow?.isCheck && !startRow?.isBullet,
			at: undoStamp()
		};
	}

	function sameSnapshot(entry: HistoryEntry, current: HistoryEntry): boolean {
		return entry.body === current.body && (!entry.editsTitle || entry.title === current.title);
	}

	function rememberEdit(range = editorRange()) {
		pushEdit(historyEntry(range));
	}

	function pushEdit(entry: HistoryEntry) {
		lastTyping = null;
		if (entry.origin === 'body') lastTitleTyping = null;
		const previous = undoStack.at(-1);
		// A draft task shares the pre-Enter text. Keep that earlier caret, unless
		// the new step also owns a title change that the previous step would lose.
		if (!previous || !sameSnapshot(previous, entry)) undoStack.push(entry);
		else if (entry.editsTitle) undoStack[undoStack.length - 1] = entry;
		if (undoStack.length > 100) undoStack.shift();
		redoStack.length = 0;
		actionUndo.recordEdit();
	}

	/** Navigation and blocked edits must leave both text and action redo intact. */
	function editAt(range: EditorRange, apply: () => void, continues = false): boolean {
		const revision = bodyRevision;
		const entry = continues ? null : historyEntry(range);
		apply();
		if (bodyRevision === revision) return false;
		if (entry) pushEdit(entry);
		return true;
	}

	/** Title text before the browser applies this input. Consecutive typing is one step. */
	export function noteTitleEdit(
		before: string,
		selection: { start: number; end: number },
		inputType: string
	) {
		if (readOnly) return;
		const kind =
			inputType === 'insertText' ||
			inputType === 'insertCompositionText' ||
			inputType === 'insertReplacementText'
				? 'insert'
				: inputType.startsWith('delete')
					? 'delete'
					: null;
		const now = Date.now();
		const continues =
			kind !== null && lastTitleTyping?.kind === kind && now - lastTitleTyping.at < 1000;
		lastTitleTyping = kind ? { kind, at: now } : null;
		if (continues) return;
		const entry = historyEntry();
		entry.title = before;
		entry.editsTitle = true;
		entry.origin = 'title';
		entry.titleStart = selection.start;
		entry.titleEnd = selection.end;
		pushEdit(entry);
	}

	async function restoreHistory(entry: HistoryEntry) {
		applyingEdit = true;
		try {
			if (entry.editsTitle) {
				onRestoreTitle?.(
					entry.title,
					entry.origin === 'title' ? { start: entry.titleStart, end: entry.titleEnd } : null
				);
			}
			const bodyNow = historyEntry().body;
			if (entry.body !== bodyNow) {
				lines = parseBodyToLines(entry.body);
				const row = lines[entry.startLine];
				if (entry.startIsText && (row?.isCheck || row?.isBullet)) {
					lines[entry.startLine] = newLine(rowText(row));
				}
				draftTaskId = null;
				syncBody();
			}
			if (entry.origin === 'title') return;
			await tick();
			const startLine = Math.min(entry.startLine, lines.length - 1);
			const endLine = Math.min(entry.endLine, lines.length - 1);
			selectAt(startLine, entry.startOffset, endLine, entry.endOffset);
		} finally {
			applyingEdit = false;
		}
	}

	/** Pop the newest entry that differs from the current text; no-op edits leave duplicates. */
	function popChanged(stack: HistoryEntry[], current: HistoryEntry): HistoryEntry | undefined {
		let entry = stack.pop();
		while (entry && sameSnapshot(entry, current)) entry = stack.pop();
		// Inverting a step touches the same fields. A body-only edit never owns a synced title.
		if (entry?.editsTitle) {
			current.editsTitle = true;
			const field = document.activeElement;
			if (field instanceof HTMLTextAreaElement && field.hasAttribute('data-note-title')) {
				current.origin = 'title';
				current.titleStart = field.selectionStart;
				current.titleEnd = field.selectionEnd;
			} else if (entry.origin === 'title' && entry.body === current.body) {
				current.origin = 'title';
				current.titleStart = current.title.length;
				current.titleEnd = current.title.length;
			}
		}
		return entry;
	}

	export function undo(): boolean {
		clearExtraCursors();
		lastTyping = null;
		lastTitleTyping = null;
		const current = historyEntry();
		// The step that opened an empty task left the body as it was. It is a step all the same:
		// going back to its caret takes the task away.
		const last = undoStack.at(-1);
		const closesDraft =
			!!last &&
			sameSnapshot(last, current) &&
			lines.some((line) => line.id === draftTaskId && !line.text.trim());
		const entry = closesDraft ? undoStack.pop() : popChanged(undoStack, current);
		// Text steps dropped by a change from elsewhere were newer than this action: taking
		// it back would undo something the person did before the text they just wrote.
		if (!entry && actionUndo.newestUndo() < droppedUndoAt) return false;
		if (!entry || actionUndo.newestUndo() > entry.at) {
			if (entry) undoStack.push(entry);
			return actionUndo.undo();
		}
		if (closesDraft) discardEmptyDraft();
		else redoStack.push(current);
		void restoreHistory(entry);
		const row = lines[entry.startLine];
		const before = row?.text.slice(0, entry.startOffset);
		keptEmoticon =
			convertedEmoticon?.line === entry.startLine && convertedEmoticon.before === before
				? { lineId: row.id, before }
				: null;
		return true;
	}

	export function redo(): boolean {
		clearExtraCursors();
		lastTyping = null;
		lastTitleTyping = null;
		const current = historyEntry();
		let entry = popChanged(redoStack, current);
		// A step made since this was undone ends its redo.
		if (entry && entry.at < actionUndo.editedAt) {
			redoStack.length = 0;
			entry = undefined;
		}
		if (!entry || actionUndo.newestRedo() > entry.at) {
			if (entry) redoStack.push(entry);
			return actionUndo.redo();
		}
		undoStack.push(current);
		void restoreHistory(entry);
		return true;
	}

	type DomPoint = { node: Node; offset: number };

	/**
	 * Resolve a source offset to a DOM position inside `root`. Hidden Markdown
	 * markers cannot hold a caret, so offsets touching them land on the nearest
	 * visible text instead.
	 */
	function caretWithin(root: Node, caret: number): DomPoint | null {
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		let consumed = 0;
		let lastVisible: { node: Node; end: number } | null = null;
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const length = node.textContent?.length ?? 0;
			const hidden = node.parentElement?.closest('.markdown-token-marker-hidden');
			if (hidden && root.contains(hidden)) {
				if (caret < consumed + length) {
					if (lastVisible?.end === caret) {
						return { node: lastVisible.node, offset: lastVisible.node.textContent?.length ?? 0 };
					}
					const parent = hidden.parentNode;
					if (!parent) return null;
					const index = Array.prototype.indexOf.call(parent.childNodes, hidden);
					return { node: parent, offset: index + (caret > consumed ? 1 : 0) };
				}
				consumed += length;
				continue;
			}
			if (length > 0 && caret <= consumed + length) return { node, offset: caret - consumed };
			consumed += length;
			if (length > 0) lastVisible = { node, end: consumed };
		}
		if (lastVisible?.end === caret) {
			return { node: lastVisible.node, offset: lastVisible.node.textContent?.length ?? 0 };
		}
		return null;
	}

	function caretNode(index: number, offset: number): DomPoint | null {
		const resolved = Math.max(0, Math.min(index, lines.length - 1));
		const text = textElement(resolved);
		if (!text) return null;
		const source = lines[resolved].text;
		if (source.length === 0) {
			const holder = text.firstChild;
			if (holder?.nodeType === Node.TEXT_NODE) return { node: holder, offset: 0 };
			return { node: text, offset: 0 };
		}
		const caret = Math.max(0, Math.min(offset, source.length));
		if (text.querySelector('[data-markdown-table-cell]')) {
			// Keep the caret inside a cell, even an empty one, rather than beside its pipes.
			const cells = markdownTableCellRanges(source);
			const cellIndex = cells.findIndex((cell) => caret >= cell.start && caret <= cell.end);
			const cell = text.querySelector(`[data-markdown-table-cell="${cellIndex}"]`);
			if (cell) {
				return caretWithin(cell, caret - cells[cellIndex].start) ?? { node: cell, offset: 0 };
			}
		}
		return caretWithin(text, caret) ?? { node: text, offset: text.childNodes.length };
	}

	function selectAt(
		startLine: number,
		startOffset: number,
		endLine = startLine,
		endOffset = startOffset,
		reversed = false
	) {
		flushSync();
		wrapEnd = null;
		const start = caretNode(startLine, startOffset);
		const end = caretNode(endLine, endOffset);
		if (!container || !start || !end) return;
		container.focus({ preventScroll: true });
		const selection = window.getSelection();
		if (reversed) selection?.setBaseAndExtent(end.node, end.offset, start.node, start.offset);
		else selection?.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
		// WebKit on iOS: placing the caret focuses the body again without the options
		// above, and its keyboard then pans the page to "reveal" the field. Focusing
		// once more keeps preventScroll on what the keyboard reads; elsewhere it is a no-op.
		container.focus({ preventScroll: true });
		const caretLine = Math.max(0, Math.min(reversed ? startLine : endLine, lines.length - 1));
		const row = lineElement(caretLine);
		followLine(caretLine);
		const scroller = container.closest('.scrollable') as HTMLElement | null;
		if (scroller && row?.isConnected) revealEditorField(scroller, row);
	}

	/**
	 * A horizontal arrow has moved the caret. The stops on either side of a checkbox are not
	 * places to rest. An arrow that only `dropped` a selection has moved past nothing, so a
	 * caret it left beside a box belongs to that row.
	 */
	function passCheckboxStops(
		alter: 'move' | 'extend',
		direction: 'left' | 'right',
		dropped: boolean
	) {
		const selection = window.getSelection();
		if (!selection || !container) return;
		const besideCheckbox = () => {
			const node = selection.focusNode;
			return node instanceof HTMLElement &&
				node.dataset.taskRow !== undefined &&
				container?.contains(node)
				? node
				: null;
		};
		// One stop before the box and one after it.
		for (let stop = 0; stop < 2 && !dropped && besideCheckbox(); stop++) {
			selection.modify(alter, direction, 'character');
		}
		const row = besideCheckbox();
		if (!row) return;
		// No move was left to make (the note starts with this task): the caret belongs at the row's text start.
		const line = lineIndexOfElement(row);
		const at = line === null ? null : caretNode(line, 0);
		if (!at) return;
		if (alter === 'move') selection.collapse(at.node, at.offset);
		else selection.extend(at.node, at.offset);
	}

	/**
	 * An empty row holds one zero-width character, and the browser stops on both sides of it.
	 * An arrow that only crossed that character, from `before`, has not moved yet.
	 */
	function passEmptyRow(
		alter: 'move' | 'extend',
		direction: 'left' | 'right',
		before: EditorPoint
	) {
		const now = selectionEnds()?.focus;
		if (!now || comparePoints(now, before) !== 0 || lines[now.line].text) return;
		window.getSelection()?.modify(alter, direction, 'character');
	}

	/**
	 * Chromium makes no move for a Shift+ArrowLeft that would take the end of a selection from
	 * a task's text start back over its checkbox: the focus is still where the key found it,
	 * at `from`. The step to the row above is made here. Rows are left-to-right blocks, where
	 * this key extends backward whatever direction the text itself runs in.
	 */
	function extendOverCheckbox(from: DomPoint): boolean {
		const selection = window.getSelection();
		if (selection?.focusNode !== from.node || selection.focusOffset !== from.offset) return false;
		const focus = selectionEnds()?.focus;
		if (!focus || focus.offset > 0 || focus.line === 0 || !lines[focus.line].isCheck) return false;
		const above = drawnPoint(
			{ line: focus.line - 1, offset: lines[focus.line - 1].text.length },
			-1
		);
		const at = caretNode(above.line, above.offset);
		if (!at) return false;
		selection.extend(at.node, at.offset);
		return true;
	}

	const words = new Intl.Segmenter(undefined, { granularity: 'word' });

	/**
	 * Option+Arrow moves by word. WebKit walks there visually, cannot pass a checkbox, and gives
	 * up at the note's start or end; its logical move, the one Shift extends with, passes one.
	 * A word left in the caret's row is where the browser stops, so that move stays its own.
	 */
	function moveWordOutOfRow(direction: 'left' | 'right'): boolean {
		const selection = window.getSelection();
		const focus = selectionEnds()?.focus;
		if (!selection || !focus) return false;
		const text = lines[focus.line].text;
		const ahead = direction === 'left' ? text.slice(0, focus.offset) : text.slice(focus.offset);
		for (const segment of words.segment(ahead)) if (segment.isWordLike) return false;
		selection.modify('move', direction === 'left' ? 'backward' : 'forward', 'word');
		const placed = selectionEnds()?.focus;
		// Placed through the editor, the caret is revealed and never rests beside a checkbox.
		if (placed) selectAt(placed.line, placed.offset);
		return true;
	}

	function focusAt(index: number, offset: number | null = 0, lineId: number | null = null) {
		let resolved = index;
		if (lineId !== null && lines[index]?.id !== lineId) {
			const byId = lines.findIndex((line) => line.id === lineId);
			if (byId >= 0) resolved = byId;
		}
		const caret = offset ?? lines[resolved]?.text.length ?? 0;
		selectAt(resolved, caret);
	}

	function selectionEnds(): { anchor: EditorPoint; focus: EditorPoint } | null {
		const selection = window.getSelection();
		if (!selection || selection.rangeCount === 0) return null;
		const anchor = pointFromDom(selection.anchorNode, selection.anchorOffset);
		const focus = pointFromDom(selection.focusNode, selection.focusOffset);
		return anchor && focus ? { anchor, focus } : null;
	}

	function selectionIsReversed(): boolean {
		const selection = window.getSelection();
		if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
		const anchor = pointFromDom(selection.anchorNode, selection.anchorOffset);
		const focus = pointFromDom(selection.focusNode, selection.focusOffset);
		return !!anchor && !!focus && comparePoints(anchor, focus) > 0;
	}

	async function focusAfterRender(index: number, offset: number, lineId: number | null = null) {
		await tick();
		focusAt(index, offset, lineId);
	}

	function parentTaskIndex(index: number): number {
		const line = lines[index];
		if (!line?.isCheck || line.indent === 0) return index;
		for (let cursor = index - 1; lines[cursor]?.isCheck; cursor--) {
			if (lines[cursor].indent === 0) return cursor;
		}
		return index;
	}

	/**
	 * The caret is on `index`. The task commands follow it, and an empty
	 * draft it left behind goes away. Every caret placement ends here: the editor's
	 * own through selectAt, the browser's through followCaret.
	 */
	function followLine(index: number) {
		const line = lines[index];
		// A read-only preview is never edited, so it never offers task commands.
		if (!line || !container || readOnly) return;
		const leavesDraft = draftTaskId !== null && line.id !== draftTaskId;
		const taskId = line.isCheck ? line.id : null;
		if (!leavesDraft && taskId === focusedTaskId) return;
		// Keep the caret still when a draft above it disappears.
		const row = lineElement(index);
		const anchorTop = row?.getBoundingClientRect().top;
		if (leavesDraft) discardEmptyDraft();
		focusedTaskId = taskId;
		flushSync();
		const scroller = container.closest('.scrollable') as HTMLElement | null;
		if (scroller && row?.isConnected && anchorTop !== undefined)
			scroller.scrollTop += row.getBoundingClientRect().top - anchorTop;
	}

	// WebKit settles whether a content-visibility chunk is on screen in the first
	// frame that paints it. A chunk focused before then is recorded as offscreen
	// and stops painting when focus leaves, though it is still in view. Opening a
	// new note focuses the body on mount, so that focus waits for the first paint.
	let painted = false;
	let resolvePainted = () => {};
	const firstPaint = new Promise<void>((resolve) => (resolvePainted = resolve));
	onMount(() => {
		let frame = requestAnimationFrame(() => {
			frame = requestAnimationFrame(() => {
				painted = true;
				resolvePainted();
			});
		});
		// The sheet's padding sits outside the editor. A tap there is still "under the note".
		const onScrollerClick = (event: MouseEvent) => {
			if (readOnly || event.button !== 0 || !container) return;
			const scroller = container.closest('.scrollable');
			if (!scroller || event.target !== scroller) return;
			if (event.clientY <= container.getBoundingClientRect().bottom) return;
			placeCaretPastEnd();
		};
		document.addEventListener('click', onScrollerClick);
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener('click', onScrollerClick);
		};
	});

	export function focusDefault() {
		if (!painted) {
			void firstPaint.then(focusDefault);
			return;
		}
		void tick().then(() => {
			// A note opening asks twice. Once the body has focus the writer may already be
			// typing, and moving the caret then would put their next keys mid-word.
			if (container?.contains(document.activeElement)) return;
			focusAt(0, lines[0]?.text.length ?? 0, lines[0]?.id ?? null);
		});
	}

	/** Where the caret is, while the body has it. */
	export function caretPoint(): EditorPoint | null {
		if (!container || document.activeElement !== container) return null;
		return editorRange()?.start ?? null;
	}

	/** An empty row that is nothing but text, so a marker can take its place. */
	function blankRow(line: Line | undefined): boolean {
		return !!line && line.text === '' && !line.isCheck && !line.isBullet;
	}

	/** Where whole rows go for a point, or without one, and whether a blank row there gives way. */
	function rowPlace(at: EditorPoint | null): { index: number; replace: 0 | 1 } {
		if (at && lines[at.line]) {
			const block = markdownBlockAt(at.line);
			if (block) return { index: block.end, replace: 0 };
			if (blankRow(lines[at.line])) return { index: at.line, replace: 1 };
			return { index: at.offset === 0 ? at.line : at.line + 1, replace: 0 };
		}
		if (blankRow(lines.at(-1))) return { index: lines.length - 1, replace: 1 };
		return { index: lines.length, replace: 0 };
	}

	/**
	 * Add whole rows (photo markers) at a point, or after the last row without one.
	 * The caret lands on a blank row below them, so typing never runs into a marker.
	 */
	export async function insertLines(
		texts: string[],
		at: EditorPoint | null,
		options: { focus?: boolean } = {}
	) {
		if (readOnly || texts.length === 0) return;
		rememberEdit(at ? { start: at, end: at, collapsed: true } : null);
		applyingEdit = true;
		try {
			const { index, replace } = rowPlace(at);
			const rows = texts.map((text) => newLine(text));
			const after = lines[index + replace];
			if (!blankRow(after)) rows.push(newLine());
			lines.splice(index, replace, ...rows);
			const caretIndex = index + texts.length;
			syncBody(true);
			// The composer adds a photo without taking the writer to the keyboard: a
			// focus here would raise the keyboard while the writer is still picking photos.
			if (options.focus !== false) {
				await focusAfterRender(caretIndex, 0, lines[caretIndex]?.id ?? null);
			} else {
				moveLastSelection(() => ({ line: caretIndex, offset: 0 }));
			}
		} finally {
			applyingEdit = false;
		}
	}

	/** Replace the whole body from outside (e.g. a title paste seeding the body). */
	export async function replaceBodyWithText(text: string) {
		applyingEdit = true;
		try {
			lines = parseBodyToLines(joinWrappedHttpUrls(text));
			draftTaskId = null;
			syncBody();
			await tick();
			const last = lines.length - 1;
			await focusAfterRender(last, lines[last]?.text.length ?? 0, lines[last]?.id ?? null);
		} finally {
			applyingEdit = false;
		}
	}

	// Resolved from the id on every edit, so an indent or outdent regroups it.
	const activeTaskIndex = $derived(
		focusedTaskId === null ? -1 : lines.findIndex((line) => line.id === focusedTaskId)
	);
	// Only the empty row with the caret can offer a level change. Keep the
	// checkbox on the very first task, which has no parent to indent under.
	const levelArrowId = $derived.by(() => {
		const line = lines[activeTaskIndex];
		if (!line?.isCheck || line.text || composing || readOnly) return null;
		return line.indent || canIndentTask(activeTaskIndex) ? line.id : null;
	});

	const focusedRootId = $derived.by(() => {
		if (activeTaskIndex < 0) return null;
		const root = parentTaskIndex(activeTaskIndex);
		return lines[root]?.isCheck ? lines[root].id : null;
	});

	// Wait for the browser to place the caret before removing an abandoned draft.
	let pointerGesture: number | null = null;
	let gestureSettleTimer: ReturnType<typeof setTimeout> | null = null;
	/** A press that started in the empty area under the last row, so the release can place the caret. */
	let belowPress: { x: number; y: number; id: number } | null = null;
	/** Set once that release has placed the caret, so the click that follows does not place it again. */
	let belowPressHandled = false;
	/** Click usually ends a tap. A tap in an already-focused editing host may never send one. */
	const GESTURE_SETTLE_MS = 250;
	/** A finger can drift this far and still be a tap, not a scroll. */
	const TAP_MOVE_PX = 8;

	// Track only quick horizontal strokes on task text. Leave checkbox presses,
	// long-press selection, scrolling and multi-touch to their normal handlers.
	let swipe: { id: number; x: number; y: number; time: number } | null = null;
	function beginTaskSwipe(event: TouchEvent) {
		swipe = null;
		if (readOnly || composing || event.touches.length !== 1) return;
		const target = eventTargetElement(event);
		if (!target || target.closest('button, input, [data-markdown-block-line]')) return;
		const index = lineIndexOfElement(target);
		if (index === null || !lines[index].isCheck || !lines[index].text) return;
		if (document.activeElement === container && !window.getSelection()?.isCollapsed) return;
		const touch = event.touches[0];
		swipe = { id: lines[index].id, x: touch.clientX, y: touch.clientY, time: event.timeStamp };
	}

	function trackTaskSwipe(event: TouchEvent) {
		if (!swipe) return;
		const touch = event.touches[0];
		if (event.touches.length !== 1 || Math.abs(touch.clientY - swipe.y) > 24) swipe = null;
	}

	function finishTaskSwipe(event: TouchEvent) {
		const start = swipe;
		swipe = null;
		if (
			!start ||
			composing ||
			readOnly ||
			event.changedTouches.length !== 1 ||
			event.touches.length
		)
			return;
		const touch = event.changedTouches[0];
		const dx = touch.clientX - start.x;
		const dy = touch.clientY - start.y;
		if (event.timeStamp - start.time > 500 || Math.abs(dx) < 40 || Math.abs(dx) < 2 * Math.abs(dy))
			return;
		const index = lines.findIndex((line) => line.id === start.id);
		const line = lines[index];
		if (!line?.isCheck || !line.text || markdownBlockAt(index)) return;
		if (event.cancelable) event.preventDefault();
		if (dx > 0 ? line.indent > 0 || !canIndentTask(index) : !line.indent) return;
		// No selectAt here: a swipe with the keyboard closed must not raise it.
		rememberEdit();
		lastTyping = null;
		indentLine(index, dx > 0 ? 1 : -1);
		syncBody();
	}

	function beginPointerGesture(event: PointerEvent) {
		cancelCaretLock();
		lastTyping = null;
		clearExtraCursors();
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		if (gestureSettleTimer) clearTimeout(gestureSettleTimer);
		gestureSettleTimer = null;
		pointerGesture = event.pointerId;
		belowPressHandled = false;
		belowPress =
			!readOnly && eventBelowLastRow(event)
				? { x: event.clientX, y: event.clientY, id: event.pointerId }
				: null;
	}

	/** Watched on the window: a press can end outside the editor it started in. */
	function releasePointerGesture(event: PointerEvent) {
		if (event.pointerId !== pointerGesture) return;
		if (belowPress && event.pointerId === belowPress.id) {
			const moved =
				Math.hypot(event.clientX - belowPress.x, event.clientY - belowPress.y) > TAP_MOVE_PX;
			belowPress = null;
			// A focused contenteditable often never sends the click, so the caret has to land here.
			if (event.type !== 'pointercancel' && !moved) {
				placeCaretPastEnd();
				belowPressHandled = true;
			}
		}
		if (event.type === 'pointercancel') {
			settlePointerGesture();
			return;
		}
		// A touch places its caret after release, so wait for the click.
		if (gestureSettleTimer) clearTimeout(gestureSettleTimer);
		gestureSettleTimer = setTimeout(settlePointerGesture, GESTURE_SETTLE_MS);
	}

	function settlePointerGesture() {
		if (gestureSettleTimer) clearTimeout(gestureSettleTimer);
		gestureSettleTimer = null;
		pointerGesture = null;
		// A tap that never sent a click still has to leave the next tap free to place the caret.
		belowPressHandled = false;
		caretBeforeHolder();
		followCaret();
	}

	/**
	 * iOS puts a tapped caret behind the character that holds an empty row open. Its
	 * keyboard then sees text in front of the caret, and offers no capital for the first
	 * letter of the line. The caret belongs before it, where every other way in puts it.
	 */
	function caretBeforeHolder() {
		const selection = window.getSelection();
		const node = selection?.anchorNode;
		if (!selection?.isCollapsed || !selection.anchorOffset || composing) return;
		if (node?.nodeType !== Node.TEXT_NODE || node.textContent !== CARET_HOLDER) return;
		if (!container?.contains(node) || document.activeElement !== container) return;
		selection.collapse(node, 0);
		// As in selectAt: WebKit answers a moved caret with a focus of its own, which pans.
		container.focus({ preventScroll: true });
	}

	onMount(() => () => {
		cancelCaretLock();
		clearTimeout(blurTimer);
		if (gestureSettleTimer) clearTimeout(gestureSettleTimer);
	});

	function followCaret() {
		if (!container || document.activeElement !== container) return;
		if (composing || applyingEdit || pointerGesture !== null) return;
		if (checklistPointerId !== null) return;
		const range = editorRange();
		if (range?.collapsed) followLine(range.start.line);
	}

	function lineIndexFromEvent(event: MouseEvent): number | null {
		const direct = lineIndexOfElement(event.target instanceof Node ? event.target : null);
		if (direct !== null) return direct;
		// The hit can land on a chunk wrapper. Resolve the line from the tap point,
		// then from the caret click has already placed.
		const fromPoint = document.caretRangeFromPoint?.(event.clientX, event.clientY);
		if (fromPoint) {
			const index = lineIndexOfElement(fromPoint.startContainer);
			if (index !== null) return index;
		}
		return lineIndexOfElement(window.getSelection()?.focusNode ?? null);
	}

	function eventTargetElement(event: Event): Element | null {
		const target = event.target;
		if (target instanceof Element) return target;
		return target instanceof Node ? target.parentElement : null;
	}

	/** Bottom of the last rendered row. Hidden separators contribute no box. */
	function contentBottom(): number {
		if (!container) return 0;
		let bottom = container.getBoundingClientRect().top;
		for (const child of container.children) {
			const rect = child.getBoundingClientRect();
			if (rect.height === 0) continue;
			if (rect.bottom > bottom) bottom = rect.bottom;
		}
		return bottom;
	}

	/**
	 * True when the event is in the editor's empty area under the last row, not on a
	 * row, button, or field. The note sheet is taller than a short note, and that
	 * gap is the only place a phone can put the caret once a block fills the line.
	 */
	function eventBelowLastRow(event: MouseEvent): boolean {
		if (!container) return false;
		const target = eventTargetElement(event);
		if (target?.closest('button, input, textarea, [data-editor-line], [data-checklist-toggle]')) {
			return false;
		}
		return event.clientY > contentBottom();
	}

	/**
	 * A tap under the last row. The caret goes to the end of that row. A code block
	 * or table that ends the note has nothing under it — ArrowDown opens a paragraph
	 * there, and this tap does the same so a phone is not stuck inside the block.
	 */
	function placeCaretPastEnd() {
		const last = lines.length - 1;
		if (last < 0) return;
		const block = markdownBlockAt(last);
		if (block && block.end === last + 1) {
			rememberEdit();
			lockCaret(paragraphAfter(block), 0);
			return;
		}
		const offset = lines[last].text.length;
		focusAt(last, offset, lines[last].id);
		lockCaret(last, offset);
	}

	/** A click on block chrome rather than a row lands on the block's first editable row. */
	function placeCaretInBlock(event: MouseEvent) {
		// A touch can start on the checkbox and finish over the editable label. In
		// that case Safari may retarget its synthetic click to the task row. Keep
		// the whole gesture owned by the checkbox so it cannot open the keyboard.
		if (checklistPointerId !== null) return;
		if ((event.target as Element)?.closest?.('[data-checklist-toggle]')) return;
		const index = lineIndexFromEvent(event);
		if (index === null) {
			const shell = (event.target as Element | null)?.closest?.('[data-markdown-block-line]');
			if (!shell || (event.target as Element | null)?.closest?.('button, [data-editor-line]')) {
				return;
			}
			const start = Number(shell.getAttribute('data-markdown-block-line'));
			const block = markdownBlockAt(start);
			if (block?.type === 'code') focusLineAt(codeBodyIndexes(block)[0] ?? block.lineIndex, 0);
			else if (block?.type === 'table')
				focusTableEdge({ start: block.lineIndex, end: block.end }, 'start');
			return;
		}
		const code = markdownBlockAt(index);
		if (code?.type === 'code' && !isCodeFenceLine(code, index) && lines[index].text.length === 0) {
			focusLineAt(index, 0);
		}
	}

	/**
	 * A click in the thin space between two rows lands at the start or end of a line, where
	 * the browser puts any click above or below the letters. It belongs at the letter nearest
	 * the pointer, so ask again at the height of the text.
	 */
	function placeCaretInGap(event: MouseEvent) {
		if (checklistPointerId !== null || event.detail !== 1 || event.shiftKey) return;
		if (eventTargetElement(event)?.closest('button')) return;
		const caret = editorRange();
		if (!caret?.collapsed || composing) return;
		const { line, offset } = caret.start;
		if (offset > 0 && offset < lines[line].text.length) return;
		const row = lineElement(line)?.getBoundingClientRect();
		const y = event.clientY;
		// Any other row means this click has not placed the caret yet. Rows start at fractions
		// of a pixel, and a click there can count for the row on either side.
		if (!row || y < row.top - 1 || y > row.bottom + 1) return;
		const text = caretRect(line, offset);
		if (!text || (y >= text.top && y <= text.bottom)) return;
		const point = pointUnder(event.clientX, (text.top + text.bottom) / 2);
		if (point?.line === line && point.offset !== offset) selectAt(line, point.offset);
	}

	/**
	 * A third click selects that task's text. Chrome drops it to a caret at the start
	 * of the line, so the task ends up with no selection.
	 * A multi-click drag across rows also ends in this click, so its selection is kept.
	 */
	function selectWholeTask(event: MouseEvent) {
		if (event.detail < 3 || event.button !== 0 || event.shiftKey) return;
		const range = editorRange();
		if (range && range.start.line !== range.end.line) return;
		if (eventTargetElement(event)?.closest('button, input, textarea, [data-checklist-toggle]')) {
			return;
		}
		const index = lineIndexFromEvent(event);
		const line = index === null ? undefined : lines[index];
		if (index === null || !line?.isCheck) return;
		selectAt(index, 0, index, line.text.length);
	}

	function handleEditorClick(event: MouseEvent) {
		const chip = event.target instanceof Element ? event.target.closest('[data-photo]') : null;
		if (chip instanceof HTMLElement && chip.dataset.photo) {
			event.preventDefault();
			settlePointerGesture();
			if (hasPhoto?.(chip.dataset.photo) ?? true) onOpenPhoto?.(chip.dataset.photo);
			return;
		}
		// The release already placed the caret when the browser sent one. If it did not,
		// or the click's default action moved it, put it back and keep that action from winning.
		if (belowPressHandled || eventBelowLastRow(event)) {
			event.preventDefault();
			if (!belowPressHandled) placeCaretPastEnd();
			belowPressHandled = false;
		} else {
			placeCaretInBlock(event);
			placeCaretInGap(event);
			selectWholeTask(event);
		}
		settlePointerGesture();
	}

	/**
	 * Promote a row typed as `[ ] ` or `- ` into a task or bullet. Returns how many
	 * characters of prefix were consumed so the caret can follow.
	 */
	function applyLinePrefix(index: number): number {
		const line = lines[index];
		// Code and table rows keep their text verbatim.
		if (!line || line.isCheck || markdownBlockAt(index)) return 0;
		const check = CHECK_RE.test(line.text) ? parseCheckLine(line.text) : null;
		if (check) {
			const consumed = line.text.length - check.text.length;
			line.isCheck = true;
			line.isBullet = false;
			line.checked = check.checked;
			line.indent = Math.min(MAX_TASK_INDENT, check.indent);
			line.text = check.text;
			return consumed;
		}
		if (line.isBullet || !BULLET_RE.test(line.text)) return 0;
		const bullet = parseBulletLine(line.text);
		if (!bullet) return 0;
		const consumed = line.text.length - bullet.text.length;
		line.isBullet = true;
		line.indent = Math.min(MAX_LIST_INDENT, bullet.indent);
		line.text = bullet.text;
		return consumed;
	}

	/** A row as the browser left it. The non-breaking spaces it added are plain ones; the writer's stay. */
	function writtenText(before: string, after: string): string {
		if (before === after || !after.includes('\u00a0')) return after;
		let start = 0;
		while (start < before.length && before[start] === after[start]) start++;
		let tail = 0;
		while (
			tail < Math.min(before.length, after.length) - start &&
			before.at(-1 - tail) === after.at(-1 - tail)
		)
			tail++;
		const end = after.length - tail;
		return (
			after.slice(0, start) + after.slice(start, end).replaceAll('\u00a0', ' ') + after.slice(end)
		);
	}

	/**
	 * A composition after a cell's text and a typed space. That space is not drawn, so the
	 * browser wrote right behind the text or anywhere in the padding; one space goes
	 * between, as in `insertText`.
	 */
	function afterCellSpace(before: string, after: string, cellEnd: number): string {
		const written = after.length - before.length;
		if (written <= 0) return after;
		for (let at = cellEnd; at === cellEnd || before[at - 1] === ' '; at++) {
			if (after.slice(0, at) + after.slice(at + written) !== before) continue;
			const text = after.slice(at, at + written);
			return before.slice(0, cellEnd + 1) + text + before.slice(cellEnd + 1);
		}
		return after;
	}

	/**
	 * Text the browser wrote at the caret in a photo's row, by the chip instead of in its name
	 * or its hidden syntax. `caret` is behind that text; `separatePhotos` gives it its own row.
	 */
	function besidePhoto(
		line: number,
		after: string,
		caret: number
	): { text: string; caret: number } {
		const before = lines[line].text;
		const start = caret - (after.length - before.length);
		if (
			start >= caret ||
			!isPhotoMarkerLine(before) ||
			markdownBlockAt(line) ||
			after.slice(0, start) + after.slice(caret) !== before
		)
			return { text: after, caret };
		const written = after.slice(start, caret);
		const { offset } = photoEdge({ line, offset: start });
		return {
			text: before.slice(0, offset) + written + before.slice(offset),
			caret: offset + written.length
		};
	}

	/**
	 * Adopt text the browser wrote into the DOM itself (IME composition, or an
	 * input we could not intercept). Changed rows are rebuilt from the model so
	 * browser-made nodes never linger next to Svelte-owned ones.
	 */
	function reconcileDom(
		caretLine: number | null,
		caretOffset: number,
		caretIsPostMutation = false
	) {
		if (!container) return;
		const entry = nativeHistory;
		nativeHistory = null;
		const cell = composedCell;
		composedCell = null;
		const fencesBefore = snapshotFenceBlocks();
		let changedCount = 0;
		let changedIndex = -1;
		let caret = caretOffset;
		for (const element of container.querySelectorAll<HTMLElement>('[data-line-text]')) {
			const index = lineIndexOfElement(element);
			if (index === null) continue;
			const line = lines[index];
			let text = writtenText(line.text, domText(element));
			if (cell?.line === index) text = afterCellSpace(line.text, text, cell.offset);
			if (text === line.text) continue;
			if (index === caretLine && caretIsPostMutation)
				({ text, caret } = besidePhoto(index, text, caret));
			changedCount++;
			changedIndex = index;
			// The input path reads the caret after the browser already wrote the
			// text, so only the composition path may add the length delta itself.
			if (index === caretLine && !caretIsPostMutation) caret += text.length - line.text.length;
			// As in `finishRowEdit`: a word the keyboard took out is no reason to make a bullet.
			const shortened = text.length < line.text.length;
			line.text = text;
			line.rev++;
			const consumed = shortened ? 0 : applyLinePrefix(index);
			if (index === caretLine) caret -= consumed;
			if (line.id === draftTaskId && line.text.trim()) draftTaskId = null;
		}
		if (changedCount === 0) return;
		let targetLine = caretLine;
		if (changedCount === 1) {
			const repaired = repairCodeFences(changedIndex, fencesBefore);
			if (targetLine === changedIndex) targetLine = repaired;
		}
		if (targetLine !== null)
			({ line: targetLine, offset: caret } = separatePhotos({ line: targetLine, offset: caret }));
		if (entry) pushEdit(entry);
		syncBody();
		if (targetLine === null) return;
		const line = Math.min(targetLine, lines.length - 1);
		focusAt(line, Math.max(0, Math.min(caret, lines[line]?.text.length ?? 0)), lines[line]?.id);
	}

	/** An insert the browser is about to write over rows; see `watchNativeReplace`. */
	let nativeReplace: {
		range: EditorRange;
		/** Take back what the browser did, and tell the text it wrote. */
		finish: () => string;
		drop: () => void;
	} | null = null;

	/**
	 * Replacing a selection, the browser takes out rows and hidden syntax behind the model. It
	 * has to write all the same, as only that tells what the text is: what it did is then
	 * taken back, and the edit made here instead. Setting a caret first is no way around it,
	 * since WebKit writes over the selection it had before the event.
	 */
	function watchNativeReplace(range: EditorRange) {
		const selection = window.getSelection();
		if (!container || !selection?.rangeCount) return;
		const root = container;
		const drawn = selection.getRangeAt(0);
		const plain = (text: string | null) =>
			(text ?? '').replaceAll(CARET_HOLDER, '').replaceAll('\u00a0', ' ');
		/** The text with hidden syntax, and the drawn text alone. */
		const readings = (copy: DocumentFragment | HTMLElement) => {
			const whole = plain(copy.textContent);
			for (const hidden of copy.querySelectorAll('.markdown-token-marker-hidden')) hidden.remove();
			return [whole, plain(copy.textContent)];
		};
		const outside = document.createRange();
		outside.selectNodeContents(root);
		outside.setEnd(drawn.startContainer, drawn.startOffset);
		const before = readings(outside.cloneContents());
		outside.selectNodeContents(root);
		outside.setStart(drawn.endContainer, drawn.endOffset);
		const after = readings(outside.cloneContents());
		/** What stands between the text there was before the selection and the text after it. */
		const between = (text: string, before: string, after: string) => {
			let start = 0;
			while (start < before.length && text[start] === before[start]) start++;
			let end = text.length;
			while (end > start && text[end - 1] === after[after.length - 1 - (text.length - end)]) end--;
			return text.slice(start, end);
		};
		const changes: MutationRecord[] = [];
		const observer = new MutationObserver((records) => changes.push(...records));
		observer.observe(root, {
			childList: true,
			characterData: true,
			characterDataOldValue: true,
			// Merging rows, the browser colours what it moved as it was drawn before.
			attributeFilter: ['style'],
			attributeOldValue: true,
			subtree: true
		});
		nativeReplace = {
			range,
			drop: () => observer.disconnect(),
			finish: () => {
				changes.push(...observer.takeRecords());
				observer.disconnect();
				// Merging rows, the browser may take hidden syntax with the selection, or leave it
				// as drawn text. One of the readings then has some of the note's own text in it.
				const [text = ''] = readings(root.cloneNode(true) as HTMLElement)
					.map((reading, index) => between(reading, before[index], after[index]))
					.filter(Boolean)
					.sort((a, b) => a.length - b.length);
				for (const change of changes.reverse()) {
					if (change.type === 'characterData') {
						(change.target as CharacterData).data = change.oldValue ?? '';
						continue;
					}
					if (change.type === 'attributes') {
						const element = change.target as HTMLElement;
						if (change.oldValue === null) element.removeAttribute('style');
						else element.setAttribute('style', change.oldValue);
						continue;
					}
					for (const node of change.addedNodes) (node as ChildNode).remove();
					for (const node of change.removedNodes)
						change.target.insertBefore(node, change.nextSibling);
				}
				return text;
			}
		};
	}

	function handleInput(rawEvent: Event) {
		// A toggled checkbox reports its own change here. It is not typing, and must not end a composition.
		if (
			rawEvent.target instanceof HTMLInputElement &&
			rawEvent.target.dataset.checklistToggle !== undefined
		) {
			return;
		}
		cancelCaretLock();
		if (applyingEdit) return;
		const event = rawEvent as InputEvent;
		if (composing) {
			const stillComposing =
				event.isComposing ||
				event.inputType === 'insertCompositionText' ||
				event.inputType === 'deleteCompositionText';
			if (stillComposing) return;
			// iOS can skip compositionend; a plain input means the session is over.
			handleCompositionEnd();
			return;
		}
		if (event.isComposing) return;
		if (nativeReplace) {
			const { range, finish } = nativeReplace;
			nativeReplace = null;
			nativeHistory = null;
			const text = finish();
			editAt(range, () => {
				if (text) insertText(range, text);
				else finishEdit(range.collapsed ? range.start : deleteSelectedRange(range));
			});
			// WebKit would write the next insert where this one began, outside every row, unless
			// the caret is set anew.
			const selection = window.getSelection();
			const { focusNode, focusOffset } = selection ?? {};
			selection?.removeAllRanges();
			if (focusNode) selection?.collapse(focusNode, focusOffset);
			return;
		}
		// The browser already wrote the change, so this caret is the final one. It is read
		// as it stands: the rows still hold the text from before, and are no measure for it.
		const caret = selectionEnds()?.focus;
		reconcileDom(caret?.line ?? null, caret?.offset ?? 0, true);
	}

	/** The row an IME composes in, marked so its hint steps aside until the text commits. */
	let composingText: HTMLElement | null = null;

	/**
	 * Composed text stays out of the model until the IME commits it, so an empty
	 * row still carries its hint. Only that row's hint hides; the others stay.
	 */
	function setComposing(value: boolean) {
		composing = value;
		composingText?.removeAttribute('data-composing');
		composingText = value && compositionStart ? textElement(compositionStart.start.line) : null;
		composingText?.setAttribute('data-composing', '');
	}

	/**
	 * The browser writes composed text itself, and would first delete the selection it
	 * replaces, whole rows with it. So the selection is deleted in the model here, and the
	 * browser only ever composes at a caret inside one row.
	 */
	function handleCompositionStart() {
		cancelCaretLock();
		lastTyping = null;
		let range = editorRange();
		const primary = cursorFromRange(range);
		if (!primary) clearExtraCursors();
		if (primary && extraCursors.length > 0) {
			editAllCursors(primary, { kind: 'insert', text: '' });
			range = editorRange();
		}
		nativeHistory = historyEntry(range);
		if (range && !range.collapsed) {
			// Recorded now, so a composition that is cancelled can be undone as well.
			pushEdit(nativeHistory);
			nativeHistory = null;
			const caret = deleteSelectedRange(range, true);
			finishEdit(caret);
			range = { start: caret, end: caret, collapsed: true };
		}
		if (range && isPhotoMarkerLine(lines[range.start.line].text)) {
			// The browser would write into the chip's name: give the text a row of its own.
			if (nativeHistory) pushEdit(nativeHistory);
			nativeHistory = null;
			const { line, offset } = photoEdge(range.start);
			const caret = { line: offset > 0 ? line + 1 : line, offset: 0 };
			lines.splice(caret.line, 0, newLine());
			syncBody();
			finishEdit(caret);
			range = { start: caret, end: caret, collapsed: true };
		}
		composedCell = null;
		if (range && markdownBlockAt(range.start.line)?.type === 'table') {
			const { line, offset } = range.start;
			const cellEnd = paddedCellEnd(lines[line].text, offset);
			if (cellEnd !== undefined) {
				composedCell = { line, offset: cellEnd };
				const after = { line, offset: cellEnd + 1 };
				range = { start: after, end: after, collapsed: true };
			}
		}
		compositionStart = range;
		setComposing(true);
	}

	function handleCompositionEnd() {
		setComposing(false);
		const start = compositionStart;
		compositionStart = null;
		if (start && extraCursors.length > 0 && composeAtAllCursors(start.start)) return;
		reconcileDom(start?.start.line ?? null, start?.start.offset ?? 0);
	}

	/** Write what was composed at `point` at every other cursor too. False when it is no single insert. */
	function composeAtAllCursors({ line, offset }: EditorPoint): boolean {
		const row = lines[line];
		const element = textElement(line);
		const text = element ? writtenText(row.text, domText(element)) : row.text;
		const end = text.length - (row.text.length - offset);
		if (
			end < offset ||
			text.slice(0, offset) !== row.text.slice(0, offset) ||
			text.slice(end) !== row.text.slice(offset)
		) {
			clearExtraCursors();
			return false;
		}
		nativeHistory = null;
		if (end === offset) return true;
		row.rev++;
		editAllCursors(
			{ line, start: offset, end: offset },
			{ kind: 'insert', text: text.slice(offset, end) }
		);
		return true;
	}

	/** The drawn stretches of a range that hidden syntax splits, or null when it is one stretch. */
	function splitPieces(range: RowSpan): RowSpan[] | null {
		if (comparePoints(range.start, range.end) >= 0) return null;
		const pieces = rangePieces(
			range,
			lines.map((line) => line.text),
			markdownBlocks
		);
		const whole =
			pieces.length === 1 &&
			comparePoints(pieces[0].start, range.start) === 0 &&
			comparePoints(pieces[0].end, range.end) === 0;
		return whole ? null : pieces;
	}

	/** The caret once the rows from `line` on are gone: on the row that came up, or at the end of the last one. */
	function caretAfterRemoval(line: number): EditorPoint {
		const last = lines.length - 1;
		return line <= last ? { line, offset: 0 } : { line: last, offset: lines[last].text.length };
	}

	/** Whether these rows are every code row of one block, so removing them would bare its fences. */
	function coversCodeBody(start: EditorPoint, end: EditorPoint): boolean {
		const block = markdownBlockAt(start.line);
		if (block?.type !== 'code' || markdownBlockAt(end.line) !== block) return false;
		const body = codeBodyIndexes(block);
		return body[0] === start.line && body.at(-1) === end.line;
	}

	/**
	 * Replace a selection. Hidden syntax inside it stays unless its whole block is selected:
	 * each drawn stretch is replaced on its own, so text never joins across a fence or a pipe.
	 * `insertFollows` keeps the row the range starts on, for a caller about to write there.
	 */
	function replaceSelectedRange(
		range: EditorRange,
		replacement = '',
		insertFollows = false
	): EditorPoint {
		const { start, end } = range;
		// A caret only writes, and stays where its text ends even when that text hides the row.
		if (range.collapsed) return replacePiece(range, replacement);
		if (replacement.length === 0 && !insertFollows) {
			const span = tableSpanAt(start.line);
			if (
				span &&
				tableSpanAt(end.line)?.start === span.start &&
				coversTable(
					range,
					{ type: 'table', lineIndex: span.start, end: span.end },
					lines.map((line) => line.text)
				)
			) {
				return removeTable(span);
			}
		}
		const pieces = splitPieces(range);
		let caret = start;
		if (pieces) {
			// Last first, so the rows above keep their numbers.
			for (let index = pieces.length - 1; index >= 0; index--) {
				const head = index === 0 && comparePoints(pieces[0].start, start) <= 0;
				const point = replacePiece(
					pieces[index],
					'',
					head && (insertFollows || replacement.length > 0)
				);
				if (head) caret = point;
			}
			if (replacement) caret = replacePiece({ start: caret, end: caret }, replacement);
		} else {
			caret = replacePiece(range, replacement, insertFollows);
		}
		// With the selection gone, the caret may have arrived on a fence or among a table's pipes.
		return drawnPoint(caret);
	}

	function replacePiece(range: RowSpan, replacement = '', keepRow = false): EditorPoint {
		const { start, end } = range;
		// A code block keeps a row to write in until the block itself goes.
		const keep = keepRow || coversCodeBody(start, end);
		if (start.line === end.line) {
			const line = lines[start.line];
			const removesWholeRow =
				!keep && replacement.length === 0 && start.offset === 0 && end.offset === line.text.length;
			if (removesWholeRow) {
				lines.splice(start.line, 1);
				if (line.id === draftTaskId) draftTaskId = null;
				if (lines.length === 0) lines.push(newLine());
				syncBody();
				return caretAfterRemoval(start.line);
			}
			line.text = line.text.slice(0, start.offset) + replacement + line.text.slice(end.offset);
			if (line.id === draftTaskId && line.text.trim()) draftTaskId = null;
			syncBody();
			return {
				line: start.line,
				offset: start.offset + replacement.length
			};
		}

		const first = lines[start.line];
		const last = lines[end.line];
		// Replacing the break above a task must keep the task's row, including its checkmark.
		if (!keep && blankRow(first) && start.offset === 0 && end.offset === 0) {
			lines.splice(start.line, end.line - start.line);
			last.text = replacement + last.text;
			if (last.id === draftTaskId && last.text.trim()) draftTaskId = null;
			syncBody();
			return { line: start.line, offset: replacement.length };
		}
		const merged = first.text.slice(0, start.offset) + replacement + last.text.slice(end.offset);
		const removesWholeRows =
			!keep && start.offset === 0 && end.offset === last.text.length && replacement.length === 0;
		if (removesWholeRows) {
			lines.splice(start.line, end.line - start.line + 1);
			if (lines.length === 0) lines.push(newLine());
			syncBody();
			return caretAfterRemoval(start.line);
		}

		first.text = merged;
		lines.splice(start.line + 1, end.line - start.line);
		syncBody();
		return {
			line: start.line,
			offset: start.offset + replacement.length
		};
	}

	const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

	function graphemeBefore(text: string, offset: number): number {
		if (offset <= 0) return 0;
		const segment = graphemes.segment(text).containing(Math.min(offset, text.length) - 1);
		return segment?.index ?? 0;
	}

	function graphemeAfter(text: string, offset: number): number {
		const segment =
			offset < text.length ? graphemes.segment(text).containing(Math.max(0, offset)) : undefined;
		return segment ? segment.index + segment.segment.length : text.length;
	}

	// A word keeps its combining marks and the apostrophe inside it: `we don't` ends in one word.
	const WORD_PART = String.raw`[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*`;
	const WORD = String.raw`${WORD_PART}(?:['’]${WORD_PART})*|[^\p{L}\p{N}_\s]+`;
	const WORD_BEFORE_RE = new RegExp(String.raw`(?:${WORD})?\s*$`, 'u');
	const WORD_AFTER_RE = new RegExp(String.raw`^\s*(?:${WORD})?`, 'u');

	type DeleteUnit = 'character' | 'word' | 'line';

	/** A rendered table cell that holds `offset`, when pipes must be protected. */
	function protectedCellAt(index: number, offset: number) {
		const span = tableSpanAt(index);
		if (!span || index === span.start + 1) return null;
		const cells = markdownTableCellRanges(lines[index].text);
		const cellIndex = cells.findIndex((cell) => offset >= cell.start && offset <= cell.end);
		return cellIndex < 0 ? null : { span, cells, cellIndex, cell: cells[cellIndex] };
	}

	function finishEdit(caret: EditorPoint) {
		focusAt(caret.line, caret.offset, lines[caret.line]?.id ?? null);
	}

	/**
	 * A join or a split can leave a row spelled as a task or a bullet. It becomes one at once,
	 * as it would when the note is reopened. Text deleted inside a row can as well, but there
	 * the writer may be replacing a word: ` - 2 liters` is still to become `Eggs - 2 liters`.
	 */
	function finishRowEdit(caret: EditorPoint) {
		const consumed = applyLinePrefix(caret.line);
		if (consumed > 0) syncBody();
		finishEdit({ line: caret.line, offset: Math.max(0, caret.offset - consumed) });
	}

	/**
	 * A pipe at the end of the last cell adds a column. A pipe in the padding
	 * between cells is written into the cell it follows, so it cannot split the row.
	 */
	function placeTablePipe(
		range: EditorRange,
		text: string
	): 'column' | { text: string; offset: number } | null {
		const index = range.start.line;
		const span = tableSpanAt(index);
		if (!span || index === span.start + 1 || !range.collapsed) return null;
		const cells = markdownTableCellRanges(lines[index].text);
		if (cells.length === 0) return null;
		const offset = range.start.offset;
		let inside = -1;
		for (let cellIndex = 0; cellIndex < cells.length; cellIndex++) {
			const cell = cells[cellIndex];
			if (offset >= cell.start && offset <= cell.end) inside = cellIndex;
		}
		const last = cells.length - 1;
		// A pipe at the end of a cell, or in the padding after the row, adds a column there.
		if (
			text === '|' &&
			((inside >= 0 && offset === cells[inside].end) || offset > cells[last].end)
		) {
			insertTableColumn(span, inside >= 0 ? inside + 1 : last + 1, index);
			return 'column';
		}
		if (inside >= 0) return { text, offset };
		let owner = -1;
		for (let cellIndex = 0; cellIndex < cells.length; cellIndex++) {
			if (offset > cells[cellIndex].end) owner = cellIndex;
		}
		return { text, offset: cells[owner >= 0 ? owner : 0].end };
	}

	function insertText(range: EditorRange, rawText: string) {
		let text = rawText.replace(/\r\n?/g, '\n');
		const line = lines[range.start.line];
		if (!text || !line) return;
		// `[ ]` and `- ` become a task or bullet as soon as they match; swallow the space typed next.
		if (text === ' ' && range.collapsed && (line.isCheck || line.isBullet) && !line.text) return;
		let insertRange = range;
		// `:)` + space becomes an emoji, except in code blocks and table cells.
		if (
			text === ' ' &&
			range.collapsed &&
			!markdownBlockAt(range.start.line) &&
			!protectedCellAt(range.start.line, range.start.offset)
		) {
			const before = line.text.slice(0, range.start.offset);
			const match = matchTrailingEmoticon(before);
			// After an open backtick the row is code, and one that was undone stays text.
			const inCode = (before.split('`').length - 1) % 2 === 1;
			const undone = keptEmoticon?.lineId === line.id && keptEmoticon.before === before;
			if (match && !inCode && !undone) {
				convertedEmoticon = { line: range.start.line, before };
				insertRange = {
					start: { line: range.start.line, offset: match.start },
					end: { line: range.start.line, offset: range.start.offset },
					collapsed: false
				};
				text = `${match.emoji} `;
			}
		}
		if (line.id === draftTaskId && text.trim()) draftTaskId = null;
		if (range.collapsed && !text.includes('\n') && text.includes('|')) {
			const placed = placeTablePipe(range, text);
			if (placed === 'column') return;
			if (placed) {
				text = placed.text;
				insertRange = {
					start: { line: range.start.line, offset: placed.offset },
					end: { line: range.start.line, offset: placed.offset },
					collapsed: true
				};
			}
		} else if (
			range.collapsed &&
			!text.includes('\n') &&
			markdownBlockAt(range.start.line)?.type === 'table' &&
			!hiddenRow(range.start.line)
		) {
			// The spaces after a cell's text are not drawn, so a caret among them stands after
			// them all, however many were typed. What is typed next follows the text by one space.
			const cellEnd = paddedCellEnd(line.text, range.start.offset);
			if (cellEnd !== undefined) {
				const after = { line: range.start.line, offset: cellEnd + 1 };
				insertRange = { start: after, end: after, collapsed: true };
			}
		}
		const singleRowEdit = insertRange.start.line === insertRange.end.line && !text.includes('\n');
		const fencesBefore = singleRowEdit ? snapshotFenceBlocks() : null;
		const caret = replaceRangeWithText(insertRange, text);
		const consumed = applyLinePrefix(caret.line);
		const repairedLine =
			fencesBefore && caret.line === insertRange.start.line
				? repairCodeFences(caret.line, fencesBefore)
				: caret.line;
		if (consumed > 0) syncBody();
		finishEdit({ line: repairedLine, offset: Math.max(0, caret.offset - consumed) });
	}

	function deleteBackward(range: EditorRange, unit: DeleteUnit, softEdge?: number) {
		const index = range.start.line;
		const { offset } = photoEdge(range.start);
		const line = lines[index];
		if (offset > 0 && isPhotoMarkerLine(line.text)) {
			// The chip goes as one, and leaves its row to write in.
			line.text = '';
			syncBody();
			finishEdit({ line: index, offset: 0 });
			return;
		}
		const tableSpan = tableSpanAt(index);
		if (tableSpan) {
			const cells = markdownTableCellRanges(line.text);
			if (offset === 0 || (cells[0] && offset <= cells[0].start)) {
				deleteEmptyTableRow(index, tableSpan, cells, 0);
				return;
			}
		}
		if (offset === 0) {
			const start = { line: index, offset };
			handleBackspace({ start, end: start, collapsed: true });
			return;
		}
		let start =
			unit === 'character'
				? graphemeBefore(line.text, offset)
				: unit === 'word'
					? offset - (line.text.slice(0, offset).match(WORD_BEFORE_RE)?.[0].length ?? 0)
					: (softEdge ?? 0);
		const cell = protectedCellAt(index, offset);
		if (cell) {
			if (offset === cell.cell.start) {
				deleteEmptyTableRow(index, cell.span, cell.cells, cell.cellIndex);
				return;
			}
			start = Math.max(start, cell.cell.start);
			// An escaped pipe goes with the backslash that is not drawn.
			if (splitsEscapedPipe(line.text, start)) start -= 1;
		}
		if (start === offset) return;
		const fencesBefore = snapshotFenceBlocks();
		// Remove characters, never the whole row: the caret stays on this line.
		line.text = line.text.slice(0, start) + line.text.slice(offset);
		const repairedLine = repairCodeFences(index, fencesBefore);
		syncBody();
		finishEdit({ line: repairedLine, offset: start });
	}

	function deleteForward(range: EditorRange, unit: DeleteUnit, softEdge?: number) {
		const index = range.start.line;
		const { offset } = photoEdge(range.start, 'start');
		const line = lines[index];
		if (offset === 0 && isPhotoMarkerLine(line.text)) {
			line.text = '';
			syncBody();
			finishEdit({ line: index, offset });
			return;
		}
		let end =
			unit === 'character'
				? graphemeAfter(line.text, offset)
				: unit === 'word'
					? offset + (line.text.slice(offset).match(WORD_AFTER_RE)?.[0].length ?? 0)
					: (softEdge ?? line.text.length);
		const cell = protectedCellAt(index, offset);
		if (cell) {
			end = Math.min(end, cell.cell.end);
			// The hidden backslash of an escaped pipe goes with its pipe.
			if (end < cell.cell.end && splitsEscapedPipe(line.text, end)) end += 1;
		}
		if (offset === line.text.length) {
			const next = lines[index + 1];
			if (!next || cell) return;
			if (codeFenceBetween(index, index + 1)) {
				if (blankRow(line)) {
					lines.splice(index, 1);
					syncBody();
					finishEdit(drawnPoint({ line: index, offset: 0 }));
				} else if (blankRow(next)) {
					lines.splice(index + 1, 1);
					syncBody();
					finishEdit({ line: index, offset });
				} else {
					finishEdit(drawnPoint({ line: index + 1, offset: 0 }));
				}
				return;
			}
			const below = markdownBlockAt(index + 1);
			// Text does not join a table's header across its pipes. An empty row above one goes.
			if (line.text && below?.type === 'table' && markdownBlockAt(index) !== below) return;
			if (keepsPhotoApart(line, next)) {
				finishEdit({ line: index + 1, offset: 0 });
				return;
			}
			if (blankRow(line)) {
				lines.splice(index, 1);
			} else {
				line.text += next.text;
				lines.splice(index + 1, 1);
				if (next.id === draftTaskId) draftTaskId = null;
			}
			syncBody();
			// The row that came up may be a table's header: the caret goes into its first cell.
			finishRowEdit(drawnPoint({ line: index, offset }));
			return;
		}
		if (end === offset) return;
		const fencesBefore = snapshotFenceBlocks();
		line.text = line.text.slice(0, offset) + line.text.slice(end);
		const repairedLine = repairCodeFences(index, fencesBefore);
		syncBody();
		finishEdit({ line: repairedLine, offset });
	}

	/** Whether joining two rows would put text, a checkbox or a bullet beside a photo's marker. */
	function keepsPhotoApart(upper: Line, lower: Line): boolean {
		if (isPhotoMarkerLine(upper.text)) return lower.text !== '';
		return isPhotoMarkerLine(lower.text) && !blankRow(upper);
	}

	/** Backspace at the start of a cell removes an empty column or row, or the whole table. */
	function deleteEmptyTableRow(
		index: number,
		span: TableSpan,
		cells: { start: number; end: number }[],
		cellIndex: number
	) {
		const width = markdownTableCells(lines[span.start].text).length;
		const cell = cells[cellIndex];
		const cellEmpty = !cell || cell.end <= cell.start;
		if (index === span.start && cellIndex === 0) {
			finishEdit(removeTable(span));
			return;
		}
		if (cellEmpty && width > 1 && columnIsEmpty(span, cellIndex)) {
			removeTableColumn(span, cellIndex, index);
			return;
		}
		const isBodyRow = index >= span.start + 2;
		const rowEmpty = cells.every((entry) => entry.end <= entry.start);
		if (isBodyRow && rowEmpty) {
			const lastBodyRow = index === span.end - 1;
			if (lastBodyRow && span.end - span.start <= 3) {
				finishEdit(removeTable(span));
				return;
			}
			lines.splice(index, 1);
			syncBody();
			const previous = index - 1 === span.start + 1 ? span.start : index - 1;
			const previousCells = markdownTableCellRanges(lines[previous].text);
			focusAt(previous, previousCells.at(-1)?.end ?? 0, lines[previous].id);
			return;
		}
		if (cellIndex > 0) {
			const previous = cells[cellIndex - 1];
			focusAt(index, previous?.end ?? 0, lines[index].id);
			return;
		}
		if (index > span.start) {
			const previous = index === span.start + 2 ? span.start : index - 1;
			const previousCells = markdownTableCellRanges(lines[previous].text);
			selectAt(previous, previousCells.at(-1)?.end ?? lines[previous].text.length);
		}
	}

	/** The range an input targets: a spellcheck replacement names its word, Ctrl+T its two letters. */
	function inputTargetRange(event: InputEvent): EditorRange | null {
		const target = event.getTargetRanges?.()[0];
		if (!target || !['insertReplacementText', 'insertTranspose'].includes(event.inputType))
			return editorRange();
		const start = pointFromDom(target.startContainer, target.startOffset);
		const end = pointFromDom(target.endContainer, target.endOffset);
		if (!start || !end) return editorRange();
		return {
			start,
			end,
			collapsed: start.line === end.line && start.offset === end.offset
		};
	}

	/** Browser-owned composition steps; the DOM is reconciled when composition ends. */
	const NATIVE_INPUT_TYPES = new Set([
		'insertCompositionText',
		'deleteCompositionText',
		'insertFromComposition',
		// iOS autocorrect rewrites a word natively, often while a tap moves the caret.
		'insertReplacementText'
	]);

	/** The key being handled went down on a caret, with nothing selected. */
	let keyOnCaret = false;

	/**
	 * An Android keyboard corrects or takes back text by selecting it during a key and deleting
	 * it. Chrome deletes that range even when the event is canceled, so an edit made here as well
	 * would cost the letters that moved into its place.
	 */
	function deletedByKeyboard(type: string, range: EditorRange): boolean {
		return (
			keyOnCaret &&
			type === 'deleteContentBackward' &&
			!range.collapsed &&
			range.start.line === range.end.line
		);
	}

	/**
	 * Every edit is applied to the line model and re-rendered, so the browser
	 * never mutates the Markdown DOM that Svelte owns.
	 */
	function handleBeforeInput(rawEvent: Event) {
		cancelCaretLock();
		nativeReplace?.drop();
		nativeReplace = null;
		const event = rawEvent as InputEvent;
		if (applyingEdit) {
			event.preventDefault();
			return;
		}
		// A composition ends at every cursor; see `composeAtAllCursors`.
		if (extraCursors.length > 0 && !composing && !event.isComposing) {
			if (inputAtAllCursors(event)) return;
			clearExtraCursors();
		}
		if (composing || event.isComposing || NATIVE_INPUT_TYPES.has(event.inputType)) {
			if (event.inputType === 'insertReplacementText' && !composing) nativeHistory = historyEntry();
			return;
		}
		const type = event.inputType;
		// The editor owns the DOM: native undo would rewrite it behind the model.
		if (type === 'historyUndo') {
			event.preventDefault();
			undo();
			return;
		}
		if (type === 'historyRedo') {
			event.preventDefault();
			redo();
			return;
		}
		const range = inputTargetRange(event);
		const payload = event.data ?? event.dataTransfer?.getData('text/plain') ?? '';
		// iOS delivers software-keyboard and emoji-picker inserts with no payload
		// or no resolvable caret. Canceling those first would drop the input, so
		// let the browser write them and adopt the change through reconcileDom.
		const emptyInsert =
			type.startsWith('insert') &&
			type !== 'insertParagraph' &&
			type !== 'insertLineBreak' &&
			!payload;
		if (!range || emptyInsert || deletedByKeyboard(type, range)) {
			nativeHistory = historyEntry(range);
			// The drawn selection decides: a whole row and its line break come as a range in one row.
			if (range && type === 'insertText' && !window.getSelection()?.isCollapsed)
				watchNativeReplace(range);
			return;
		}
		event.preventDefault();

		if (type === 'insertText' && payload === '\t' && lines[range.start.line]?.isCheck) {
			const rows = editorRange(true) ?? range;
			editAt(rows, () => indentRange(rows, 1));
			return;
		}
		const kind =
			type === 'insertText' ? 'insert' : type === 'deleteContentBackward' ? 'delete' : null;
		const now = Date.now();
		const continues =
			!!kind &&
			range.collapsed &&
			lastTyping?.kind === kind &&
			lastTyping.line === range.start.line &&
			lastTyping.offset === range.start.offset &&
			now - lastTyping.at < 1000 &&
			!/\s/.test(payload);
		const changed = editAt(range, () => applyInput(event, range, payload), continues);
		const next = changed && kind && range.collapsed ? editorRange() : null;
		lastTyping =
			kind && next?.collapsed && next.start.line === range.start.line
				? { kind, ...next.start, at: now }
				: null;
	}

	/** `insertFollows` as in `replaceSelectedRange`. */
	function deleteSelectedRange(range: EditorRange, insertFollows = false): EditorPoint {
		if (range.start.line !== range.end.line)
			return separatePhotos(replaceSelectedRange(range, '', insertFollows));
		const index = range.start.line;
		const lineId = lines[index]?.id;
		const fencesBefore = snapshotFenceBlocks();
		const block = markdownBlockAt(index);
		const keepFenceRow = block?.type === 'code' && isCodeFenceLine(block, index);
		const caret = replaceSelectedRange(range, '', insertFollows || keepFenceRow);
		const repairedLine =
			caret.line === index && lines[caret.line]?.id === lineId
				? repairCodeFences(caret.line, fencesBefore)
				: caret.line;
		return { line: repairedLine, offset: caret.offset };
	}

	/**
	 * Ctrl+K in WebKit deletes to the end of the paragraph and calls it a forward delete of one
	 * character. Only its range tells: it takes more than one drawn character, to the row's end.
	 */
	function deletesToRowEnd(event: InputEvent, { line, offset }: EditorPoint): boolean {
		if (event.inputType !== 'deleteContentForward') return false;
		const target = event.getTargetRanges?.()[0];
		const end = target ? pointFromDom(target.endContainer, target.endOffset) : null;
		const text = lines[line].text;
		if (!target || end?.line !== line || end.offset !== text.length) return false;
		const range = document.createRange();
		range.setStart(target.startContainer, target.startOffset);
		range.setEnd(target.endContainer, target.endOffset);
		const drawn = range.cloneContents();
		for (const hidden of drawn.querySelectorAll('.markdown-token-marker-hidden')) hidden.remove();
		return (drawn.textContent?.length ?? 0) > graphemeAfter(text, offset) - offset;
	}

	function applyInput(event: InputEvent, range: EditorRange, payload: string) {
		const type = event.inputType;
		if (type === 'insertParagraph' || type === 'insertLineBreak') {
			if (!handleTableEnter(range)) handleEnter(range);
			return;
		}
		if (type.startsWith('insert')) {
			insertText(range, payload);
			return;
		}
		if (!type.startsWith('delete')) return;
		if (!range.collapsed) {
			finishEdit(deleteSelectedRange(range));
			return;
		}
		if (holdsNothingDrawn(range)) {
			finishEdit(range.start);
			return;
		}
		const unit: DeleteUnit = type.includes('Word')
			? 'word'
			: type.includes('Line') || deletesToRowEnd(event, range.start)
				? 'line'
				: 'character';
		const forward = type.endsWith('Forward');
		let softEdge: number | undefined;
		if (type.startsWith('deleteSoftLine')) {
			const { line, offset } = range.start;
			const target = event.getTargetRanges?.()[0];
			const edge =
				target &&
				(forward
					? pointFromDom(target.endContainer, target.endOffset)
					: pointFromDom(target.startContainer, target.startOffset));
			if (edge?.line === line && (forward ? edge.offset >= offset : edge.offset <= offset)) {
				softEdge = edge.offset;
			} else {
				const stops = visualLineAt(line, offset);
				softEdge = (forward ? stops.at(-1) : stops[0])?.offset ?? offset;
			}
		}
		if (forward) deleteForward(range, unit, softEdge);
		else deleteBackward(range, unit, softEdge);
	}

	/** What a copy takes: the drawn text, and a block's hidden syntax only with the whole block. */
	function selectedText(range: EditorRange): string {
		const pieces = splitPieces(range) ?? [range];
		const multipleRows =
			pieces.length > 0 && pieces[0].start.line !== pieces[pieces.length - 1].end.line;
		let text = '';
		pieces.forEach((piece, index) => {
			const previous = pieces[index - 1];
			// Cells of one table row paste into a spreadsheet as cells.
			if (previous) text += previous.end.line === piece.start.line ? '\t' : '\n';
			text += pieceText(piece, multipleRows);
		});
		return text;
	}

	function pieceText(range: RowSpan, multipleRows: boolean): string {
		const selected: string[] = [];
		for (let index = range.start.line; index <= range.end.line; index++) {
			const line = lines[index];
			const start = index === range.start.line ? range.start.offset : 0;
			const end = index === range.end.line ? range.end.offset : line.text.length;
			const text = line.text.slice(start, end);
			const wholeLine = start === 0 && end === line.text.length;
			selected.push(
				line.isCheck && wholeLine && multipleRows
					? formatCheckLine(line.indent, line.checked, text)
					: line.isBullet && wholeLine
						? formatBulletLine(line.indent, text)
						: text
			);
		}
		return selected.join('\n');
	}

	function writeSelectionToClipboard(event: ClipboardEvent): EditorRange | null {
		const range = editorRange();
		if (!range || !event.clipboardData) return null;
		if (range.collapsed) {
			// Left to itself, the browser would copy the line breaks of a selection of hidden rows.
			if (holdsNothingDrawn(range)) event.preventDefault();
			return null;
		}
		event.clipboardData.setData('text/plain', selectedText(range));
		event.preventDefault();
		return range;
	}

	function handleCopy(event: ClipboardEvent) {
		writeSelectionToClipboard(event);
	}

	function handleCut(event: ClipboardEvent) {
		cancelCaretLock();
		clearExtraCursors();
		const range = writeSelectionToClipboard(event);
		if (!range) return;
		rememberEdit(range);
		finishEdit(deleteSelectedRange(range));
	}

	function replaceRangeWithText(selected: EditorRange, text: string): EditorPoint {
		if (selected.collapsed) {
			const at = photoEdge(selected.start);
			selected = { start: at, end: at, collapsed: true };
		}
		const caret = separatePhotos(writeOverRange(selected, text));
		const first = selected.start.line;
		if (first >= caret.line) return caret;
		const before = lines.length;
		separatePhotos({ line: first, offset: 0 });
		return { line: caret.line + lines.length - before, offset: caret.offset };
	}

	function writeOverRange(selected: EditorRange, rawText: string): EditorPoint {
		let range = selected;
		if (!range.collapsed && splitPieces(range)) {
			// The rows below splice the range as one stretch of text; hidden syntax splits this one.
			const caret = replaceSelectedRange(range, '', true);
			range = { start: caret, end: caret, collapsed: true };
		}
		const block = markdownBlockAt(range.start.line);
		if (block?.type === 'table' && !hiddenRow(range.start.line)) {
			return replaceSelectedRange(range, tableCellText(rawText));
		}
		const parts = rawText.replace(/\r\n?/g, '\n').split('\n');
		if (parts.length === 1) {
			if (block) return replaceSelectedRange(range, parts[0]);
			const first = lines[range.start.line];
			const last = lines[range.end.line];
			const prefix = first.text.slice(0, range.start.offset);
			const check = prefix.length === 0 ? parseCheckLine(parts[0]) : null;
			const bullet = !check && prefix.length === 0 ? parseBulletLine(parts[0]) : null;
			if (!check && !bullet) return replaceSelectedRange(range, parts[0]);
			const parsedText = check ? check.text : bullet!.text;
			first.text = parsedText + last.text.slice(range.end.offset);
			if (check) {
				// Pasting a single task at the start of an existing task retains its level and checkmark.
				if (!first.isCheck) {
					first.isCheck = true;
					first.isBullet = false;
					first.checked = check.checked;
					first.indent = Math.min(MAX_TASK_INDENT, check.indent);
				}
			} else {
				first.isBullet = true;
				first.isCheck = false;
				first.checked = false;
				first.indent = Math.min(MAX_LIST_INDENT, bullet!.indent);
			}
			const removed = lines.splice(range.start.line + 1, range.end.line - range.start.line);
			if (
				draftTaskId !== null &&
				((first.id === draftTaskId && (!first.isCheck || first.text.trim() !== '')) ||
					removed.some((line) => line.id === draftTaskId))
			) {
				draftTaskId = null;
			}
			syncBody();
			return {
				line: range.start.line,
				offset: parsedText.length
			};
		}

		const first = lines[range.start.line];
		const last = lines[range.end.line];
		const removedIds = new Set(
			lines.slice(range.start.line, range.end.line + 1).map((line) => line.id)
		);
		const prefix = first.text.slice(0, range.start.offset);
		const suffix = last.text.slice(range.end.offset);
		const source = parts.slice();
		source[0] = prefix + source[0];
		source[source.length - 1] += suffix;
		const code = codeRows(source, block?.type === 'code' ? lines[block.lineIndex].text : undefined);
		const firstCheck = !code.has(0) && !prefix ? parseCheckLine(parts[0]) : null;
		const firstBullet = !code.has(0) && !firstCheck && !prefix ? parseBulletLine(parts[0]) : null;
		const inserted: Line[] = [
			firstCheck
				? {
						...first,
						text: firstCheck.text,
						isCheck: true,
						isBullet: false,
						checked: firstCheck.checked,
						indent: Math.min(MAX_TASK_INDENT, firstCheck.indent)
					}
				: firstBullet
					? {
							...first,
							text: firstBullet.text,
							isCheck: false,
							isBullet: true,
							checked: false,
							indent: Math.min(MAX_LIST_INDENT, firstBullet.indent)
						}
					: code.has(0)
						? newLine(source[0])
						: { ...first, text: source[0] }
		];
		for (let index = 1; index < parts.length; index++) {
			if (code.has(index)) {
				inserted.push(newLine(source[index]));
				continue;
			}
			const check = parseCheckLine(parts[index]);
			const bullet = !check ? parseBulletLine(parts[index]) : null;
			const trailing = index === parts.length - 1 ? suffix : '';
			const parsedText = check ? check.text : bullet ? bullet.text : parts[index];
			inserted.push(
				check
					? newLine(
							parsedText + trailing,
							true,
							check.checked,
							Math.min(MAX_TASK_INDENT, check.indent)
						)
					: bullet
						? newLine(
								parsedText + trailing,
								false,
								false,
								Math.min(MAX_LIST_INDENT, bullet.indent),
								true
							)
						: isPhotoMarkerLine(parts[index] + trailing)
							? newLine(parts[index] + trailing)
							: newLine(parts[index] + trailing, first.isCheck, false, first.indent, first.isBullet)
			);
		}

		lines.splice(range.start.line, range.end.line - range.start.line + 1, ...inserted);
		if (draftTaskId !== null && removedIds.has(draftTaskId)) draftTaskId = null;
		syncBody();
		const line = range.start.line + inserted.length - 1;
		const offset = inserted.at(-1)!.text.length - suffix.length;
		return {
			line,
			offset
		};
	}

	function insertPastedText(text: string, cancelLock = true): boolean {
		if (cancelLock) cancelCaretLock();
		if (readOnly || !text) return false;
		const range = editorRange();
		if (extraCursors.length > 0) {
			const primary = cursorFromRange(range);
			if (primary && !/[\r\n]/.test(text)) {
				editAllCursors(primary, { kind: 'insert', text });
				return true;
			}
			clearExtraCursors();
		}

		if (!range && body) return false;
		// A heading lifted into the title and its body are one shared history step.
		const entry = historyEntry(range);
		const transformed = transformPaste?.(text) ?? null;
		entry.editsTitle = transformed !== null;
		pushEdit(entry);
		if (!range) {
			// The caret could not be resolved inside the editor. Normal editing
			// keeps native browser insertion; an empty note still honors the owner's
			// transform so a markdown heading can become its title.
			lines = parseBodyToLines(joinWrappedHttpUrls(transformed ?? text));
			draftTaskId = null;
			syncBody();
			const last = lines.length - 1;
			focusAt(last, lines[last]?.text.length ?? 0, lines[last]?.id ?? null);
			return true;
		}

		// The owner may lift part of the paste (e.g. a markdown heading into the
		// note title); it returns the body text that should actually be inserted.
		const pasted = transformed ?? text;
		const bodyText =
			markdownBlockAt(range.start.line)?.type === 'code' ? pasted : joinWrappedHttpUrls(pasted);
		// A pasted block ends in its closing fence, a pasted table in a pipe: the caret goes to what is drawn.
		const caret = drawnPoint(replaceRangeWithText(range, bodyText));
		focusAt(caret.line, caret.offset, lines[caret.line]?.id ?? null);
		return true;
	}

	/**
	 * Insert paste text through the same selection, checklist, and title rules as clipboard
	 * paste. With no caret in the body it goes in rows of its own after the last one.
	 */
	export function insertTextAtCaret(text: string) {
		if (!insertPastedText(text) && text && !readOnly) insertRowsBeside(text, null);
	}

	/**
	 * Keeps the place of a paste whose text comes later. It goes in as any paste does while
	 * nothing was written or selected since. After that it replaces nothing and leaves the
	 * caret where the writer is: it gets rows of its own at the row it was pasted in. False
	 * when it did not go in.
	 */
	export function holdPaste(): (text: string) => boolean {
		const field = document.activeElement;
		const place = editorRange();
		const rows = lines.map((line) => line.text);
		const written = serializeLines(lines);
		return (text) => {
			if (!container?.isConnected || readOnly) return false;
			const range = editorRange();
			const unmoved =
				place && range
					? !comparePoints(place.start, range.start) && !comparePoints(place.end, range.end)
					: place === range;
			if (unmoved && document.activeElement === field && serializeLines(lines) === written)
				return insertPastedText(text);
			if (composing || !text) return false;
			const now = lines.map((line) => line.text);
			insertRowsBeside(text, place && drawnPoint(mapRowSpan(place, rows, now).end));
			return true;
		};
	}

	/** Put text in rows of its own at a point, with the caret and what is on screen left alone. */
	function insertRowsBeside(text: string, at: EditorPoint | null) {
		const focused = document.activeElement === container;
		const caret = focused ? editorRange() : null;
		const scroller = container?.closest<HTMLElement>('.scrollable');
		const held = scroller ? rowInView(scroller, caret?.end.line ?? null) : null;
		const heldTop = held === null ? 0 : (lineElement(held)?.getBoundingClientRect().top ?? 0);
		const scrolled = !!scroller && scroller.scrollHeight > scroller.clientHeight;
		clearExtraCursors();
		// Written from another field, undo goes back to where the paste was made.
		rememberEdit(caret ?? (at && { start: at, end: at, collapsed: true }));
		if (focused) lastSelection = selectionEnds() ?? lastSelection;
		const { index, replace } = rowPlace(at);
		// A blank row the caret or an end of the selection is on stays, below what goes in.
		const removed = caret?.start.line === index || caret?.end.line === index ? 0 : replace;
		const added = parseBodyToLines(joinWrappedHttpUrls(text));
		lines.splice(index, removed, ...added);
		const shifted = (line: number) =>
			line < index + removed ? line : line + added.length - removed;
		moveLastSelection((point) => ({ ...point, line: shifted(point.line) }));
		syncBody();
		flushSync();
		// A row that went to another chunk, or into a table, is drawn anew and lost the caret.
		if (focused) handleEditorFocus();
		if (scroller && held !== null) holdRow(scroller, shifted(held), heldTop, scrolled);
	}

	function handlePaste(event: ClipboardEvent) {
		cancelCaretLock();
		if (!event.clipboardData) return;
		const text = event.clipboardData.getData('text/plain');
		if (!text) return;
		if (insertPastedText(text, false)) event.preventDefault();
	}

	/**
	 * A drag of the editor's own text. The drop is one edit of the model: left to the browser,
	 * its delete re-renders the row and takes the drop point with it.
	 */
	let draggingText = false;

	function handleDragStart(event: DragEvent) {
		const range = editorRange();
		draggingText = !!event.dataTransfer && !!range && !range.collapsed;
		if (!draggingText) return;
		event.dataTransfer!.clearData();
		event.dataTransfer!.setData('text/plain', selectedText(range!));
	}

	/** Files, and text from outside the editor, are not handled here. */
	function handleDrop(event: DragEvent) {
		if (!draggingText) return;
		draggingText = false;
		event.preventDefault();
		const source = editorRange();
		const at = pointUnder(event.clientX, event.clientY);
		if (applyingEdit || composing || !source || source.collapsed || !at) return;
		if (comparePoints(at, source.start) >= 0 && comparePoints(at, source.end) <= 0) return;
		const copies = applePlatform ? event.altKey : event.ctrlKey;
		editAt(source, () => {
			if (!dropRows(source, at, copies)) dropText(source, at, copies);
		});
	}

	function pointUnder(x: number, y: number): EditorPoint | null {
		let point: EditorPoint | null = null;
		if (document.caretPositionFromPoint) {
			const position = document.caretPositionFromPoint(x, y);
			if (position) point = pointFromDom(position.offsetNode, position.offset);
		} else {
			const range = document.caretRangeFromPoint?.(x, y);
			if (range) point = pointFromDom(range.startContainer, range.startOffset);
		}
		return point && drawnPoint(photoEdge(point));
	}

	/** Whole tasks and bullets move as rows, with their boxes, checkmarks and levels. */
	function dropRows(source: EditorRange, at: EditorPoint, copies: boolean): boolean {
		const { start, end } = source;
		const whole =
			start.line < end.line &&
			start.offset === 0 &&
			end.offset === lines[end.line].text.length &&
			!splitPieces(source);
		const count = end.line - start.line + 1;
		const rows = lines.slice(start.line, start.line + count);
		if (!whole || markdownBlockAt(at.line) || !rows.some((row) => row.isCheck || row.isBullet))
			return false;
		const targetId = lines[at.line].id;
		if (!copies) lines.splice(start.line, count);
		const target = lines.findIndex((line) => line.id === targetId);
		const index = at.offset === 0 ? target : target + 1;
		const dropped = copies ? rows.map((row) => ({ ...row, id: lineIdCounter++ })) : rows;
		lines.splice(index, 0, ...dropped);
		syncBody();
		const last = index + count - 1;
		finishEdit({ line: last, offset: lines[last].text.length });
		return true;
	}

	function dropText(source: EditorRange, at: EditorPoint, copies: boolean) {
		const { start, end } = source;
		const text =
			start.line === end.line && !splitPieces(source)
				? lines[start.line].text.slice(start.offset, end.offset)
				: selectedText(source);
		let target = at;
		if (!copies) {
			const row = lines[at.line];
			// The text behind the point stays, so it finds the point again in a row that got shorter.
			const behind = row.text.length - at.offset;
			const afterSource = at.line === end.line && comparePoints(at, end) > 0;
			const caret = deleteSelectedRange(source);
			const kept = lines.findIndex((line) => line.id === row.id);
			const line = kept < 0 ? caret.line : kept;
			const offset = afterSource ? lines[line].text.length - behind : at.offset;
			target = { line, offset: Math.max(0, offset) };
		}
		insertText({ start: target, end: target, collapsed: true }, text);
	}

	// When a touch toggled a checkbox, the time of that toggle, so a click the
	// browser still sends for the same tap does not toggle it back.
	const TOUCH_CLICK_WINDOW_MS = 800;
	// Far enough back that a click in the page's first moments is not mistaken for
	// the click that follows a touch toggle.
	let touchToggledAt = -TOUCH_CLICK_WINDOW_MS;

	function toggleCheck(lineId: number, event: MouseEvent) {
		event.stopPropagation();
		// The box shows the model's state. A click that toggles nothing must not let the input flip itself.
		if (readOnly || performance.now() - touchToggledAt < TOUCH_CLICK_WINDOW_MS) {
			event.preventDefault();
			return;
		}
		toggleLine(lineId);
	}

	/**
	 * A touch toggles on release, not on the click. iOS answers a tap inside the
	 * editing host with synthetic mouse events that focus it and raise the
	 * keyboard even when the press was cancelled; only a cancelled touchend
	 * stops them, and that also stops the click.
	 */
	function toggleCheckOnRelease(lineId: number, event: PointerEvent) {
		if (event.pointerType === 'mouse' || event.pointerId !== checklistPointerId) return;
		if (readOnly || !releasedOnControl(event)) return;
		touchToggledAt = performance.now();
		toggleLine(lineId);
	}

	function releasedOnControl(event: PointerEvent) {
		const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
		const slop = 8;
		return (
			event.clientX >= box.left - slop &&
			event.clientX <= box.right + slop &&
			event.clientY >= box.top - slop &&
			event.clientY <= box.bottom + slop
		);
	}

	function toggleLine(lineId: number) {
		rememberEdit();
		if (!lines.some((line) => line.id === lineId)) return;
		// An empty draft is not in the note, so it is no open sub-task of its parent either.
		const rows = lineId === draftTaskId ? lines : savedLines();
		toggleCheckEntries(
			rows.map((line) => (line.isCheck ? line : null)),
			rows.findIndex((line) => line.id === lineId)
		);
		syncBody();
	}

	function keepEditorFocus(event: PointerEvent) {
		// A checklist toggle is an action within the editing surface, not a focus target.
		// Preventing the pointer default avoids blurring the editor and dismissing its keyboard.
		// Stopping propagation also keeps note-detail touch handling from treating the
		// toggle as a body tap and scrolling the selected row into view.
		event.preventDefault();
		event.stopPropagation();
		checklistPointerId = event.pointerId;
		const toggle = event.currentTarget as HTMLElement;
		try {
			toggle.setPointerCapture?.(event.pointerId);
		} catch {
			// Pointer capture is best-effort on older Safari versions.
		}
	}

	/**
	 * iOS snaps a tap that lands beside a control onto it. The touch then belongs to
	 * the note, so only the mouse events that follow can stop the note taking focus.
	 */
	function keepSnappedTapUnfocused(event: MouseEvent) {
		event.preventDefault();
	}

	function finishPointer(event: PointerEvent) {
		if (event.pointerId === checklistPointerId) {
			queueMicrotask(() => {
				if (checklistPointerId === event.pointerId) checklistPointerId = null;
			});
		}
	}

	function cancelPointer(event: PointerEvent) {
		if (event.pointerId === checklistPointerId) checklistPointerId = null;
	}

	function canIndentTask(index: number): boolean {
		return !!lines[index - 1]?.isCheck;
	}

	function canNestRow(index: number): boolean {
		const row = lines[index];
		if (row.isCheck) return row.indent < MAX_TASK_INDENT && canIndentTask(index);
		return row.isBullet && row.indent < MAX_LIST_INDENT && !!lines[index - 1]?.isBullet;
	}

	/** Native Tab enters the host's own checkboxes and block controls. Start beyond them. */
	function focusAfterEditor(): boolean {
		if (!container) return false;
		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
		walker.currentNode = container;
		while (!walker.nextSibling()) {
			if (!walker.parentNode()) return false;
		}
		do {
			const target = walker.currentNode;
			if (
				!(target instanceof HTMLElement) ||
				target.tabIndex < 0 ||
				target.matches(':disabled, input[type="hidden"]') ||
				target.closest('[hidden], [inert]')
			) {
				continue;
			}
			// A control hidden by CSS cannot take focus. Continue to the next one.
			target.focus();
			if (document.activeElement === target) return true;
		} while (walker.nextNode());
		return false;
	}

	function indentLine(index: number, delta: number): { changed: boolean; offsetDelta: number } {
		const line = lines[index];
		if (!line) return { changed: false, offsetDelta: 0 };
		if (line.isCheck) {
			const next = Math.max(0, Math.min(MAX_TASK_INDENT, line.indent + delta));
			if (next === line.indent || (next > 0 && !canIndentTask(index))) {
				return { changed: false, offsetDelta: 0 };
			}
			line.indent = next;
			return { changed: true, offsetDelta: 0 };
		}
		if (line.isBullet) {
			const previousIndent = line.indent;
			line.indent = Math.max(0, Math.min(MAX_LIST_INDENT, line.indent + delta));
			return { changed: line.indent !== previousIndent, offsetDelta: 0 };
		}
		// Spaces in front of a photo's marker would make it text.
		if (isPhotoMarkerLine(line.text)) return { changed: false, offsetDelta: 0 };
		const indented = adjustTextIndent(line.text, delta);
		if (indented.offsetDelta === 0 && indented.text === line.text) {
			return { changed: false, offsetDelta: 0 };
		}
		line.text = indented.text;
		return { changed: true, offsetDelta: indented.offsetDelta };
	}

	function indentRange(range: EditorRange, delta: number) {
		const reversed = selectionIsReversed();
		const startLine = range.start.line;
		const endLine = range.end.line;
		const startOffset = range.start.offset;
		const endOffset = range.end.offset;
		const selection = window.getSelection();

		let changed = false;
		let startDelta = 0;
		let endDelta = 0;
		for (let index = startLine; index <= endLine; index++) {
			// A fence or a table row owns block syntax: nothing to indent.
			const block = markdownBlockAt(index);
			if (block?.type === 'table' || (block?.type === 'code' && isCodeFenceLine(block, index))) {
				continue;
			}
			const result = indentLine(index, delta);
			if (index === startLine) startDelta = result.offsetDelta;
			if (index === endLine) endDelta = result.offsetDelta;
			if (result.changed) changed = true;
		}
		if (!changed) return;
		// Drop the native range before the DOM rewrite. Updating text nodes while
		// they are still selected makes contenteditable treat the indent as a delete.
		selection?.removeAllRanges();
		applyingEdit = true;
		try {
			syncBody();
			const restoreStart = !range.collapsed && startOffset === 0 ? 0 : startOffset + startDelta;
			selectAt(startLine, restoreStart, endLine, endOffset + endDelta, reversed);
		} finally {
			applyingEdit = false;
		}
	}

	/**
	 * Enter over whole rows right above a table or code block leaves one empty row in their
	 * place. With the rows gone the block would stand under the caret, and Enter there writes
	 * into the block.
	 */
	function breakWholeRows(range: EditorRange): boolean {
		let { start, end } = range;
		// A table taken whole, from its first cell to its last, is whole rows too.
		const rows = lines.map((line) => line.text);
		const takesTable = (line: number) => {
			const span = tableSpanAt(line);
			return (
				!!span &&
				coversTable(range, { type: 'table', lineIndex: span.start, end: span.end }, rows) &&
				span
			);
		};
		const first = takesTable(start.line);
		if (first && start.line === first.start) start = { line: start.line, offset: 0 };
		const last = takesTable(end.line);
		if (last && end.line >= (last.end - 1 > last.start + 1 ? last.end - 1 : last.start)) {
			end = { line: last.end - 1, offset: rows[last.end - 1].length };
		}
		const wholeRows = start.offset === 0 && end.offset === rows[end.line].length;
		const below = markdownBlockAt(end.line + 1);
		if (!wholeRows || below?.lineIndex !== end.line + 1) return false;
		if (splitPieces({ start, end })) return false;
		const removed = lines.splice(start.line, end.line - start.line + 1, newLine());
		if (removed.some((line) => line.id === draftTaskId)) draftTaskId = null;
		syncBody();
		const caret = drawnPoint({ line: start.line + 1, offset: 0 });
		focusAt(caret.line, caret.offset, lines[caret.line].id);
		return true;
	}

	function handleEnter(range: EditorRange) {
		let index = range.start.line;
		let offset = range.start.offset;
		if (!range.collapsed) {
			if (breakWholeRows(range)) return;
			const inTable = markdownBlockAt(range.start.line)?.type === 'table';
			const caret = replaceSelectedRange(range, '', true);
			// With the selection gone this is Enter at a caret: in a table it adds a row, and splits none.
			// Outside one, a row the removal leaves looking like a table header is still only text.
			if (inTable && handleTableEnter({ start: caret, end: caret, collapsed: true })) return;
			index = caret.line;
			offset = caret.offset;
		} else {
			offset = photoEdge(range.start).offset;
		}
		const line = lines[index];
		if (!line) return;

		if (line.isCheck && line.text.trim() === '') {
			if (line.indent === 0) {
				const replacement = newLine();
				lines.splice(index, 1, replacement);
				if (line.id === draftTaskId) draftTaskId = null;
				syncBody();
				focusAt(index, 0, replacement.id);
				return;
			}
			// Leaving a sub-list: the task moves below its later siblings, which keep their parent.
			line.indent = 0;
			let end = index + 1;
			while (end < lines.length && lines[end].isCheck && lines[end].indent > 0) end++;
			if (end > index + 1) {
				lines.splice(index, 1);
				lines.splice(end - 1, 0, line);
			}
			syncBody();
			focusAt(end - 1, 0, line.id);
			return;
		}
		if (line.isBullet && line.text.trim() === '') {
			if (line.indent === 0) {
				const replacement = newLine();
				lines.splice(index, 1, replacement);
				syncBody();
				focusAt(index, 0, replacement.id);
				return;
			}
			line.indent -= 1;
			syncBody();
			focusAt(index, 0, line.id);
			return;
		}

		const after = line.text.slice(offset);
		// A selection down to a photo's row brings its marker up here. It goes below again, as a chip.
		const photoBelow = isPhotoMarkerLine(after);
		if (line.isCheck && offset === 0 && line.text.length > 0 && !photoBelow) {
			// Enter before a task's text opens an empty task above it. The task keeps
			// its text, its checkmark and its sub-tasks.
			lines.splice(index, 0, newLine('', true, false, line.indent));
			syncBody();
			focusAt(index + 1, 0, line.id);
			return;
		}

		const before = line.text.slice(0, offset);
		line.text = before;
		// A parent's next task opens its sub-list, so its sub-tasks keep their parent.
		const opensSubList =
			line.isCheck &&
			line.indent === 0 &&
			!!lines[index + 1]?.isCheck &&
			lines[index + 1].indent > 0;
		const next = photoBelow
			? newLine(after)
			: newLine(
					after,
					line.isCheck,
					false,
					opensSubList ? 1 : line.isCheck || line.isBullet ? line.indent : 0,
					line.isBullet
				);
		lines.splice(index + 1, 0, next);
		if (line.isCheck && !after.trim()) draftTaskId = next.id;
		syncBody();
		finishRowEdit({ line: index + 1, offset: 0 });
	}

	function handleBackspace(range: EditorRange) {
		if (!range.collapsed || range.start.offset !== 0) return false;
		const index = range.start.line;
		const line = lines[index];
		if (index === 0) {
			if (!line.isCheck && !line.isBullet) return false;
			if (line.indent > 0 && line.text.trim() !== '') {
				line.indent -= 1;
				syncBody();
				focusAt(0, 0, line.id);
				return true;
			}
			const replacement = newLine(line.text);
			lines.splice(0, 1, replacement);
			if (line.id === draftTaskId) draftTaskId = null;
			syncBody();
			focusAt(0, 0, replacement.id);
			return true;
		}
		if (line.isCheck && line.text.trim() === '') {
			// The caret lands on the row just above, as it would in any text.
			lines.splice(index, 1);
			if (line.id === draftTaskId) draftTaskId = null;
			syncBody();
			focusRowEnd(index - 1);
			return true;
		}
		if (line.isBullet && line.text.trim() === '') {
			const replacement = newLine();
			lines.splice(index, 1, replacement);
			if (lines.length === 0) lines.push(newLine());
			syncBody();
			focusAt(Math.min(index, lines.length - 1), 0, lines[Math.min(index, lines.length - 1)].id);
			return true;
		}
		if (line.isBullet && line.indent > 0) {
			line.indent -= 1;
			syncBody();
			focusAt(index, 0, line.id);
			return true;
		}
		if (line.isCheck && line.indent > 0) {
			line.indent = 0;
			syncBody();
			focusAt(index, 0, line.id);
			return true;
		}
		if (codeFenceBetween(index - 1, index)) {
			const previous = lines[index - 1];
			if (blankRow(line)) {
				lines.splice(index, 1);
				syncBody();
				focusRowEnd(index - 1);
				return true;
			}
			if (blankRow(previous)) {
				lines.splice(index - 1, 1);
				syncBody();
				focusAt(index - 1, 0, line.id);
				return true;
			}
			focusRowEnd(index - 1);
			return true;
		}
		const above = markdownBlockAt(index - 1);
		if (above?.type === 'table' && markdownBlockAt(index) !== above) {
			// Text does not join a table's last row across its pipes. An empty row below one goes.
			if (!line.text) {
				lines.splice(index, 1);
				syncBody();
			}
			focusRowEnd(index - 1);
			return true;
		}
		const previous = lines[index - 1];
		if (keepsPhotoApart(previous, line)) {
			focusRowEnd(index - 1);
			return true;
		}
		if (blankRow(previous) && (line.isCheck || line.isBullet)) {
			lines.splice(index - 1, 1);
			syncBody();
			focusAt(index - 1, 0, line.id);
			return true;
		}
		const join = previous.text.length;
		previous.text += line.text;
		lines.splice(index, 1);
		syncBody();
		finishRowEdit({ line: index - 1, offset: join });
		return true;
	}

	/** The keys that go to the start or end of the note: Cmd+Up / Down on Apple, Ctrl+Home / End elsewhere. */
	function documentEdgeKey(event: KeyboardEvent): 'start' | 'end' | null {
		if (event.altKey) return null;
		const [start, end] = applePlatform ? ['ArrowUp', 'ArrowDown'] : ['Home', 'End'];
		const modifier = applePlatform
			? event.metaKey && !event.ctrlKey
			: event.ctrlKey && !event.metaKey;
		if (!modifier) return null;
		return event.key === start ? 'start' : event.key === end ? 'end' : null;
	}

	function handleKeydown(event: KeyboardEvent) {
		// Enter and Space activate the focused control even when the editor retains a selection.
		if (event.target instanceof HTMLButtonElement || event.target instanceof HTMLInputElement)
			return;
		keyOnCaret = window.getSelection()?.isCollapsed ?? false;
		cancelCaretLock();
		const primaryModifier = event.ctrlKey || event.metaKey;
		if (/^(Arrow|Home$|End$|Page|Tab$)/.test(event.key)) lastTyping = null;
		if (composing || event.isComposing || (event.key === 'Enter' && composingKey(event))) return;
		const cursorShortcut = multiCursorShortcut(event, applePlatform);
		if (cursorShortcut) {
			event.preventDefault();
			if (cursorShortcut === 'addNext') addNextOccurrence();
			else selectAllOccurrences();
			return;
		}
		if (extraCursors.length > 0) {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				clearExtraCursors();
				return;
			}
			// beforeinput deletes at every cursor; the row-start Backspace below would only act on one.
			if (event.key === 'Backspace' || event.key === 'Delete') return;
			if (
				/^(Arrow|Home$|End$|Page)/.test(event.key) ||
				event.key === 'Enter' ||
				event.key === 'Tab'
			) {
				clearExtraCursors();
			}
		}
		const shortcut = findShortcut(event, applePlatform);
		if (shortcut && runFindShortcut(shortcut)) {
			event.preventDefault();
			return;
		}
		if (event.key === 'Escape' && findOpen) {
			event.preventDefault();
			event.stopPropagation();
			closeFind(false);
			return;
		}
		if (primaryModifier && !event.altKey && shortcutLetter(event) === 'z') {
			event.preventDefault();
			if (event.shiftKey) redo();
			else undo();
			return;
		}
		if (event.ctrlKey && !event.altKey && !event.shiftKey && shortcutLetter(event) === 'y') {
			event.preventDefault();
			redo();
			return;
		}
		if (event.key === 'Tab' && !event.altKey && !event.metaKey) {
			const range = editorRange(true);
			if (!range) {
				event.preventDefault();
				return;
			}
			const { line, offset } = range.start;
			const row = lines[line];
			if (!event.ctrlKey && range.collapsed && !markdownBlockAt(line)) {
				if (
					event.shiftKey &&
					line === 0 &&
					offset === 0 &&
					!row.indent &&
					(row.isCheck || row.isBullet || !/^[ \t]/.test(row.text))
				) {
					return;
				}
				if (
					!event.shiftKey &&
					line === lines.length - 1 &&
					offset === row.text.length &&
					!canNestRow(line)
				) {
					if (focusAfterEditor()) event.preventDefault();
					return;
				}
			}
			event.preventDefault();
			editAt(range, () => {
				if (moveTableCell(range, event.shiftKey ? -1 : 1)) return;
				indentRange(range, event.shiftKey || event.ctrlKey ? -1 : 1);
			});
			return;
		}
		const range = editorRange();
		if (!range) return;
		const documentEdge = documentEdgeKey(event);
		if (documentEdge) {
			// A chunk of rows that was never on screen has no layout, and the browser would stop
			// at its first row. The caret is placed in the model instead.
			event.preventDefault();
			const last = lines.length - 1;
			const edge =
				documentEdge === 'start'
					? drawnPoint({ line: 0, offset: 0 }, 1)
					: drawnPoint({ line: last, offset: lines[last].text.length }, -1);
			const anchor = event.shiftKey ? (selectionEnds()?.anchor ?? range.start) : edge;
			selectAt(anchor.line, anchor.offset, edge.line, edge.offset);
			return;
		}
		if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !primaryModifier) {
			const direction = event.key === 'ArrowLeft' ? 'left' : 'right';
			if (!event.altKey) {
				const alter = event.shiftKey ? 'extend' : 'move';
				// A plain arrow on a selection moves nowhere: it puts the caret at that end of it.
				// WebKit can hold a selection of nothing between two nodes, so the ends are compared as points.
				const ends = selectionEnds();
				const dropped = !event.shiftKey && !!ends && comparePoints(ends.anchor, ends.focus) !== 0;
				const selection = window.getSelection();
				const from =
					event.shiftKey && direction === 'left' && selection?.focusNode
						? { node: selection.focusNode, offset: selection.focusOffset }
						: null;
				// Leave the browser's intermediate checkbox stops intact until the
				// arrow handler has decided which direction to cross them in.
				pendingHorizontalMoves++;
				setTimeout(() => {
					pendingHorizontalMoves--;
					if (from && extendOverCheckbox(from)) return;
					if (ends && !dropped) passEmptyRow(alter, direction, ends.focus);
					passCheckboxStops(alter, direction, dropped);
				});
			} else if (applePlatform && !event.shiftKey && moveWordOutOfRow(direction)) {
				event.preventDefault();
				return;
			}
		}
		if ((event.key === 'Home' || event.key === 'End') && !event.altKey && !primaryModifier) {
			event.preventDefault();
			const ends = selectionEnds() ?? { anchor: range.start, focus: range.start };
			const { anchor, focus } = ends;
			const cells = tableSpanAt(focus.line) ? markdownTableCellRanges(lines[focus.line].text) : [];
			let offset: number;
			if (cells.length > 0) offset = event.key === 'Home' ? cells[0].start : cells.at(-1)!.end;
			else offset = event.key === 'Home' ? homeOffset(focus) : endOffset(focus);
			if (
				event.key === 'End' &&
				cells.length === 0 &&
				moveToWrapEnd(event.shiftKey ? 'extend' : 'move', { line: focus.line, offset })
			)
				return;
			if (event.shiftKey) selectAt(anchor.line, anchor.offset, focus.line, offset);
			else selectAt(focus.line, offset);
			return;
		}
		if (
			(event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
			!event.altKey &&
			!event.shiftKey &&
			!primaryModifier
		) {
			const direction = event.key === 'ArrowUp' ? -1 : 1;
			// As in VS Code, a vertical arrow moves one visual line and keeps the caret's
			// horizontal position across a run of presses.
			if (
				moveWithinRow(range, direction) ||
				moveTableRow(range, direction) ||
				moveCodeRow(range, direction) ||
				movePlainRow(range, direction)
			) {
				event.preventDefault();
				const placed = editorRange();
				if (placed?.collapsed) lockCaret(placed.start.line, placed.start.offset);
				return;
			}
		}
		if (event.key === 'Enter' || event.key === 'NumpadEnter') {
			event.preventDefault();
			rememberEdit(range);
			lastTyping = null;
			if (primaryModifier && (exitCode(range) || exitTable(range))) return;
			if (handleTableEnter(range)) return;
			handleEnter(range);
			return;
		}
		if (
			event.key === 'Backspace' &&
			range.collapsed &&
			!holdsNothingDrawn(range) &&
			range.start.offset === 0 &&
			(range.start.line > 0 || lines[0]?.isCheck || lines[0]?.isBullet)
		) {
			editAt(range, () => {
				if (handleBackspace(range)) event.preventDefault();
			});
		}
	}

	function changeDraftLevel(event: MouseEvent, index: number) {
		event.preventDefault();
		event.stopPropagation();
		if (lines[index]?.id !== levelArrowId) return;
		cancelCaretLock();
		const point = { line: index, offset: 0 };
		const range = { start: point, end: point, collapsed: true };
		rememberEdit(range);
		lastTyping = null;
		indentRange(range, lines[index].indent ? -1 : 1);
	}

	function discardEmptyDraft() {
		if (draftTaskId === null) return;
		const index = lines.findIndex((line) => line.id === draftTaskId);
		if (index < 0 || lines[index].text.trim()) {
			draftTaskId = null;
			return;
		}
		lines.splice(index, 1);
		if (lines.length === 0) lines.push(newLine());
		draftTaskId = null;
		moveLastSelection((point) => {
			if (point.line < index) return point;
			if (point.line > index) return { ...point, line: point.line - 1 };
			const line = Math.max(0, index - 1);
			return { line, offset: index > 0 ? lines[line].text.length : 0 };
		});
		syncBody();
	}

	// Blurring on mousedown must not move the button out from under the pointer.
	// The draft is already omitted from savedLines, so only layout needs to wait.
	let press: { id: number; pendingBlur: boolean } | null = null;
	let blurTimer: ReturnType<typeof setTimeout> | undefined;

	function settleBlur() {
		if (!container) return;
		if (press) {
			press.pendingBlur = true;
			return;
		}
		discardEmptyDraft();
		formatSettledTables(false);
		focusedTaskId = null;
	}

	function endPress(pointer?: PointerEvent) {
		if (!press || (pointer && pointer.pointerId !== press.id)) return;
		const { pendingBlur } = press;
		press = null;
		if (!pendingBlur) return;
		const finish = () => {
			if (!container?.contains(document.activeElement)) settleBlur();
		};
		// Only a normal release has a click that still needs to land.
		if (pointer?.type === 'pointerup') blurTimer = setTimeout(finish);
		else finish();
	}

	/**
	 * What was selected while the body last had focus. Rows that change after that move it with
	 * them, so that writing goes on in the text it was in.
	 */
	let lastSelection: { anchor: EditorPoint; focus: EditorPoint } | null = null;

	function moveLastSelection(move: (point: EditorPoint) => EditorPoint) {
		if (!lastSelection) return;
		lastSelection = { anchor: move(lastSelection.anchor), focus: move(lastSelection.focus) };
	}

	/**
	 * Focus comes back by script as a popup or the command palette closes. A field in there
	 * took the document's selection, and the browser would put the caret at the very start:
	 * it belongs where the writer left it. A press in the body places its own caret; one
	 * beside a popup only closes that.
	 */
	function handleEditorFocus() {
		if (!lastSelection || pointerGesture !== null) return;
		const now = selectionEnds();
		if (
			now &&
			comparePoints(now.anchor, lastSelection.anchor) === 0 &&
			comparePoints(now.focus, lastSelection.focus) === 0
		)
			return;
		const anchor = caretNode(lastSelection.anchor.line, lastSelection.anchor.offset);
		const focus = caretNode(lastSelection.focus.line, lastSelection.focus.offset);
		if (!anchor || !focus) return;
		window.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
		// As in selectAt: WebKit answers a moved caret with a focus of its own, which pans.
		container?.focus({ preventScroll: true });
	}

	function handleEditorBlur(event: FocusEvent) {
		cancelCaretLock();
		if (event.relatedTarget instanceof Node && container?.contains(event.relatedTarget)) return;
		// The last key's own selectionchange can still be on its way.
		lastSelection = selectionEnds() ?? lastSelection;
		// WebKit may omit compositionend. Adopt its text before testing an empty draft.
		finishInput();
		settleBlur();
	}

	/**
	 * The body's own hint: only while the body is one plain row with nothing in it.
	 * A lone bullet or task row has text a person already chose to write.
	 */
	const bodyHint = $derived(
		lines.length === 1 && !lines[0].text && !lines[0].isBullet && !lines[0].isCheck && placeholder
			? placeholder
			: undefined
	);

	type EditorItem =
		| { kind: 'chunk'; key: string; start: number; lines: Line[] }
		| { kind: 'block'; key: string; block: EditorMarkdownBlock };

	// Plain rows stay in offscreen-skipping chunks. Tables and code sit outside
	// those chunks so iOS WebKit does not crash on overflow + content-visibility.
	const editorItems = $derived.by(() => {
		const items: EditorItem[] = [];
		let segmentStart: number | null = null;
		let chunkIndex = 0;
		const flush = (segmentEnd: number) => {
			if (segmentStart === null) return;
			for (let start = segmentStart; start < segmentEnd; start += CHUNK_SIZE) {
				const chunkLines = lines.slice(start, Math.min(segmentEnd, start + CHUNK_SIZE));
				items.push({
					kind: 'chunk',
					key: `c${chunkIndex++}`,
					start,
					lines: chunkLines
				});
			}
			segmentStart = null;
		};
		for (let index = 0; index < lines.length; index++) {
			const block = markdownBlockAt(index);
			if (block && block.lineIndex === index) {
				flush(index);
				items.push({ kind: 'block', key: `b${block.startLineId}`, block });
				index = block.end - 1;
				continue;
			}
			if (block) continue;
			if (segmentStart === null) segmentStart = index;
		}
		flush(lines.length);
		return items;
	});

	const editor = noteBody({ mode: 'editor' });
</script>

{#snippet inlineEditorContent(text: string)}
	{@const tokens = parseInlineMarkdown(text)}
	{#each tokens as token, tokenIndex (tokenIndex)}
		{#if token.kind === 'text' && token.styles.length === 0}
			{token.text}
		{:else}
			<span
				class={[
					markdownTokenClass(token, uiStore.rawMarkdown),
					token.kind === 'text' &&
						token.photo !== undefined &&
						!(hasPhoto?.(token.photo) ?? true) &&
						'markdown-token-photo-missing'
				]}
				data-markdown-token={token.kind === 'marker' ? token.marker : token.styles.join(' ')}
				data-photo={token.kind === 'text' ? token.photo : undefined}
			>
				{token.text}
			</span>
		{/if}
	{/each}
{/snippet}

{#snippet codeEditorContent(tokens: CodeToken[])}
	{#each tokens as token, tokenIndex (tokenIndex)}<span
			class={token.kind === 'plain' ? undefined : `markdown-code-token-${token.kind}`}
		>
			{token.text}
		</span>{/each}
{/snippet}

{#snippet tableEditorContent(text: string, block: EditorTableBlock, header: boolean)}
	{@const tableTokens = tokenizeMarkdownTableRow(text)}
	{@const lastCellIndex = tableTokens.filter((token) => token.kind === 'cell').length - 1}
	{#each tableTokens as token, tokenIndex (tokenIndex)}
		{#if token.kind === 'marker'}
			<span class="markdown-editor-table-marker markdown-token-marker-hidden">{token.text}</span>
		{:else}
			<span
				class="markdown-editor-table-cell"
				class:markdown-editor-table-header-cell={header}
				class:markdown-table-last-cell={token.columnIndex === lastCellIndex}
				style={`text-align: ${block.alignments[token.columnIndex] ?? 'left'};`}
				data-markdown-table-cell={token.columnIndex}
				data-caret-holder={token.text ? undefined : ''}
			>
				{#each cellTextParts(token.text) as part, partIndex (partIndex)}
					{#if part.hidden}
						<span class="markdown-token-marker-hidden">{part.text}</span>
					{:else if part.text.length === 0}
						{CARET_HOLDER}
					{:else}
						{@render inlineEditorContent(part.text)}
					{/if}
				{/each}
			</span>
		{/if}
	{/each}
{/snippet}

{#snippet editorLine(line: Line, index: number, block: EditorMarkdownBlock | null)}
	{@const check = checklist({ checked: line.checked, indented: line.indent > 0 })}
	{@const tableBlock = block?.type === 'table' ? block : null}
	{@const codeBlock = block?.type === 'code' ? block : null}
	{@const tableSeparator = tableBlock !== null && index === tableBlock.lineIndex + 1}
	{@const codeFence = codeBlock !== null && isCodeFenceLine(codeBlock, index)}
	<div
		data-editor-line={index}
		data-line-id={line.id}
		data-task-row={line.isCheck ? '' : undefined}
		data-bullet-row={line.isBullet ? '' : undefined}
		data-focus-group={line.id === focusedRootId ? '' : undefined}
		data-markdown-table-row={tableBlock ? '' : undefined}
		data-markdown-table-separator={tableSeparator ? '' : undefined}
		data-markdown-code-line={codeBlock && !codeFence ? '' : undefined}
		data-markdown-code-fence={codeFence ? '' : undefined}
		class={editor.row}
		style={tableSeparator
			? 'display:none'
			: line.indent
				? `padding-left:${line.indent * (line.isCheck ? 1.625 : 1.25)}rem`
				: undefined}
	>
		<span aria-hidden="true" class={editor.selectionBreak}></span>
		{#if line.id === levelArrowId}
			<button
				type="button"
				contenteditable="false"
				data-task-level
				aria-label={line.indent ? 'Make top-level task' : 'Make sub-task'}
				class={[
					checklist({ indented: line.indent > 0, arrow: line.indent ? 'out' : 'in' }).root,
					editor.check
				]}
				{@attach pressOnTouchRelease}
				onpointerdown={keepEditorFocus}
				onclick={(event) => changeDraftLevel(event, index)}
			></button>
		{:else if line.isCheck}
			<!-- A form control holds no caret position, so a point over the box is the row's start. -->
			<input
				type="checkbox"
				contenteditable="false"
				data-checklist-toggle
				disabled={readOnly}
				checked={line.checked}
				class={[check.root, editor.check]}
				onpointerdown={keepEditorFocus}
				onpointerup={(event) => toggleCheckOnRelease(line.id, event)}
				ontouchend={(event) => event.cancelable && event.preventDefault()}
				onmousedown={keepSnappedTapUnfocused}
				onclick={(event) => toggleCheck(line.id, event)}
				aria-label={line.indent > 0 ? 'Toggle sub-task' : 'Toggle item'}
			/>
		{:else if line.isBullet}
			<span contenteditable="false" class={editor.bullet} aria-hidden="true">•</span>
		{/if}
		{#key line.rev}
			{#if tableBlock && !tableSeparator}
				<span
					data-line-text
					data-checked={line.checked ? '' : undefined}
					class={[
						markdownStyles,
						'markdown-inline-content',
						'markdown-editor-table-line',
						css({ minH: '1lh' }),
						noteBody({ mode: 'editor', checked: line.checked, indented: line.indent > 0 }).line
					]}
				>
					{@render tableEditorContent(line.text, tableBlock, index === tableBlock.lineIndex)}
				</span>
			{:else if codeBlock && codeFence}
				{@const fence = splitCodeFence(line.text)}
				<span
					data-line-text
					spellcheck="false"
					class={['markdown-inline-content', 'markdown-editor-code-line', css({ minH: '1lh' })]}
				>
					<span
						class="markdown-token markdown-token-marker markdown-token-marker-code"
						data-markdown-token="code"
					>
						{fence.marker}
					</span>{#if fence.info}<span class="markdown-code-fence-info">{fence.info}</span>{/if}
				</span>
			{:else if codeBlock && !codeFence}
				{@const codeTokens = codeBlock.tokenRows[index - codeBlock.lineIndex - 1] ?? null}
				<span
					data-line-text
					data-caret-holder={line.text ? undefined : ''}
					spellcheck="false"
					class={['markdown-inline-content', 'markdown-editor-code-line', css({ minH: '1lh' })]}
				>
					<!-- Plain code rows carry a single plain token. Writing their text
					straight in, as plain rows do, spares a block per token on every such row. -->
					{#if !line.text || !codeTokens || codeTokens.length === 0}
						{CARET_HOLDER}
					{:else if codeTokens.length === 1 && codeTokens[0].kind === 'plain'}
						{line.text}
					{:else}
						{@render codeEditorContent(codeTokens)}
					{/if}
				</span>
			{:else if !line.text || (!/[*_~`#]/.test(line.text) && !line.text.startsWith('!['))}
				<span
					data-line-text
					data-caret-holder={line.text ? undefined : ''}
					data-checked={line.checked ? '' : undefined}
					data-placeholder={bodyHint}
					class={[
						markdownStyles,
						'markdown-inline-content',
						uiStore.rawMarkdown && 'markdown-raw',
						css({ minH: '1lh' }),
						noteBody({ mode: 'editor', checked: line.checked, indented: line.indent > 0 }).line
					]}
				>
					{line.text || CARET_HOLDER}
				</span>
			{:else}
				{@const inlineTokens = parseInlineMarkdown(line.text)}
				{#if inlineTokens.length === 1 && inlineTokens[0].kind === 'text' && inlineTokens[0].styles.length === 0}
					<span
						data-line-text
						data-checked={line.checked ? '' : undefined}
						class={[
							markdownStyles,
							'markdown-inline-content',
							uiStore.rawMarkdown && 'markdown-raw',
							css({ minH: '1lh' }),
							noteBody({ mode: 'editor', checked: line.checked, indented: line.indent > 0 }).line
						]}
					>
						{line.text}
					</span>
				{:else}
					<span
						data-line-text
						data-checked={line.checked ? '' : undefined}
						class={[
							markdownStyles,
							'markdown-inline-content',
							css({ minH: '1lh' }),
							noteBody({ mode: 'editor', checked: line.checked, indented: line.indent > 0 }).line
						]}
					>
						{@render inlineEditorContent(line.text)}
					</span>
				{/if}
			{/if}
		{/key}
	</div>
{/snippet}

<svelte:document
	onselectionchange={handleSelectionChange}
	onscrollcapture={extraCursors.length > 0 ? () => paintCursors() : undefined}
/>
<svelte:window
	onkeyupcapture={() => (keyOnCaret = false)}
	onpointerdowncapture={(event) => {
		checklistPointerId = null;
		if (event.isPrimary && event.button === 0 && !event.ctrlKey) {
			press = { id: event.pointerId, pendingBlur: false };
		}
	}}
	onpointerupcapture={endPress}
	onpointercancelcapture={(event) => {
		endPress(event);
		cancelPointer(event);
	}}
	oncontextmenucapture={() => endPress()}
	ondragendcapture={() => endPress()}
	onblur={() => endPress()}
	onpointerup={(event) => {
		finishPointer(event);
		releasePointerGesture(event);
	}}
	onpointercancel={(event) => {
		releasePointerGesture(event);
	}}
/>

{#if findOpen}
	<EditorFindBar
		bind:query={findQuery}
		bind:replacement={findReplacement}
		bind:caseSensitive={findCaseSensitive}
		bind:replaceOpen={findReplaceOpen}
		bind:findField
		bind:replaceField
		total={findResults.length}
		current={findIndex}
		onquery={searchFromOrigin}
		onshortcut={runFindShortcut}
		onreplace={replaceCurrentMatch}
		onclose={() => closeFind(true)}
	/>
{/if}

<div
	bind:this={container}
	contenteditable={readOnly ? 'false' : 'plaintext-only'}
	data-body-editor
	role="textbox"
	tabindex="0"
	aria-readonly={readOnly}
	aria-multiline="true"
	aria-label="Note body"
	aria-placeholder={bodyHint}
	spellcheck={!readOnly}
	class={[
		editor.container,
		markdownStyles,
		editorFindStyles.highlights,
		multiCursorStyles.look,
		uiStore.rawMarkdown && 'markdown-raw'
	]}
	onbeforeinput={readOnly ? undefined : handleBeforeInput}
	oninput={readOnly ? undefined : handleInput}
	oncopy={handleCopy}
	oncut={readOnly ? undefined : handleCut}
	onpaste={readOnly ? undefined : handlePaste}
	ondragstart={readOnly ? undefined : handleDragStart}
	ondragend={() => (draggingText = false)}
	ondrop={readOnly ? undefined : handleDrop}
	onkeydown={readOnly ? undefined : handleKeydown}
	onpointerdown={beginPointerGesture}
	ontouchstart={beginTaskSwipe}
	ontouchmove={trackTaskSwipe}
	ontouchend={finishTaskSwipe}
	ontouchcancel={() => (swipe = null)}
	onclick={readOnly ? undefined : handleEditorClick}
	oncompositionstart={readOnly ? undefined : handleCompositionStart}
	oncompositionend={readOnly ? undefined : handleCompositionEnd}
	onfocus={handleEditorFocus}
	onblur={handleEditorBlur}
	onfocusout={(event) => {
		if (event.target !== container) handleEditorBlur(event);
	}}
>
	{#each editorItems as item (item.key)}
		{#if item.kind === 'chunk'}
			<div data-editor-chunk class={editor.chunk}>
				{#each item.lines as line, offset (line.id)}
					{@render editorLine(line, item.start + offset, null)}
				{/each}
			</div>
		{:else}
			{@const block = item.block}
			<div
				class="markdown-block-shell"
				data-markdown-block-line={block.lineIndex}
				data-markdown-editor-table={block.type === 'table' ? '' : undefined}
				data-markdown-editor-code-block={block.type === 'code' ? '' : undefined}
			>
				<MarkdownCopyButton
					text={() => markdownBlockCopyText(block)}
					label={block.type === 'table' ? 'table' : 'code'}
				/>
				<div
					class="markdown-block-scroll"
					class:note-scrollbar-hidden={block.type !== 'table'}
					class:markdown-editor-table-scroll={block.type === 'table'}
					class:markdown-editor-code-block={block.type === 'code'}
					use:tableScroll={block.type === 'table'}
				>
					{#if block.type === 'table'}
						<div class="markdown-editor-table">
							{#each lines.slice(block.lineIndex, block.end) as blockLine, blockLineOffset (blockLine.id)}
								{@render editorLine(blockLine, block.lineIndex + blockLineOffset, block)}
							{/each}
						</div>
					{:else}
						{#each lines.slice(block.lineIndex, block.end) as blockLine, blockLineOffset (blockLine.id)}
							{@render editorLine(blockLine, block.lineIndex + blockLineOffset, block)}
						{/each}
					{/if}
				</div>
			</div>
		{/if}
	{/each}
</div>

{#if extraCursors.length > 0}
	<div
		bind:this={cursorLayer}
		class={multiCursorStyles.layer}
		aria-hidden="true"
		data-extra-cursors
	>
		<!-- Keyed by the cursor change that placed it, so a scroll or resize only moves
		     a caret while a cursor move or an edit draws it afresh, blink restarted. -->
		{#each cursorMarks as mark (mark.key)}
			<span
				class={multiCursorStyles.caret}
				style:left="{mark.left}px"
				style:top="{mark.top}px"
				style:height="{mark.height}px"
			></span>
		{/each}
	</div>
{/if}
