import { describe, expect, it } from 'vitest';
import {
	formatMarkdownTable,
	highlightCodeLine,
	isMarkdownTableHeaderRow,
	markdownTableCellRanges,
	markdownTokenClass,
	parseEditorMarkdownBlocks,
	parseInlineMarkdown,
	parseMarkdownBlocks,
	tableCellText,
	tokenizeMarkdownTableRow
} from './markdown';

it('keeps multiline cell paste and already escaped pipes in one column', () => {
	expect(tableCellText('a | b\r\nc\\|d')).toBe('a \\| b c\\|d');
	expect(tableCellText('a\\\\|b')).toBe('a\\\\\\|b');
});

describe('inline Markdown tokenizer', () => {
	it.each(['_'.repeat(50_000), '**a '.repeat(20_000), '`'.repeat(50_000)])(
		'preserves oversized delimiter input within an interactive parsing budget',
		(source) => {
			// CPU time, not wall time: waiting for a busy machine is not the parser's cost.
			const start = process.cpuUsage();
			const tokens = parseInlineMarkdown(source);
			expect(process.cpuUsage(start).user / 1000).toBeLessThan(500);
			expect(tokens.map((token) => token.text).join('')).toBe(source);
		}
	);

	it('does not treat underscores inside a URL as emphasis', () => {
		const url = 'https://naysbaits.com/en-eu?_su_rec=abc&__su_rec_id=9c3ebfa2';
		const tokens = parseInlineMarkdown(`what ever ${url}`);
		expect(tokens.some((token) => token.kind === 'marker')).toBe(false);
		expect(tokens.map((token) => token.text).join('')).toBe(`what ever ${url}`);
		const bracketed = 'see (https://a.com/x?_ga=1&_gl=2) ok';
		expect(parseInlineMarkdown(bracketed)).toEqual([{ kind: 'text', text: bracketed, styles: [] }]);
		for (const ended of ['[x](https://a.com/b_(c))_b_', '(https://a.com),_b_'])
			expect(parseInlineMarkdown(ended)).toContainEqual({
				kind: 'text',
				text: 'b',
				styles: ['emphasis']
			});
		expect(parseInlineMarkdown('_still italic_').some((token) => token.kind === 'marker')).toBe(
			true
		);
	});

	it('turns a photo marker line into a chip with its syntax hidden', () => {
		expect(parseInlineMarkdown('![beach.webp](photo:k3f9x2)')).toEqual([
			{ kind: 'marker', text: '![', marker: 'photo' },
			{ kind: 'text', text: 'beach.webp', styles: ['photo'], photo: 'k3f9x2' },
			{ kind: 'marker', text: '](photo:k3f9x2)', marker: 'photo' }
		]);
		const [open] = parseInlineMarkdown('![beach.webp](photo:k3f9x2)');
		expect(markdownTokenClass(open, true)).toContain('markdown-token-marker-hidden');
		expect(
			parseInlineMarkdown('see ![beach.webp](photo:k3f9x2)').some(
				(token) => token.kind === 'text' && token.styles.includes('photo')
			)
		).toBe(false);
	});

	it('requires an exact closing backtick run', () => {
		const tokens = parseInlineMarkdown('`one `` two`');
		expect(tokens.filter((token) => token.kind === 'text')).toEqual([
			{ kind: 'text', text: 'one `` two', styles: ['code'] }
		]);
	});

	it('recognizes classic strong, emphasis, code, and strikethrough delimiters', () => {
		const tokens = parseInlineMarkdown('**bold** *italic* `code` ~~removed~~');

		expect(tokens.filter((token) => token.kind === 'marker').map((token) => token.text)).toEqual([
			'**',
			'**',
			'*',
			'*',
			'`',
			'`',
			'~~',
			'~~'
		]);
		expect(
			tokens.filter((token) => token.kind === 'text').map((token) => [token.text, token.styles])
		).toEqual([
			['bold', ['strong']],
			[' ', []],
			['italic', ['emphasis']],
			[' ', []],
			['code', ['code']],
			[' ', []],
			['removed', ['strikethrough']]
		]);
	});

	it('keeps Markdown-looking text literal inside code spans', () => {
		const tokens = parseInlineMarkdown('``**not bold** ~~not removed~~``');
		const text = tokens.filter((token) => token.kind === 'text');

		expect(text).toHaveLength(1);
		expect(text[0]).toMatchObject({
			text: '**not bold** ~~not removed~~',
			styles: ['code']
		});
	});

	it('supports nested and heading styles', () => {
		const tokens = parseInlineMarkdown('## ***bold italic***');

		expect(tokens[0]).toMatchObject({ kind: 'marker', text: '## ', marker: 'heading' });
		expect(tokens.filter((token) => token.kind === 'marker').map((token) => token.text)).toEqual([
			'## ',
			'***',
			'***'
		]);
		expect(tokens[2]).toMatchObject({
			kind: 'text',
			text: 'bold italic',
			styles: ['heading-2', 'strong', 'emphasis']
		});
	});

	it('supports emphasis nested inside strong text', () => {
		const tokens = parseInlineMarkdown('**bold *and italic***');

		expect(tokens).toContainEqual({
			kind: 'text',
			text: 'and italic',
			styles: ['strong', 'emphasis']
		});
	});

	it('supports strong nested inside emphasis text', () => {
		const tokens = parseInlineMarkdown('*italic **and bold***');

		expect(tokens).toContainEqual({
			kind: 'text',
			text: 'and bold',
			styles: ['strong', 'emphasis']
		});
	});

	it('hides delimiters only outside raw Markdown mode', () => {
		const marker = parseInlineMarkdown('**bold**').find((token) => token.kind === 'marker');
		if (!marker) throw new Error('Expected a marker token');

		expect(markdownTokenClass(marker, false)).toContain('markdown-token-marker-hidden');
		expect(markdownTokenClass(marker, true)).not.toContain('markdown-token-marker-hidden');
	});

	it('leaves escaped, malformed, and word-internal delimiters literal', () => {
		for (const source of ['\\*literal\\*', '**unclosed', 'foo_bar_baz']) {
			const tokens = parseInlineMarkdown(source);
			expect(tokens).toEqual([{ kind: 'text', text: source, styles: [] }]);
		}
	});

	it('handles code-span whitespace and Unicode text', () => {
		const code = parseInlineMarkdown('` code `');
		expect(code.find((token) => token.kind === 'text')).toMatchObject({
			text: ' code ',
			styles: ['code']
		});
		expect(parseInlineMarkdown('__привет__')).toContainEqual({
			kind: 'text',
			text: 'привет',
			styles: ['strong']
		});
	});
});

