import { markdownTable } from 'markdown-table';
import { eastAsianWidth } from 'get-east-asian-width';
import { BULLET_RE, CHECK_RE, parseBody, type BodySegment } from './checklistBody';
import { parsePhotoMarker } from './photoMarker';

export type MarkdownStyle =
	| 'strong'
	| 'emphasis'
	| 'code'
	| 'strikethrough'
	| 'heading-1'
	| 'heading-2'
	| 'heading-3'
	| 'heading-4'
	| 'heading-5'
	| 'heading-6'
	| 'photo';

export type MarkdownMarker = 'strong' | 'emphasis' | 'code' | 'strikethrough' | 'heading' | 'photo';

export type MarkdownToken =
	| { kind: 'text'; text: string; styles: MarkdownStyle[]; photo?: string }
	| { kind: 'marker'; text: string; marker: MarkdownMarker };

export type TableAlignment = 'left' | 'center' | 'right';

export type MarkdownBlock =
	| { type: 'line'; segment: BodySegment }
	| {
			type: 'table';
			header: string[];
			alignments: TableAlignment[];
			rows: string[][];
			lineIndex: number;
	  }
	| { type: 'code'; language: string; code: string; lineIndex: number };

export type MarkdownTableSourceToken =
	{ kind: 'marker'; text: string } | { kind: 'cell'; text: string; columnIndex: number };

type MarkdownTableBlock = Extract<MarkdownBlock, { type: 'table' }>;

export type CodeToken = {
	kind: 'plain' | 'comment' | 'string' | 'flag' | 'keyword' | 'number' | 'title' | 'type';
	text: string;
};

type Delimiter = {
	text: string;
	marker: MarkdownMarker;
	styles: MarkdownStyle[];
	code?: boolean;
};

const STYLE_ORDER: MarkdownStyle[] = [
	'heading-1',
	'heading-2',
	'heading-3',
	'heading-4',
	'heading-5',
	'heading-6',
	'strong',
	'emphasis',
	'code',
	'strikethrough'
];

export function isEscaped(source: string, index: number): boolean {
	let slashes = 0;
	for (let cursor = index - 1; cursor >= 0 && source[cursor] === '\\'; cursor--) slashes++;
	return slashes % 2 === 1;
}

function isWhitespace(value: string | undefined): boolean {
	return value === undefined || /\s/.test(value);
}

function isWord(value: string | undefined): boolean {
	return !!value && /[\p{L}\p{N}_]/u.test(value);
}

/** Underscores in an address are not emphasis. `_su_rec` would otherwise eat the URL. */
function insideHttpUrl(source: string, index: number): boolean {
	const from = Math.max(0, index - 8192);
	let start = index;
	while (start > from && !/\s/.test(source[start - 1])) start--;
	const run = source.slice(start, index);
	const scheme = /^(.*)https?:\/\//i.exec(run);
	if (!scheme) return false;
	// An address right after a bracket ends where that bracket closes.
	const open = scheme[1].at(-1);
	const close = open === '(' ? ')' : open === '[' ? ']' : null;
	if (!close) return true;
	let depth = 1;
	for (const char of run.slice(scheme[0].length)) {
		if (char === open) depth++;
		else if (char === close && --depth === 0) return false;
	}
	return true;
}

function canOpen(source: string, index: number, length: number, marker: MarkdownMarker): boolean {
	if (isEscaped(source, index)) return false;
	if (marker === 'code') return true;
	if (isWhitespace(source[index + length])) return false;
	if ((marker === 'emphasis' || marker === 'strong') && source[index] === '_') {
		return !isWord(source[index - 1]) || !isWord(source[index + length]);
	}
	return true;
}

function canClose(source: string, index: number, length: number, marker: MarkdownMarker): boolean {
	if (isEscaped(source, index)) return false;
	if (marker === 'code') return true;
	if (isWhitespace(source[index - 1])) return false;
	if ((marker === 'emphasis' || marker === 'strong') && source[index] === '_') {
		return !isWord(source[index - 1]) || !isWord(source[index + length]);
	}
	return true;
}

type ParseBudget = { remaining: number };

