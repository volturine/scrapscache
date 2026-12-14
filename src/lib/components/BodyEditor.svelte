<script lang="ts">
	import { flushSync, onMount, tick } from 'svelte';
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
		highlightCodeLine,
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
	import { joinWrappedHttpUrls } from '#lib/linkPreview.js';
	import { isPhotoMarkerLine } from '#lib/photoMarker.js';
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

	function parseBodyToLines(raw: string): Line[] {
		return rowsFromText(joinWrappedHttpUrls(raw));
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

	function rowsFromText(text: string): Line[] {
		if (!text) return [newLine()];
		const parts = text.split('\n');
		const code = codeRows(parts);
		return parts.map((line, index) => {
			if (code.has(index)) return newLine(line);
			const check = parseCheckLine(line);
			if (check) return newLine(check.text, true, check.checked, check.indent);
			const bullet = parseBulletLine(line);
			if (bullet) return newLine(bullet.text, false, false, bullet.indent, true);
			return newLine(line, false);
		});
	}

	function serializeLines(rows: Line[]): string {
		return rows
			.map((line) =>
				line.isCheck
					? formatCheckLine(line.indent, line.checked, line.text)
					: line.isBullet
						? formatBulletLine(line.indent, line.text)
						: line.text
			)
			.join('\n');
	}

	let lines = $state<Line[]>(parseBodyToLines(body));
	/** A table or code block with the row index just past its last row. */
	type EditorMarkdownBlock = EditorMarkdownBlockInfo & {
		startLineId: number;
	};
	type EditorTableBlock = Extract<EditorMarkdownBlock, { type: 'table' }>;
	type EditorCodeBlock = Extract<EditorMarkdownBlock, { type: 'code' }>;

	/**
	 * Table and code blocks, re-parsed directly on every edit.
	 */
	const parsedMarkdownBlocks = $derived.by(() => parseEditorMarkdownBlocks(lines));
	const markdownBlocks = $derived.by<EditorMarkdownBlock[]>(() => {
		return parsedMarkdownBlocks.flatMap((block) => {
			// A fence with no code line would render as an empty shell: both markers are hidden.
			if (block.type === 'code' && !codeBlockHasBody(block.lineIndex, block.end)) return [];
			return [
				{
					...block,
					startLineId: lines[block.lineIndex]?.id ?? -1
				}
			];
		});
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
	/** Consecutive title typing shares an undo step. */
	let lastTitleTyping: { kind: 'insert' | 'delete'; at: number } | null = null;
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

	function isCodeFenceLine(block: EditorCodeBlock, index: number) {
		if (index === block.lineIndex) return true;
		if (index !== block.end - 1) return false;
		const opening = matchOpeningCodeFence(lines[block.lineIndex]?.text ?? '');
		return !!opening && isClosingCodeFence(lines[index]?.text ?? '', opening.marker);
	}

	/** A row that is in the note and never on screen: a drawn code block's fence, a table's delimiter. */
	function hiddenRow(index: number): boolean {
		const block = markdownBlockAt(index);
		if (block?.type === 'code') return isCodeFenceLine(block, index);
		return block?.type === 'table' && index === block.lineIndex + 1;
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

	function codeBlockHasBody(start: number, end: number): boolean {
		const opening = matchOpeningCodeFence(lines[start]?.text ?? '');
		if (!opening) return false;
		for (let index = start + 1; index < end; index++) {
			if (!isClosingCodeFence(lines[index]?.text ?? '', opening.marker)) return true;
		}
		return false;
	}

	/** Opener of a ``` / ``` pair that has no code line yet, or null. */
	function bareCodeOpenerIndex(index: number): number | null {
		const line = lines[index];
		if (!line || line.isCheck || line.isBullet || markdownBlockAt(index)) return null;
		const opening = matchOpeningCodeFence(line.text);
		if (opening) {
			const next = lines[index + 1];
			if (!next || isClosingCodeFence(next.text, opening.marker)) return index;
			return null;
		}
		if (index === 0) return null;
		const opener = matchOpeningCodeFence(lines[index - 1]?.text ?? '');
		if (!opener || markdownBlockAt(index - 1)) return null;
		return isClosingCodeFence(line.text, opener.marker) ? index - 1 : null;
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

		let changed = false;
		for (const block of markdownBlocks) {
			if (block.type !== 'table') continue;
			const span = tableSpanAt(block.lineIndex);
			if (!span) continue;
			if (range && range.end.line >= span.start && range.start.line < span.end) continue;
			if (formatTable(span)) changed = true;
		}
		if (!changed) return;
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
		if (focusNeighboringBlock(target, direction, goal)) return true;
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

	/** Vertical arrows keep the row edge: a row's start when moving up, its end when moving down. */
	function focusRowEdge(index: number, direction: 1 | -1) {
		focusLineAt(index, direction < 0 ? 0 : lines[index].text.length);
	}

	function focusCodeEdge(block: EditorCodeBlock, edge: 'start' | 'end', column: number): boolean {
		const body = codeBodyIndexes(block);
		if (body.length === 0) return false;
		const target = edge === 'start' ? body[0] : body[body.length - 1];
		focusLineAt(target, Math.min(Math.max(0, column), lines[target].text.length));
		return true;
	}

	function focusTableEdge(span: TableSpan, edge: 'start' | 'end'): boolean {
		let row = edge === 'start' ? span.start : span.end - 1;
		if (row === span.start + 1) row += edge === 'start' ? 1 : -1;
		if (row < span.start || row >= span.end) return false;
		const cell = markdownTableCellRanges(lines[row]?.text ?? '')[0];
		focusLineAt(row, cell?.start ?? 0);
		return true;
	}

	/** Land inside a table or code block instead of on its hidden fence or delimiter. */
	function focusNeighboringBlock(index: number, direction: 1 | -1, goal: VerticalGoal): boolean {
		const block = markdownBlockAt(index);
		if (block?.type === 'code') {
			const body = codeBodyIndexes(block);
			const target = direction > 0 ? body[0] : body[body.length - 1];
			if (target === undefined) return false;
			focusRowAtGoal(target, direction, goal);
			return true;
		}
		const table = tableSpanAt(index);
		if (table) return focusTableEdge(table, direction > 0 ? 'start' : 'end');
		const opener = bareCodeOpenerIndex(index);
		if (opener === null) return false;
		rememberEdit();
		return openCodeBlockAt(opener);
	}

	function openCodeBlockAt(index: number): boolean {
		const line = lines[index];
		const opening = line ? matchOpeningCodeFence(line.text) : null;
		if (!line || !opening || line.isCheck || line.isBullet || markdownBlockAt(index)) return false;
		const next = lines[index + 1];
		const body = newLine();
		if (next && isClosingCodeFence(next.text, opening.marker)) lines.splice(index + 1, 0, body);
		else lines.splice(index + 1, 0, body, newLine(opening.marker));
		syncBody();
		focusLineAt(index + 1, 0);
		return true;
	}

	type FenceBlock = {
		lineIndex: number;
		end: number;
		marker: string;
		openerText: string;
		closerIndex: number | null;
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
				closerIndex: hasCloser ? last : null
			});
		}
		return blocks;
	}

	/** Seal a new opening fence unless it ends the note or pairs with a lone trailing fence. */
	function sealOpeningFence(index: number, before: readonly FenceBlock[]): boolean {
		const opening = openingFenceAt(index);
		if (!opening) return false;
		const blockAfter = snapshotFenceBlocks().find((block) => block.lineIndex === index);
		if (!blockAfter || blockAfter.end === index + 1) return false;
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
		const barePair = blockBefore.closerIndex === blockBefore.lineIndex + 1;
		if (index === blockBefore.lineIndex) {
			if (!barePair) return index;
			const opening = openingFenceAt(index);
			if (!opening) {
				lines.splice(index + 1, 1);
				syncBody();
			} else if (!isClosingFenceRow(lines[index + 1], opening.marker)) {
				lines[index + 1].text = opening.marker;
				syncBody();
			}
			return index;
		}
		if (index === blockBefore.closerIndex) {
			if (isClosingFenceRow(lines[index], blockBefore.marker)) return index;
			if (!barePair) {
				lines.splice(index + 1, 0, newLine(blockBefore.marker));
				syncBody();
				return index;
			}
			lines.splice(index, 0, newLine(blockBefore.marker));
			const shifted = index + 1;
			const shiftedBefore = before
				.filter((block) => block.lineIndex > index)
				.map((block) => ({
					...block,
					lineIndex: block.lineIndex + 1,
					end: block.end + 1,
					closerIndex: block.closerIndex === null ? null : block.closerIndex + 1
				}));
			sealOpeningFence(shifted, shiftedBefore);
			syncBody();
			return shifted;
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

	function codeLanguageField(block: EditorCodeBlock): HTMLInputElement | null {
		return container?.querySelector(
			`[data-code-language="${block.lineIndex}"]`
		) as HTMLInputElement | null;
	}

	function setCodeLanguage(block: EditorCodeBlock, raw: string) {
		const line = lines[block.lineIndex];
		const opening = line ? matchOpeningCodeFence(line.text) : null;
		if (!line || !opening) return;
		const indent = line.text.match(/^[ \t]*/)?.[0] ?? '';
		const language = raw.replace(/[^\w.+#-]/g, '').slice(0, 32);
		const next = `${indent}${opening.marker}${language}`;
		if (line.text === next) return;
		line.text = next;
		syncBody();
	}

	function onCodeLanguageKeydown(event: KeyboardEvent, block: EditorCodeBlock) {
		event.stopPropagation();
		if (event.key === 'Enter' && composingKey(event)) return;
		if (event.key !== 'ArrowDown' && event.key !== 'Enter' && event.key !== 'ArrowUp') return;
		event.preventDefault();
		if (event.key === 'ArrowUp') {
			const previous = block.lineIndex - 1;
			if (previous >= 0) {
				focusLineAt(previous, lines[previous].text.length);
				return;
			}
			rememberEdit();
			const line = newLine();
			lines.splice(0, 0, line);
			syncBody();
			focusLineAt(0, 0);
			return;
		}
		const body = codeBodyIndexes(block);
		if (body.length > 0) focusLineAt(body[0], 0);
	}

	function moveCodeRow(range: EditorRange, direction: 1 | -1): boolean {
		if (!range.collapsed) return false;
		const index = range.start.line;
		const block = markdownBlockAt(index);
		if (block?.type !== 'code') return false;
		const body = codeBodyIndexes(block);
		const position = body.indexOf(index);
		if (position < 0) {
			const target = direction > 0 ? body[0] : body[body.length - 1];
			if (target === undefined) return false;
			focusRowEdge(target, direction);
			return true;
		}
		if (direction < 0 && position === 0) {
			const field = codeLanguageField(block);
			if (field) {
				field.focus();
				field.select();
				return true;
			}
		}
		const next = position + direction;
		if (next >= 0 && next < body.length) {
			focusRowAtGoal(body[next], direction, goalFor(range.start));
			return true;
		}
		const outside = direction < 0 ? block.lineIndex - 1 : block.end;
		if (outside < 0 || outside >= lines.length) {
			rememberEdit(range);
			if (direction > 0) return exitCode(range);
			lines.unshift(newLine());
			syncBody();
			focusLineAt(0, 0);
			return true;
		}
		const goal = goalFor(range.start);
		if (focusNeighboringBlock(outside, direction, goal)) return true;
		focusRowAtGoal(outside, direction, goal);
		return true;
	}

	function movePlainRow(range: EditorRange, direction: 1 | -1): boolean {
		if (!range.collapsed || markdownBlockAt(range.start.line)) return false;
		const index = range.start.line;
		const next = index + direction;
		if (next < 0 || next >= lines.length) {
			// The first line's ArrowUp goes to its start and the last line's ArrowDown to its end.
			if (moveIntoMarkdownBlock(range, direction)) return true;
			landVertical(index, direction < 0 ? 0 : lines[index].text.length, goalFor(range.start));
			return true;
		}
		if (moveIntoMarkdownBlock(range, direction)) return true;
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
		const before = offset > 0 ? characterBox(index, offset - 1) : null;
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
		const end = caretNode(index, offset + 1);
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
	 * paragraph costs one visual line, not the whole row.
	 */
	function visualLineAt(
		index: number,
		offset: number,
		from = 0,
		to = lines[index]?.text.length ?? 0
	): CaretStop[] {
		const anchor = caretStop(index, offset);
		if (!anchor) return [];
		const before: CaretStop[] = [];
		for (let cursor = offset - 1; cursor >= from; cursor--) {
			const stop = caretStop(index, cursor);
			if (!stop) continue;
			if (!sameVisualLine(anchor, stop)) break;
			before.push(stop);
		}
		const after: CaretStop[] = [];
		for (let cursor = offset + 1; cursor <= to; cursor++) {
			const stop = caretStop(index, cursor);
			if (!stop) continue;
			if (!sameVisualLine(anchor, stop)) break;
			after.push(stop);
		}
		return [...before.reverse(), anchor, ...after];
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
		return {
			lineId,
			offset: point.offset,
			x: caretRect(point.line, point.offset)?.left ?? null,
			column: point.offset
		};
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
		const { line, offset } = range.start;
		const current = visualLineAt(line, offset);
		if (current.length === 0) return false;
		// The next visual line starts past this one's edge; hidden markdown there has no box.
		let target: CaretStop[] = [];
		let edge = direction < 0 ? current[0].offset - 1 : current.at(-1)!.offset + 1;
		for (; edge >= 0 && edge <= lines[line].text.length; edge += direction) {
			target = visualLineAt(line, edge);
			if (target.length > 0) break;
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
		const lineStart = visualLineAt(point.line, point.offset)[0]?.offset ?? 0;
		if (lineStart > 0 && point.offset !== lineStart) return lineStart;
		return point.offset === firstText ? 0 : firstText;
	}

	/** End as in VS Code: the end of the visual line, then the end of the row. */
	function endOffset(point: EditorPoint): number {
		const length = lines[point.line]?.text.length ?? 0;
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
		const matches = new Highlight();
		const current = new Highlight();
		findResults.forEach((match, index) => {
			const range = matchRange(match);
			if (range) (index === findIndex ? current : matches).add(range);
		});
		CSS.highlights.set('note-find-match', matches);
		CSS.highlights.set('note-find-current', current);
		return () => {
			CSS.highlights.delete('note-find-match');
			CSS.highlights.delete('note-find-current');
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

	/** Typing, Backspace, and Delete at every cursor. False for any other input, which ends the extra cursors. */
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

	function moveIntoMarkdownBlock(range: EditorRange, direction: 1 | -1): boolean {
		if (!range.collapsed || markdownBlockAt(range.start.line)) return false;
		const index = range.start.line;
		const neighbor = index + direction;
		if (neighbor >= lines.length) {
			if (direction < 0 || bareCodeOpenerIndex(index) !== index) return false;
			rememberEdit(range);
			return openCodeBlockAt(index);
		}
		if (neighbor < 0) return false;
		return focusNeighboringBlock(neighbor, direction, goalFor(range.start));
	}

	function openCodeBlock(range: EditorRange): boolean {
		if (!range.collapsed || range.start.offset !== lines[range.start.line]?.text.length)
			return false;
		if (bareCodeOpenerIndex(range.start.line) !== range.start.line) return false;
		return openCodeBlockAt(range.start.line);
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

	function handleCodeBackspace(index: number): boolean {
		const block = markdownBlockAt(index);
		if (block?.type !== 'code') {
			if (index > 0 && codeFenceBetween(index - 1, index)) {
				const previous = markdownBlockAt(index - 1);
				const landing =
					previous?.type === 'code' ? (codeBodyIndexes(previous).at(-1) ?? index - 1) : index - 1;
				focusLineAt(landing, lines[landing]?.text.length ?? 0);
				return true;
			}
			return false;
		}
		if (isCodeFenceLine(block, index)) {
			focusCodeEdge(block, 'start', 0);
			return true;
		}
		const body = codeBodyIndexes(block);
		if (index !== body[0]) {
			if (isCodeFenceLine(block, index - 1)) return true;
			const previous = lines[index - 1];
			const join = previous.text.length;
			previous.text += lines[index].text;
			lines.splice(index, 1);
			syncBody();
			focusLineAt(index - 1, join);
			return true;
		}
		if (lines[index].text.length === 0 && body.length === 1) {
			const replacement = newLine();
			lines.splice(block.lineIndex, block.end - block.lineIndex, replacement);
			syncBody();
			focusLineAt(block.lineIndex, 0);
			return true;
		}
		if (block.lineIndex === 0) return true;
		focusLineAt(block.lineIndex - 1, lines[block.lineIndex - 1].text.length);
		return true;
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
		const line = editorRange()?.start.line;
		const inBlock = line !== undefined && markdownBlockAt(line) !== null;
		container.spellcheck = !inBlock;
		if (document.activeElement !== container) return;
		// A selection the cursors did not place, from a drag or the keyboard, ends them.
		if (extraCursors.length > 0) {
			const primary = cursorFromRange(editorRange());
			if (!primary || !primaryCursor || !sameCursor(primary, primaryCursor)) clearExtraCursors();
		}
		formatSettledTables();
		followCaret();
	}

	let lastSerializedBody = body;
	/**
	 * The body as it was loaded, and as these rows spell it. The editor writes some
	 * Markdown its own way (`- [ ]` as `[ ]`, `*` bullets as `-`), so rows that still
	 * spell the loaded body are no edit and keep its text. That holds for a URL a
	 * paste wrapped across lines: it shows joined, and is saved so with the next edit.
	 */
	// svelte-ignore state_referenced_locally
	let loaded = { body, rows: serializeLines(lines) };
	/** Every row but an empty draft task. */
	function savedLines(): Line[] {
		return lines.filter((line) => line.id !== draftTaskId || line.text.trim() !== '');
	}

	function serializedBody(): string {
		const rows = serializeLines(savedLines());
		return rows === loaded.rows ? loaded.body : rows;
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
			reconcileDom(null, 0);
		}
		return syncBodyNow();
	}

	/**
	 * Show a body that changed elsewhere (another device, MCP). Refused while
	 * typing is still settling, so input the model has not caught up with is
	 * never replaced. Undo history belongs to the replaced text, so it is dropped.
	 */
	export function adoptBody(text: string): boolean {
		if (composing || syncBodyTimer) return false;
		if (text === lastSerializedBody) return true;
		clearExtraCursors();
		const caret = container && document.activeElement === container ? editorRange() : null;
		const reversed = !!caret && selectionIsReversed();
		const previous = lines;
		applyingEdit = true;
		try {
			lines = parseBodyToLines(text);
			draftTaskId = null;
			loaded = { body: text, rows: serializeLines(lines) };
			lastSerializedBody = text;
			body = text;
			undoStack.length = 0;
			redoStack.length = 0;
			lastTyping = null;
			// A body from elsewhere is shown as written; tables format after the next edit.
			tablesNeedFormat = false;
			caretTableId = null;
			if (caret) {
				const mapped = mapRowSpan(
					caret,
					previous.map((row) => row.text),
					lines.map((row) => row.text)
				);
				const start = drawnPoint(mapped.start);
				const end = drawnPoint(mapped.end);
				selectAt(start.line, start.offset, end.line, end.offset, reversed);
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
			const content = text.firstChild;
			if (content?.nodeType === Node.TEXT_NODE) lineRange.selectNodeContents(content);
			else if (content) lineRange.selectNodeContents(text);
			else lineRange.selectNode(text);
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

	function editorRange(): EditorRange | null {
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
			const block = markdownBlockAt(start.line);
			const lastCode =
				block?.type === 'code' && start.line === block.lineIndex
					? codeBodyIndexes(block).at(-1)
					: undefined;
			// From the line above a code block to the end of its code, or beyond, is the block, whole.
			const holdsBlock =
				lastCode !== undefined &&
				comparePoints(end, { line: lastCode, offset: lines[lastCode].text.length }) >= 0;
			if (!holdsBlock) {
				// The ends step off hidden rows toward each other. A selection that held only
				// such rows is a caret at the next drawn position.
				start = drawnPoint(start, 1);
				end = drawnPoint(end, -1);
				if (comparePoints(start, end) > 0) {
					end = start;
					collapsed = true;
				}
			}
		}
		return { start, end, collapsed };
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
		const fallbackLine = Math.max(0, lines.length - 1);
		const fallbackOffset = lines[fallbackLine]?.text.length ?? 0;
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
				// Only the body as loaded was shown joined. Other steps were typed as they are.
				lines =
					entry.body === loaded.body ? parseBodyToLines(entry.body) : rowsFromText(entry.body);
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
		const entry = popChanged(undoStack, current);
		if (!entry || actionUndo.newestUndo() > entry.at) {
			if (entry) undoStack.push(entry);
			return actionUndo.undo();
		}
		redoStack.push(current);
		void restoreHistory(entry);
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
			let index = lines.length;
			let replace = 0;
			if (at && lines[at.line]) {
				const block = markdownBlockAt(at.line);
				if (block) {
					index = block.end;
				} else if (blankRow(lines[at.line])) {
					index = at.line;
					replace = 1;
				} else {
					index = at.offset === 0 ? at.line : at.line + 1;
				}
			} else if (blankRow(lines.at(-1))) {
				index = lines.length - 1;
				replace = 1;
			}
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
			}
		} finally {
			applyingEdit = false;
		}
	}

	/** Replace the whole body from outside (e.g. a title paste seeding the body). */
	export async function replaceBodyWithText(text: string) {
		applyingEdit = true;
		try {
			lines = parseBodyToLines(text);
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
		belowPress = eventBelowLastRow(event)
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
		followCaret();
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

	/** Bottom of the last rendered row. Hidden fences and separators contribute no box. */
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
		if (
			target?.closest(
				'button, input, textarea, [data-editor-line], [data-code-language], [data-checklist-toggle]'
			)
		) {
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
		if ((event.target as Element)?.closest?.('[data-checklist-toggle], [data-code-language]'))
			return;
		const index = lineIndexFromEvent(event);
		if (index === null) {
			const shell = (event.target as Element | null)?.closest?.('[data-markdown-block-line]');
			if (!shell || (event.target as Element | null)?.closest?.('button, [data-editor-line]')) {
				return;
			}
			const start = Number(shell.getAttribute('data-markdown-block-line'));
			const block = markdownBlockAt(start);
			if (block?.type === 'code') focusCodeEdge(block, 'start', 0);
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
	 * A third click selects that task's text. Chrome drops it to a caret at the start
	 * of the line, so the task ends up with no selection.
	 * A multi-click drag across rows also ends in this click, so its selection is kept.
	 */
	function selectWholeTask(event: MouseEvent) {
		if (event.detail < 3 || event.button !== 0 || event.shiftKey) return;
		const range = editorRange();
		if (range && range.start.line !== range.end.line) return;
		if (
			eventTargetElement(event)?.closest(
				'button, input, textarea, [data-checklist-toggle], [data-code-language]'
			)
		) {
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
		const fencesBefore = snapshotFenceBlocks();
		let changedCount = 0;
		let changedIndex = -1;
		let caret = caretOffset;
		for (const element of container.querySelectorAll<HTMLElement>('[data-line-text]')) {
			const index = lineIndexOfElement(element);
			if (index === null) continue;
			const text = domText(element).replaceAll('\u00a0', ' ');
			const line = lines[index];
			if (text === line.text) continue;
			changedCount++;
			changedIndex = index;
			// The input path reads the caret after the browser already wrote the
			// text, so only the composition path may add the length delta itself.
			if (index === caretLine && !caretIsPostMutation) caret += text.length - line.text.length;
			line.text = text;
			line.rev++;
			const consumed = applyLinePrefix(index);
			if (index === caretLine) caret -= consumed;
			if (line.id === draftTaskId && line.text.trim()) draftTaskId = null;
		}
		if (changedCount === 0) return;
		let targetLine = caretLine;
		if (changedCount === 1) {
			const repaired = repairCodeFences(changedIndex, fencesBefore);
			if (targetLine === changedIndex) targetLine = repaired;
		}
		if (entry) pushEdit(entry);
		syncBody();
		if (targetLine === null) return;
		const line = Math.min(targetLine, lines.length - 1);
		focusAt(line, Math.max(0, Math.min(caret, lines[line]?.text.length ?? 0)), lines[line]?.id);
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
		const languageField = rawEvent.target;
		if (
			languageField instanceof HTMLInputElement &&
			languageField.dataset.codeLanguage !== undefined
		) {
			const block = markdownBlockAt(Number(languageField.dataset.codeLanguage));
			if (block?.type === 'code') setCodeLanguage(block, languageField.value);
			return;
		}
		if (applyingEdit) return;
		const event = rawEvent as InputEvent;
		if (composing) {
			const stillComposing =
				event.isComposing ||
				event.inputType === 'insertCompositionText' ||
				event.inputType === 'deleteCompositionText';
			if (stillComposing) return;
			// iOS can skip compositionend; a plain input means the session is over.
			setComposing(false);
			const start = compositionStart;
			compositionStart = null;
			reconcileDom(start?.start.line ?? null, start?.start.offset ?? 0);
			return;
		}
		if (event.isComposing) return;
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

	function handleCompositionStart() {
		cancelCaretLock();
		clearExtraCursors();
		lastTyping = null;
		compositionStart = editorRange();
		nativeHistory = historyEntry(compositionStart);
		setComposing(true);
	}

	function handleCompositionEnd() {
		setComposing(false);
		const start = compositionStart;
		compositionStart = null;
		reconcileDom(start?.start.line ?? null, start?.start.offset ?? 0);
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
				const nextLine = Math.min(start.line, lines.length - 1);
				syncBody();
				return { line: nextLine, offset: 0 };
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
			const nextLine = Math.min(start.line, lines.length - 1);
			syncBody();
			return { line: nextLine, offset: 0 };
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

	const WORD_BEFORE_RE = /(?:[\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]+)?\s*$/u;
	const WORD_AFTER_RE = /^\s*(?:[\p{L}\p{N}_]+|[^\p{L}\p{N}_\s]+)?/u;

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
			const match = matchTrailingEmoticon(line.text.slice(0, range.start.offset));
			if (match) {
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
		const offset = range.start.offset;
		const line = lines[index];
		const tableSpan = tableSpanAt(index);
		if (tableSpan) {
			const cells = markdownTableCellRanges(line.text);
			if (offset === 0 || (cells[0] && offset <= cells[0].start)) {
				deleteEmptyTableRow(index, tableSpan, cells, 0);
				return;
			}
		}
		if (offset === 0) {
			handleBackspace(range);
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
		const offset = range.start.offset;
		const line = lines[index];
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
			if (!next || cell || codeFenceBetween(index, index + 1)) return;
			const below = markdownBlockAt(index + 1);
			// Text does not join a table's header across its pipes. An empty row above one goes.
			if (line.text && below?.type === 'table' && markdownBlockAt(index) !== below) return;
			if (blankRow(line)) {
				lines.splice(index, 1);
			} else {
				line.text += next.text;
				lines.splice(index + 1, 1);
				if (next.id === draftTaskId) draftTaskId = null;
			}
			syncBody();
			// The row that came up may be a table's header: the caret goes into its first cell.
			finishEdit(drawnPoint(range.start));
			return;
		}
		if (end === offset) return;
		const fencesBefore = snapshotFenceBlocks();
		line.text = line.text.slice(0, offset) + line.text.slice(end);
		const repairedLine = repairCodeFences(index, fencesBefore);
		syncBody();
		finishEdit({ line: repairedLine, offset });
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

	/** The range an input targets: spellcheck replacements name their own word. */
	function inputTargetRange(event: InputEvent): EditorRange | null {
		const target = event.getTargetRanges?.()[0];
		if (!target || event.inputType !== 'insertReplacementText') return editorRange();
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

	/**
	 * Every edit is applied to the line model and re-rendered, so the browser
	 * never mutates the Markdown DOM that Svelte owns.
	 */
	function handleBeforeInput(rawEvent: Event) {
		cancelCaretLock();
		const event = rawEvent as InputEvent;
		if (
			event.target instanceof HTMLInputElement &&
			event.target.dataset.codeLanguage !== undefined
		) {
			return;
		}
		if (applyingEdit) {
			event.preventDefault();
			return;
		}
		if (extraCursors.length > 0) {
			if (!composing && !event.isComposing && inputAtAllCursors(event)) return;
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
		if (!range || emptyInsert) {
			nativeHistory = historyEntry(range);
			return;
		}
		event.preventDefault();

		if (type === 'insertText' && payload === '\t' && lines[range.start.line]?.isCheck) {
			editAt(range, () => indentRange(range, 1));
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

	function deleteSelectedRange(range: EditorRange): EditorPoint {
		if (range.start.line !== range.end.line) return replaceSelectedRange(range);
		const index = range.start.line;
		const line = lines[index];
		const fencesBefore = snapshotFenceBlocks();
		const wholeRow = !!line && range.start.offset === 0 && range.end.offset === line.text.length;
		if (wholeRow) {
			const block = fencesBefore.find((item) => index >= item.lineIndex && index < item.end);
			if (block && block.closerIndex === block.lineIndex + 1) {
				lines.splice(block.lineIndex, 2);
				if (lines.length === 0) lines.push(newLine());
				syncBody();
				return drawnPoint({ line: Math.min(block.lineIndex, lines.length - 1), offset: 0 });
			}
			return replaceSelectedRange(range);
		}
		const caret = replaceSelectedRange(range);
		const repairedLine =
			caret.line === index ? repairCodeFences(caret.line, fencesBefore) : caret.line;
		return { line: repairedLine, offset: caret.offset };
	}

	function applyInput(event: InputEvent, range: EditorRange, payload: string) {
		const type = event.inputType;
		if (type === 'insertParagraph' || type === 'insertLineBreak') {
			if (openCodeBlock(range)) return;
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
			: type.includes('Line')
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

	function replaceRangeWithText(selected: EditorRange, rawText: string): EditorPoint {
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
			lines = parseBodyToLines(transformed === null ? text : transformed);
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

	/** Insert paste text through the same selection, checklist, and title rules as clipboard paste. */
	export function insertTextAtCaret(text: string): boolean {
		return insertPastedText(text);
	}

	function handlePaste(event: ClipboardEvent) {
		cancelCaretLock();
		if (!event.clipboardData) return;
		const text = event.clipboardData.getData('text/plain');
		if (!text) return;
		if (insertPastedText(text, false)) event.preventDefault();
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
		const targetIndex = lines.findIndex((line) => line.id === lineId);
		if (targetIndex < 0) return;
		toggleCheckEntries(
			lines.map((line) => (line.isCheck ? line : null)),
			targetIndex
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
			// A fence or a table row starts with syntax that is not drawn: nothing to indent.
			if (hiddenRow(index) || markdownBlockAt(index)?.type === 'table') continue;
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

		if (line.isCheck && offset === 0 && line.text.length > 0) {
			// Enter before a task's text opens an empty task above it. The task keeps
			// its text, its checkmark and its sub-tasks.
			lines.splice(index, 0, newLine('', true, false, line.indent));
			syncBody();
			focusAt(index + 1, 0, line.id);
			return;
		}

		const before = line.text.slice(0, offset);
		const after = line.text.slice(offset);
		line.text = before;
		// A parent's next task opens its sub-list, so its sub-tasks keep their parent.
		const opensSubList =
			line.isCheck &&
			line.indent === 0 &&
			!!lines[index + 1]?.isCheck &&
			lines[index + 1].indent > 0;
		const next = newLine(
			after,
			line.isCheck,
			false,
			opensSubList ? 1 : line.isCheck || line.isBullet ? line.indent : 0,
			line.isBullet
		);
		lines.splice(index + 1, 0, next);
		if (line.isCheck && !after.trim()) draftTaskId = next.id;
		syncBody();
		focusAt(index + 1, 0, next.id);
	}

	function handleBackspace(range: EditorRange) {
		if (!range.collapsed || range.start.offset !== 0) return false;
		const index = range.start.line;
		if (handleCodeBackspace(index)) return true;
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
		focusAt(index - 1, join, previous.id);
		return true;
	}

	function handleKeydown(event: KeyboardEvent) {
		// Enter and Space activate the focused control even when the editor retains a selection.
		if (event.target instanceof HTMLButtonElement || event.target instanceof HTMLInputElement)
			return;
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
		if (primaryModifier && !event.altKey && event.key.toLowerCase() === 'z') {
			event.preventDefault();
			if (event.shiftKey) redo();
			else undo();
			return;
		}
		if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'y') {
			event.preventDefault();
			redo();
			return;
		}
		if (event.key === 'Tab' && !event.altKey && !event.metaKey) {
			const range = editorRange();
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
			if (openCodeBlock(range)) return;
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

	function handleEditorBlur(event: FocusEvent) {
		cancelCaretLock();
		if (event.relatedTarget instanceof Node && container?.contains(event.relatedTarget)) return;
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
	{#each tokens as token, tokenIndex (tokenIndex)}
		{#if token.kind === 'plain'}
			{token.text}
		{:else}
			<span class="markdown-code-token-{token.kind}">{token.text}</span>
		{/if}
	{/each}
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
			{:else if codeBlock && !codeFence}
				{@const codeTokens = line.text ? highlightCodeLine(line.text, codeBlock.language) : null}
				<span
					data-line-text
					data-caret-holder={line.text ? undefined : ''}
					spellcheck="false"
					class={['markdown-inline-content', 'markdown-editor-code-line', css({ minH: '1lh' })]}
				>
					<!-- Most code rows carry no strings, flags, or comments. Writing their text
					straight in, as plain rows do, spares a block per token on every such row. -->
					{#if !codeTokens}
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
	onkeydown={readOnly ? undefined : handleKeydown}
	onpointerdown={readOnly ? undefined : beginPointerGesture}
	ontouchstart={beginTaskSwipe}
	ontouchmove={trackTaskSwipe}
	ontouchend={finishTaskSwipe}
	ontouchcancel={() => (swipe = null)}
	onclick={readOnly ? undefined : handleEditorClick}
	oncompositionstart={readOnly ? undefined : handleCompositionStart}
	oncompositionend={readOnly ? undefined : handleCompositionEnd}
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
				{#if block.type === 'code'}
					<div contenteditable="false" class="markdown-code-language-row">
						<input
							contenteditable="false"
							spellcheck="false"
							autocomplete="off"
							autocapitalize="off"
							autocorrect="off"
							aria-label="Code language"
							placeholder="language"
							data-code-language={block.lineIndex}
							class="markdown-code-language"
							value={block.language}
							disabled={readOnly}
							onfocus={() => rememberEdit()}
							onbeforeinput={(event) => event.stopPropagation()}
							onkeydown={(event) => onCodeLanguageKeydown(event, block)}
						/>
					</div>
				{/if}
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