describe('Markdown block tokenizer', () => {
	it('separates table cells without changing their raw source', () => {
		const source = '| Rule name | starts with `/api/sync/auth/` |';
		const tokens = tokenizeMarkdownTableRow(source);

		expect(tokens.map((token) => token.text).join('')).toBe(source);
		expect(tokens.filter((token) => token.kind === 'cell')).toEqual([
			{ kind: 'cell', text: 'Rule name', columnIndex: 0 },
			{ kind: 'cell', text: 'starts with `/api/sync/auth/`', columnIndex: 1 }
		]);
	});

	it('does not split escaped or inline-code pipes into extra columns', () => {
		const source = '| escaped \\| pipe | `left|right` |';
		const tokens = tokenizeMarkdownTableRow(source);

		expect(tokens.map((token) => token.text).join('')).toBe(source);
		expect(tokens.filter((token) => token.kind === 'cell')).toEqual([
			{ kind: 'cell', text: 'escaped \\| pipe', columnIndex: 0 },
			{ kind: 'cell', text: '`left|right`', columnIndex: 1 }
		]);
	});

	it('places an empty cell one space after its opening pipe', () => {
		expect(markdownTableCellRanges('|      | x |')).toEqual([
			{ start: 2, end: 2 },
			{ start: 9, end: 10 }
		]);
	});

	it('recognizes tables and their column alignments', () => {
		expect(
			parseMarkdownBlocks(
				[
					'Before',
					'',
					'| Rule name | Matches path | Limit |',
					'| :--- | :---: | ---: |',
					'| register | `/api/sync/register` | 5 per hour |',
					'| auth | starts with `/api/sync/auth/` | 30 per minute |',
					'',
					'After'
				].join('\n')
			)
		).toEqual([
			{ type: 'line', segment: { type: 'text', text: 'Before', lineIndex: 0 } },
			{ type: 'line', segment: { type: 'text', text: '', lineIndex: 1 } },
			{
				type: 'table',
				header: ['Rule name', 'Matches path', 'Limit'],
				alignments: ['left', 'center', 'right'],
				rows: [
					['register', '`/api/sync/register`', '5 per hour'],
					['auth', 'starts with `/api/sync/auth/`', '30 per minute']
				],
				lineIndex: 2
			},
			{ type: 'line', segment: { type: 'text', text: '', lineIndex: 6 } },
			{ type: 'line', segment: { type: 'text', text: 'After', lineIndex: 7 } }
		]);
	});

	it('keeps fenced code together and protects table-looking code', () => {
		expect(
			parseMarkdownBlocks(
				['```sh', '# comment', 'echo "| not a table |"', '```', 'after'].join('\n')
			)
		).toEqual([
			{ type: 'code', language: 'sh', code: '# comment\necho "| not a table |"', lineIndex: 0 },
			{ type: 'line', segment: { type: 'text', text: 'after', lineIndex: 4 } }
		]);
	});

	it('supports an unclosed fence without losing its source', () => {
		expect(parseMarkdownBlocks('```text\nnot closed')).toEqual([
			{ type: 'code', language: 'text', code: 'not closed', lineIndex: 0 }
		]);
	});

	it('does not turn malformed separators into tables and respects escaped pipes', () => {
		const malformed = parseMarkdownBlocks('| A | B |\n| - | no |');
		expect(malformed.every((block) => block.type === 'line')).toBe(true);

		const escapedPipe = parseMarkdownBlocks(
			'| A | B |\n| --- | --- |\n| one \\| two | `three | four` |'
		);
		expect(escapedPipe).toContainEqual({
			type: 'table',
			header: ['A', 'B'],
			alignments: ['left', 'left'],
			rows: [['one | two', '`three | four`']],
			lineIndex: 0
		});
	});

	it.each(['[ ] tea | milk', '- x | y'])('ends a table before the list line "%s"', (line) => {
		const blocks = parseMarkdownBlocks(`| A | B |\n| --- | --- |\n| 1 | 2 |\n${line}`);
		expect(blocks).toMatchObject([
			{ type: 'table', rows: [['1', '2']] },
			{ type: 'line', segment: { lineIndex: 3 } }
		]);
	});

	it('parses editor markdown blocks directly from line objects with end offsets', () => {
		const lines = [
			{ text: '# Title' },
			{ text: '```python' },
			{ text: 'print("hello")' },
			{ text: '```' },
			{ text: 'regular paragraph' },
			{ text: '| Col 1 | Col 2 |' },
			{ text: '| --- | --- |' },
			{ text: '| val 1 | val 2 |' }
		];
		const blocks = parseEditorMarkdownBlocks(lines);
		expect(blocks).toEqual([
			{
				type: 'code',
				language: 'python',
				lineIndex: 1,
				end: 4
			},
			{
				type: 'table',
				header: ['Col 1', 'Col 2'],
				alignments: ['left', 'left'],
				rows: [['val 1', 'val 2']],
				lineIndex: 5,
				end: 8
			}
		]);
	});
});