function findClosing(
	source: string,
	start: number,
	delimiter: string,
	marker: MarkdownMarker,
	budget: ParseBudget
) {
	let index = source.indexOf(delimiter, start);
	while (index !== -1) {
		if (--budget.remaining < 0) return -1;
		let runLength = delimiter.length;
		while (source[index + runLength] === delimiter[0]) {
			if (--budget.remaining < 0) return -1;
			runLength++;
		}
		if (marker === 'code' && runLength !== delimiter.length) {
			index = source.indexOf(delimiter, index + runLength);
			continue;
		}
		if (marker === 'emphasis' && delimiter.length === 1 && runLength > 1) {
			const afterRun = source[index + runLength];
			if (!isWhitespace(afterRun)) {
				index = source.indexOf(delimiter, index + runLength);
				continue;
			}
		}
		const close =
			marker === 'code' || marker === 'strikethrough'
				? index
				: index + Math.max(0, runLength - delimiter.length);
		if (canClose(source, close, delimiter.length, marker)) return close;
		index = source.indexOf(delimiter, index + 1);
	}
	return -1;
}

function addStyles(base: MarkdownStyle[], additions: MarkdownStyle[]): MarkdownStyle[] {
	return STYLE_ORDER.filter((style) => base.includes(style) || additions.includes(style));
}

function addText(tokens: MarkdownToken[], text: string, styles: MarkdownStyle[]) {
	if (!text) return;
	const previous = tokens.at(-1);
	if (previous?.kind === 'text' && previous.styles.join() === styles.join()) {
		previous.text += text;
		return;
	}
	tokens.push({ kind: 'text', text, styles });
}

function parseInline(
	source: string,
	inheritedStyles: MarkdownStyle[] = [],
	budget: ParseBudget = { remaining: source.length * 32 },
	depth = 0
): MarkdownToken[] {
	if (depth >= 32 || budget.remaining <= 0) {
		return source ? [{ kind: 'text', text: source, styles: inheritedStyles }] : [];
	}
	const tokens: MarkdownToken[] = [];
	const deadDelimiters = new Set<string>();
	let textStart = 0;
	let index = 0;

	const pushDelimited = (delimiter: Delimiter, close: number): boolean => {
		if (close <= index + delimiter.text.length) return false;
		addText(tokens, source.slice(textStart, index), inheritedStyles);
		tokens.push({ kind: 'marker', text: delimiter.text, marker: delimiter.marker });
		const contentStart = index + delimiter.text.length;
		const content = source.slice(contentStart, close);
		if (delimiter.code) {
			addText(tokens, content, addStyles(inheritedStyles, delimiter.styles));
		} else {
			tokens.push(
				...parseInline(content, addStyles(inheritedStyles, delimiter.styles), budget, depth + 1)
			);
		}
		tokens.push({ kind: 'marker', text: delimiter.text, marker: delimiter.marker });
		index = close + delimiter.text.length;
		textStart = index;
		return true;
	};

	while (index < source.length && --budget.remaining >= 0) {
		if (source[index] === '`' && !isEscaped(source, index)) {
			let length = 1;
			while (source[index + length] === '`') length++;
			const delimiter = '`'.repeat(length);
			if (!deadDelimiters.has(delimiter)) {
				const close = findClosing(source, index + length, delimiter, 'code', budget);
				if (
					close >= 0 &&
					pushDelimited({ text: delimiter, marker: 'code', styles: ['code'], code: true }, close)
				) {
					continue;
				}
				if (close === -1) {
					deadDelimiters.add(delimiter);
				}
			}
			index += length;
			continue;
		}

		const triple = source.slice(index, index + 3);
		if (
			(triple === '***' || triple === '___') &&
			!deadDelimiters.has(triple) &&
			!(triple === '___' && insideHttpUrl(source, index)) &&
			canOpen(source, index, 3, 'emphasis')
		) {
			const close = findClosing(source, index + 3, triple, 'emphasis', budget);
			if (
				close >= 0 &&
				pushDelimited(
					{
						text: triple,
						marker: 'emphasis',
						styles: ['strong', 'emphasis']
					},
					close
				)
			) {
				continue;
			}
			if (close === -1) {
				deadDelimiters.add(triple);
			}
		}

		const candidates: Delimiter[] = [
			{ text: '~~', marker: 'strikethrough', styles: ['strikethrough'] },
			{ text: '**', marker: 'strong', styles: ['strong'] },
			{ text: '__', marker: 'strong', styles: ['strong'] },
			{ text: '*', marker: 'emphasis', styles: ['emphasis'] },
			{ text: '_', marker: 'emphasis', styles: ['emphasis'] }
		];
		let consumed = false;
		for (const delimiter of candidates) {
			if (deadDelimiters.has(delimiter.text)) continue;
			if (!source.startsWith(delimiter.text, index)) continue;
			if ((delimiter.text === '_' || delimiter.text === '__') && insideHttpUrl(source, index))
				continue;
			if (!canOpen(source, index, delimiter.text.length, delimiter.marker)) continue;
			const close = findClosing(
				source,
				index + delimiter.text.length,
				delimiter.text,
				delimiter.marker,
				budget
			);
			if (close >= 0 && pushDelimited(delimiter, close)) {
				consumed = true;
				break;
			}
			if (close === -1) {
				deadDelimiters.add(delimiter.text);
			}
		}
		if (consumed) continue;
		index++;
	}

	addText(tokens, source.slice(textStart), inheritedStyles);
	return tokens;
}