describe('code block tokenizer', () => {
	it('colors comments, flags, and quoted strings while preserving text', () => {
		expect(highlightCodeLine('# Reads the VAPID pair', 'sh')).toEqual([
			{ kind: 'comment', text: '# Reads the VAPID pair' }
		]);
		expect(highlightCodeLine('wrangler d1 --remote --command "SELECT 1"', 'sh')).toEqual([
			{ kind: 'plain', text: 'wrangler d1 ' },
			{ kind: 'flag', text: '--remote' },
			{ kind: 'plain', text: ' ' },
			{ kind: 'flag', text: '--command' },
			{ kind: 'plain', text: ' ' },
			{ kind: 'string', text: '"SELECT 1"' }
		]);
	});
});

describe('Markdown table formatting', () => {
	it('pads columns, fills the delimiter row, and keeps alignment markers', () => {
		expect(
			formatMarkdownTable([
				'| Tables | Are | Cool |',
				'|----------|:-------------:|------:|',
				'| col 1 is | left-aligned | $1600 |',
				'| col 3 is | right-aligned | $1 |'
			])
		).toEqual([
			'| Tables   |      Are      |  Cool |',
			'| -------- | :-----------: | ----: |',
			'| col 1 is |  left-aligned | $1600 |',
			'| col 3 is | right-aligned |    $1 |'
		]);
	});

	it('aligns emoji by display width and keeps escaped pipes and code spans intact', () => {
		const formatted = formatMarkdownTable([
			'| Service | Status | Note |',
			'| :-- | :-: | --- |',
			'| API | 🟢 Up | `a|b` |',
			'| Cache | 🟡 Slow | x \\| y |'
		]);

		expect(formatted).toEqual([
			'| Service |  Status | Note   |',
			'| :------ | :-----: | ------ |',
			'| API     |  🟢 Up  | `a|b`  |',
			'| Cache   | 🟡 Slow | x \\| y |'
		]);
		expect(parseMarkdownBlocks(formatted.join('\n'))[0]?.type).toBe('table');
	});

	it('counts zero-width spaces as zero columns when padding cells', () => {
		expect(
			formatMarkdownTable([
				'| Item | Value |',
				'| --- | --- |',
				'| foo\u200Bbar | 1 |',
				'| abcdef | 2 |'
			])
		).toEqual([
			'| Item   | Value |',
			'| ------ | ----- |',
			'| foo\u200Bbar | 1     |',
			'| abcdef | 2     |'
		]);
	});

	it('keeps cells from ragged rows instead of dropping them', () => {
		expect(formatMarkdownTable(['| a | b |', '| - | - |', '| 1 |', '| 1 | 2 | 3 |'])).toEqual([
			'| a | b |   |',
			'| - | - | - |',
			'| 1 |   |   |',
			'| 1 | 2 | 3 |'
		]);
	});

	it('locates cell content for caret placement', () => {
		const row = '| ab | c  |';
		expect(markdownTableCellRanges(row).map(({ start, end }) => row.slice(start, end))).toEqual([
			'ab',
			'c'
		]);
	});

	it('treats a closed pipe row as a table header, including one column', () => {
		expect(isMarkdownTableHeaderRow('| Name | Status |')).toBe(true);
		expect(isMarkdownTableHeaderRow('| Name |')).toBe(true);
		expect(isMarkdownTableHeaderRow('a | b')).toBe(false);
		expect(isMarkdownTableHeaderRow('| Name')).toBe(false);
	});

	it('parses a one-column table', () => {
		expect(parseMarkdownBlocks('| Name |\n| ---- |\n| tea  |')).toEqual([
			{
				type: 'table',
				header: ['Name'],
				alignments: ['left'],
				rows: [['tea']],
				lineIndex: 0
			}
		]);
	});
});