const INLINE_CACHE_LIMIT = 4096;
const inlineCache = new Map<string, MarkdownToken[]>();

/**
 * Tokenize the small inline Markdown subset used by notes. Delimiters stay in
 * the token stream so raw mode can reveal them; normal mode hides them with CSS.
 */
export function parseInlineMarkdown(source: string): MarkdownToken[] {
	const cached = inlineCache.get(source);
	if (cached) return cached;
	const heading = source.match(/^(#{1,6})[ \t]+/);
	const photo = parsePhotoMarker(source);
	let tokens: MarkdownToken[];
	if (photo) {
		// A photo's place: the name shows as a chip, the syntax around it hides like any marker.
		tokens = [
			{ kind: 'marker', text: '![', marker: 'photo' },
			{ kind: 'text', text: photo.name, styles: ['photo'], photo: photo.id },
			{ kind: 'marker', text: source.slice(2 + photo.name.length), marker: 'photo' }
		];
	} else if (!heading) {
		tokens = parseInline(source);
	} else {
		const level = heading[1].length as 1 | 2 | 3 | 4 | 5 | 6;
		const prefix = heading[0];
		tokens = [
			{ kind: 'marker', text: prefix, marker: 'heading' },
			...parseInline(source.slice(prefix.length), [`heading-${level}` as MarkdownStyle])
		];
	}
	if (inlineCache.size >= INLINE_CACHE_LIMIT) {
		const firstKey = inlineCache.keys().next().value;
		if (firstKey !== undefined) inlineCache.delete(firstKey);
	}
	inlineCache.set(source, tokens);
	return tokens;
}

export function markdownTokenClass(token: MarkdownToken, rawMarkdown: boolean): string {
	if (token.kind === 'marker') {
		// A photo marker's syntax never shows: the chip is the whole of it.
		const hidden = token.marker === 'photo' || !rawMarkdown;
		return `markdown-token markdown-token-marker markdown-token-marker-${token.marker}${hidden ? ' markdown-token-marker-hidden' : ''}`;
	}
	return [
		'markdown-token',
		...token.styles.map((style) => `markdown-token-${style}`),
		rawMarkdown ? 'markdown-token-raw' : ''
	]
		.filter(Boolean)
		.join(' ');
}

const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function splitTableRow(line: string): string[] | null {
	let source = line.trim();
	if (!source.includes('|')) return null;
	const wrapped =
		source.startsWith('|') && source.endsWith('|') && !isEscaped(source, source.length - 1);
	if (source.startsWith('|')) source = source.slice(1);
	if (source.endsWith('|') && !isEscaped(source, source.length - 1)) {
		source = source.slice(0, -1);
	}

	const cells: string[] = [];
	let cell = '';
	let codeDelimiterLength = 0;
	for (let index = 0; index < source.length; index++) {
		const character = source[index];
		if (character === '\\' && source[index + 1] === '|') {
			cell += '|';
			index++;
			continue;
		}
		if (character === '`') {
			let runLength = 1;
			while (source[index + runLength] === '`') runLength++;
			if (codeDelimiterLength === 0) codeDelimiterLength = runLength;
			else if (codeDelimiterLength === runLength) codeDelimiterLength = 0;
			cell += '`'.repeat(runLength);
			index += runLength - 1;
			continue;
		}
		if (character === '|' && codeDelimiterLength === 0) {
			cells.push(cell.trim());
			cell = '';
			continue;
		}
		cell += character;
	}
	cells.push(cell.trim());
	return cells.length >= 2 || (wrapped && cells.length === 1) ? cells : null;
}

/** Keep a table source row intact while separating visible cells from Markdown delimiters. */
export function tokenizeMarkdownTableRow(source: string): MarkdownTableSourceToken[] {
	const pipes: number[] = [];
	let codeDelimiterLength = 0;
	for (let index = 0; index < source.length; index++) {
		if (source[index] === '`') {
			let runLength = 1;
			while (source[index + runLength] === '`') runLength++;
			if (codeDelimiterLength === 0) codeDelimiterLength = runLength;
			else if (codeDelimiterLength === runLength) codeDelimiterLength = 0;
			index += runLength - 1;
			continue;
		}
		if (source[index] === '|' && codeDelimiterLength === 0 && !isEscaped(source, index)) {
			pipes.push(index);
		}
	}

	if (pipes.length === 0) return [{ kind: 'cell', text: source, columnIndex: 0 }];
	const tokens: MarkdownTableSourceToken[] = [];
	let start = 0;
	let columnIndex = 0;
	const appendSegment = (text: string, outside: boolean) => {
		if (outside) {
			if (text) tokens.push({ kind: 'marker', text });
			return;
		}
		// An empty cell's caret sits one space after its opening pipe, not after the padding.
		const leading = text.trim() ? (text.match(/^\s*/)?.[0] ?? '') : text.slice(0, 1);
		const trailing = text.slice(leading.length).match(/\s*$/)?.[0] ?? '';
		const cell = text.slice(leading.length, text.length - trailing.length);
		if (leading) tokens.push({ kind: 'marker', text: leading });
		tokens.push({ kind: 'cell', text: cell, columnIndex });
		columnIndex++;
		if (trailing) tokens.push({ kind: 'marker', text: trailing });
	};

	for (let pipeIndex = 0; pipeIndex < pipes.length; pipeIndex++) {
		const pipe = pipes[pipeIndex];
		const segment = source.slice(start, pipe);
		appendSegment(segment, pipeIndex === 0 && segment.trim() === '');
		tokens.push({ kind: 'marker', text: '|' });
		start = pipe + 1;
	}
	const trailing = source.slice(start);
	appendSegment(trailing, trailing.trim() === '');
	return tokens;
}

/** A cell occupies one source line. Keep pasted pipes literal, including existing escapes. */
export function tableCellText(text: string): string {
	return text
		.replace(/\|/g, (pipe, index: number) => (isEscaped(text, index) ? pipe : '\\|'))
		.replace(/\r\n?|\n/g, ' ');
}

/** Source text of each cell in a table row, with Markdown escapes intact. */
export function markdownTableCells(source: string): string[] {
	return tokenizeMarkdownTableRow(source).flatMap((token) =>
		token.kind === 'cell' ? [token.text] : []
	);
}

/** Character ranges of each cell's content within a table row. */
export function markdownTableCellRanges(source: string): { start: number; end: number }[] {
	const ranges: { start: number; end: number }[] = [];
	let offset = 0;
	for (const token of tokenizeMarkdownTableRow(source)) {
		if (token.kind === 'cell') ranges.push({ start: offset, end: offset + token.text.length });
		offset += token.text.length;
	}
	return ranges;
}

/** A pipe-delimited row that could head a new table. */
export function isMarkdownTableHeaderRow(source: string): boolean {
	const trimmed = source.trim();
	return (
		trimmed.startsWith('|') &&
		trimmed.endsWith('|') &&
		!isEscaped(trimmed, trimmed.length - 1) &&
		markdownTableCells(source).length >= 1
	);
}

export function emptyMarkdownTableRow(columns: number): string {
	return `|${'  |'.repeat(columns)}`;
}

export function markdownTableDelimiterRow(columns: number): string {
	return `|${' --- |'.repeat(columns)}`;
}

function delimiterAlignment(cell: string): 'l' | 'c' | 'r' | '' {
	const value = cell.trim();
	const left = value.startsWith(':');
	const right = value.length > 1 && value.endsWith(':');
	if (left && right) return 'c';
	if (right) return 'r';
	return left ? 'l' : '';
}

const graphemes = new Intl.Segmenter();
const emojiPresentation = /\p{Emoji_Presentation}|\uFE0F/u;
const defaultIgnorable = /^\p{Default_Ignorable_Code_Point}+$/u;

/**
 * Terminal columns a cell takes in monospace: emoji and wide East Asian text
 * count two. Built on `u`-flag regexes and Intl.Segmenter because iOS 16.4
 * WebKit rejects the `v` flag that string-width 9 compiles at import.
 */
function displayWidth(text: string): number {
	let width = 0;
	for (const { segment } of graphemes.segment(text)) {
		if (defaultIgnorable.test(segment)) continue;
		width += emojiPresentation.test(segment) ? 2 : eastAsianWidth(segment.codePointAt(0) ?? 0);
	}
	return width;
}

/**
 * Pretty-print a GFM table (header, delimiter, body rows): every column is
 * padded to its widest cell, measured in terminal columns so emoji and CJK
 * text line up in monospace, and the delimiter row is filled with dashes.
 */
export function formatMarkdownTable(rows: readonly string[]): string[] {
	const [header = '', delimiter = '', ...body] = rows;
	const indent = header.match(/^[ \t]*/)?.[0] ?? '';
	return markdownTable([markdownTableCells(header), ...body.map(markdownTableCells)], {
		align: markdownTableCells(delimiter).map(delimiterAlignment),
		stringLength: displayWidth
	})
		.split('\n')
		.map((line) => indent + line);
}

function tableAlignment(cell: string): TableAlignment | null {
	const value = cell.trim();
	if (!/^:?-{1,}:?$/.test(value)) return null;
	if (value.startsWith(':') && value.endsWith(':')) return 'center';
	if (value.endsWith(':')) return 'right';
	return 'left';
}

type MarkdownLineSource = string | { text: string; isCheck?: boolean; isBullet?: boolean };

function lineSourceText(lines: readonly MarkdownLineSource[], index: number): string {
	const line = lines[index];
	if (!line) return '';
	// A task or bullet is a list line of its own, never part of a table.
	if (typeof line === 'string') return CHECK_RE.test(line) || BULLET_RE.test(line) ? '' : line;
	return line.isCheck || line.isBullet ? '' : line.text;
}

function tableAt(
	lines: readonly MarkdownLineSource[],
	lineIndex: number
): MarkdownTableBlock | null {
	const header = splitTableRow(lineSourceText(lines, lineIndex));
	const separator = splitTableRow(lineSourceText(lines, lineIndex + 1));
	if (!header || !separator || header.length !== separator.length) return null;
	const alignments = separator.map(tableAlignment);
	if (alignments.some((alignment) => alignment === null)) return null;

	const rows: string[][] = [];
	let nextLine = lineIndex + 2;
	while (nextLine < lines.length) {
		const raw = lineSourceText(lines, nextLine);
		if (raw.trim() === '') break;
		const cells = splitTableRow(raw);
		if (!cells) break;
		rows.push(header.map((_, columnIndex) => cells[columnIndex] ?? ''));
		nextLine++;
	}

	return {
		type: 'table',
		header,
		alignments: alignments as TableAlignment[],
		rows,
		lineIndex
	};
}

function fenceAt(line: string): { indent: number; marker: string; info: string } | null {
	const match = line.match(FENCE_OPEN_RE);
	if (!match || (match[2]?.startsWith('`') && match[3]?.includes('`'))) return null;
	return { indent: match[1]?.length ?? 0, marker: match[2] ?? '', info: match[3]?.trim() ?? '' };
}

function isFenceClose(line: string, opening: string): boolean {
	const match = line.match(FENCE_CLOSE_RE);
	return match?.[1]?.[0] === opening[0] && (match[1]?.length ?? 0) >= opening.length;
}

export function matchOpeningCodeFence(line: string): { marker: string } | null {
	const opening = fenceAt(line);
	return opening ? { marker: opening.marker } : null;
}

export function isClosingCodeFence(line: string, marker: string): boolean {
	return isFenceClose(line, marker);
}

/** Parse fenced code and GitHub-style table blocks without changing raw text. */
export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
	const lines = source.replace(/\r\n?/g, '\n').split('\n');
	const blocks: MarkdownBlock[] = [];
	let lineIndex = 0;

	while (lineIndex < lines.length) {
		const opening = fenceAt(lines[lineIndex] ?? '');
		if (opening) {
			const codeLines: string[] = [];
			let nextLine = lineIndex + 1;
			while (nextLine < lines.length && !isFenceClose(lines[nextLine] ?? '', opening.marker)) {
				const line = lines[nextLine] ?? '';
				codeLines.push(
					opening.indent > 0 && line.startsWith(' '.repeat(opening.indent))
						? line.slice(opening.indent)
						: line
				);
				nextLine++;
			}
			blocks.push({
				type: 'code',
				language: opening.info.split(/[ \t]+/, 1)[0] ?? '',
				code: codeLines.join('\n'),
				lineIndex
			});
			lineIndex = nextLine < lines.length ? nextLine + 1 : nextLine;
			continue;
		}

		const table = tableAt(lines, lineIndex);
		if (table) {
			blocks.push(table);
			lineIndex += 2 + table.rows.length;
			continue;
		}

		const segment = parseBody(lines[lineIndex] ?? '')[0];
		if (segment) blocks.push({ type: 'line', segment: { ...segment, lineIndex } });
		lineIndex++;
	}

	return blocks;
}

export type EditorMarkdownBlockInfo =
	| {
			type: 'code';
			language: string;
			lineIndex: number;
			end: number;
	  }
	| {
			type: 'table';
			header: string[];
			alignments: TableAlignment[];
			rows: string[][];
			lineIndex: number;
			end: number;
	  };

/**
 * Scan code and table blocks directly from editor lines without full document
 * string concatenation or inline line parsing.
 */
export function parseEditorMarkdownBlocks(
	lines: readonly MarkdownLineSource[]
): EditorMarkdownBlockInfo[] {
	const blocks: EditorMarkdownBlockInfo[] = [];
	let lineIndex = 0;

	while (lineIndex < lines.length) {
		const text = lineSourceText(lines, lineIndex);
		const opening = fenceAt(text);
		if (opening) {
			let nextLine = lineIndex + 1;
			while (nextLine < lines.length) {
				const candidate = lineSourceText(lines, nextLine);
				if (isFenceClose(candidate, opening.marker)) break;
				nextLine++;
			}
			const end = nextLine < lines.length ? nextLine + 1 : nextLine;
			blocks.push({
				type: 'code',
				language: opening.info.split(/[ \t]+/, 1)[0] ?? '',
				lineIndex,
				end
			});
			lineIndex = end;
			continue;
		}

		const table = tableAt(lines, lineIndex);
		if (table) {
			const end = lineIndex + 2 + table.rows.length;
			blocks.push({
				...table,
				end
			});
			lineIndex = end;
			continue;
		}

		lineIndex++;
	}

	return blocks;
}

function addCodeToken(tokens: CodeToken[], text: string, kind: CodeToken['kind'] = 'plain') {
	if (!text) return;
	const previous = tokens.at(-1);
	if (previous?.kind === kind) {
		previous.text += text;
		return;
	}
	tokens.push({ kind, text });
}

function tokenizeCodeText(source: string): CodeToken[] {
	const tokens: CodeToken[] = [];
	const tokenRe = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|--[A-Za-z][\w-]*)/gu;
	let textStart = 0;
	for (const match of source.matchAll(tokenRe)) {
		const index = match.index ?? 0;
		addCodeToken(tokens, source.slice(textStart, index));
		const value = match[0] ?? '';
		addCodeToken(tokens, value, value.startsWith('--') ? 'flag' : 'string');
		textStart = index + value.length;
	}
	addCodeToken(tokens, source.slice(textStart));
	return tokens;
}

function codeCommentStart(source: string, language: string): number {
	const trimmedStart = source.search(/\S/);
	if (trimmedStart >= 0 && source[trimmedStart] === '#') return trimmedStart;
	if (trimmedStart >= 0 && source.startsWith('//', trimmedStart)) return trimmedStart;
	if (trimmedStart >= 0 && source.startsWith('<!--', trimmedStart)) return trimmedStart;
	if (['sh', 'shell', 'bash', 'zsh'].includes(language.toLowerCase())) {
		let quote: string | null = null;
		for (let index = 0; index < source.length; index++) {
			const character = source[index];
			if ((character === '"' || character === "'") && source[index - 1] !== '\\') {
				quote = quote === character ? null : (quote ?? character);
			}
			if (character === '#' && quote === null && source[index - 1] !== '\\') return index;
		}
	}
	return -1;
}

const CODE_CACHE_LIMIT = 4096;
const codeCache = new Map<string, CodeToken[]>();

/** Add restrained syntax color to common code-block strings, flags, and comments. */
export function highlightCodeLine(source: string, language = ''): CodeToken[] {
	const key = `${language}:${source}`;
	const cached = codeCache.get(key);
	if (cached) return cached;
	const commentStart = codeCommentStart(source, language);
	let tokens: CodeToken[];
	if (commentStart < 0) {
		tokens = tokenizeCodeText(source);
	} else {
		tokens = tokenizeCodeText(source.slice(0, commentStart));
		addCodeToken(tokens, source.slice(commentStart), 'comment');
	}
	if (codeCache.size >= CODE_CACHE_LIMIT) {
		const firstKey = codeCache.keys().next().value;
		if (firstKey !== undefined) codeCache.delete(firstKey);
	}
	codeCache.set(key, tokens);
	return tokens;
}
