import { describe, expect, it } from 'vitest';
import { mapRowSpan, rangePieces, type DrawnBlock } from './rangePieces.js';

describe('selection after a synced edit', () => {
	it('keeps both ends on unchanged rows following an insertion', () => {
		const range = { start: { line: 1, offset: 0 }, end: { line: 2, offset: 3 } };
		const rows = ['Shopping', 'Milk', 'Tea'];
		expect(mapRowSpan(range, rows, ['Shopping', 'Monday', 'Milk', 'Tea'])).toEqual({
			start: { line: 2, offset: 0 },
			end: { line: 3, offset: 3 }
		});
	});

	it('excludes inserted text at both edges of a selection and follows an insertion at a caret', () => {
		const start = { line: 0, offset: 0 };
		const end = { line: 0, offset: 4 };
		expect(mapRowSpan({ start, end }, ['Milk'], ['Oat Milk today'])).toEqual({
			start: { line: 0, offset: 4 },
			end: { line: 0, offset: 8 }
		});
		const caret = { line: 0, offset: 4 };
		expect(mapRowSpan({ start, end: start }, ['Milk'], ['Oat Milk'])).toEqual({
			start: caret,
			end: caret
		});
	});

	it('lands at the new end if the final paragraph disappears', () => {
		const point = { line: 1, offset: 3 };
		const end = { line: 0, offset: 4 };
		expect(mapRowSpan({ start: point, end: point }, ['Milk', 'Tea'], ['Milk'])).toEqual({
			start: end,
			end
		});
	});
});

type Point = [line: number, offset: number];

/** Pieces written as `line:offset-line:offset`, so a whole case reads on one line. */
function pieces(rows: string[], blocks: DrawnBlock[], from: Point, to: Point): string[] {
	return rangePieces(
		{ start: { line: from[0], offset: from[1] }, end: { line: to[0], offset: to[1] } },
		rows,
		blocks
	).map(
		(piece) => `${piece.start.line}:${piece.start.offset}-${piece.end.line}:${piece.end.offset}`
	);
}

describe('rangePieces around a code block', () => {
	const rows = ['above', '```js', 'const a = 1;', 'const b = 2;', '```', 'below'];
	const blocks: DrawnBlock[] = [{ type: 'code', lineIndex: 1, end: 5 }];
	const split = (from: Point, to: Point) => pieces(rows, blocks, from, to);

	it('returns a range no fence splits as itself', () => {
		expect(split([0, 1], [0, 3])).toEqual(['0:1-0:3']);
		expect(split([2, 0], [3, 12])).toEqual(['2:0-3:12']);
		expect(split([0, 0], [5, 5])).toEqual(['0:0-5:5']);
	});

	it('has nothing for an empty range or one that holds only a fence', () => {
		expect(split([0, 3], [0, 3])).toEqual([]);
		expect(split([2, 2], [0, 2])).toEqual([]);
		expect(split([0, 5], [2, 0])).toEqual([]);
	});

	it('splits at a fence the range crosses without taking all the code', () => {
		expect(split([0, 2], [2, 2])).toEqual(['0:2-0:5', '2:0-2:2']);
		expect(split([0, 2], [3, 11])).toEqual(['0:2-0:5', '2:0-3:11']);
		expect(split([3, 6], [5, 2])).toEqual(['3:6-3:12', '5:0-5:2']);
	});

	it('widens to the fences when the range takes all the code and a row beyond it', () => {
		expect(split([0, 2], [3, 12])).toEqual(['0:2-4:3']);
		expect(split([2, 0], [5, 2])).toEqual(['1:0-5:2']);
	});

	it('counts the last row of an unclosed block as code', () => {
		const unclosed = ['a', '```', 'x', 'y'];
		const block: DrawnBlock[] = [{ type: 'code', lineIndex: 1, end: 4 }];
		expect(pieces(unclosed, block, [0, 0], [3, 0])).toEqual(['0:0-0:1', '2:0-3:0']);
		expect(pieces(unclosed, block, [0, 0], [3, 1])).toEqual(['0:0-3:1']);
	});

	it('keeps an empty row between two blocks as a piece of its own', () => {
		const two = ['```', 'aa', '```', '', '```', 'cc', '```'];
		const both: DrawnBlock[] = [
			{ type: 'code', lineIndex: 0, end: 3 },
			{ type: 'code', lineIndex: 4, end: 7 }
		];
		expect(pieces(two, both, [1, 1], [5, 1])).toEqual(['1:1-1:2', '3:0-3:0', '5:0-5:1']);
	});

	it('returns a selection wholly inside one fence row as itself', () => {
		expect(split([1, 0], [1, 5])).toEqual(['1:0-1:5']);
		expect(split([1, 3], [1, 5])).toEqual(['1:3-1:5']);
		expect(split([4, 0], [4, 3])).toEqual(['4:0-4:3']);
	});

	it('treats a bodyless fence pair as whole only when both fences are covered', () => {
		const bare = ['above', '```', '```', 'below'];
		const block: DrawnBlock[] = [{ type: 'code', lineIndex: 1, end: 3 }];
		expect(pieces(bare, block, [1, 0], [1, 3])).toEqual(['1:0-1:3']);
		expect(pieces(bare, block, [2, 0], [2, 3])).toEqual(['2:0-2:3']);
		expect(pieces(bare, block, [0, 2], [1, 2])).toEqual(['0:2-0:5']);
		expect(pieces(bare, block, [1, 0], [2, 3])).toEqual(['1:0-2:3']);
		expect(pieces(bare, block, [0, 2], [3, 2])).toEqual(['0:2-3:2']);
	});
});

describe('rangePieces around a table', () => {
	const rows = ['above', '| a | b |', '| - | - |', '| c | d |', 'below'];
	const blocks: DrawnBlock[] = [{ type: 'table', lineIndex: 1, end: 4 }];
	const split = (from: Point, to: Point) => pieces(rows, blocks, from, to);

	it('returns a range inside one cell as itself', () => {
		expect(split([1, 2], [1, 3])).toEqual(['1:2-1:3']);
	});

	it('preserves empty columns between selected cell values', () => {
		const rows = ['|a|b|c|d|', '|-|-|-|-|', '|x|||y|'];
		expect(pieces(rows, [{ type: 'table', lineIndex: 0, end: 3 }], [2, 1], [2, 6])).toEqual([
			'2:1-2:2',
			'2:3-2:3',
			'2:4-2:4',
			'2:5-2:6'
		]);
	});

	it('gives one piece per cell, never the pipes or the delimiter row', () => {
		expect(split([1, 2], [1, 7])).toEqual(['1:2-1:3', '1:6-1:7']);
		expect(split([0, 2], [1, 3])).toEqual(['0:2-0:5', '1:2-1:3']);
		expect(split([3, 2], [4, 2])).toEqual(['3:2-3:3', '3:6-3:7', '4:0-4:2']);
	});

	it('widens to the whole table from the start of its first cell to the end of its last', () => {
		expect(split([1, 2], [3, 7])).toEqual(['1:0-3:9']);
		expect(split([1, 0], [3, 9])).toEqual(['1:0-3:9']);
		expect(split([0, 2], [4, 2])).toEqual(['0:2-4:2']);
	});

	it('gives only the selected cells of a range that starts or ends inside the table', () => {
		expect(split([1, 3], [3, 3])).toEqual(['1:6-1:7', '3:2-3:3']);
		expect(split([1, 2], [3, 3])).toEqual(['1:2-1:3', '1:6-1:7', '3:2-3:3']);
		expect(split([1, 3], [3, 7])).toEqual(['1:6-1:7', '3:2-3:3', '3:6-3:7']);
	});

	it('ends a table that has no rows yet at its header', () => {
		const header: DrawnBlock[] = [{ type: 'table', lineIndex: 1, end: 3 }];
		expect(pieces(rows.slice(0, 3), header, [1, 2], [1, 7])).toEqual(['1:0-2:9']);
		expect(pieces(rows.slice(0, 3), header, [1, 2], [1, 6])).toEqual(['1:2-1:3']);
	});

	it('ends a table whose last row has no cell at the end of that row', () => {
		const lonePipe = ['| a | b |', '| - | - |', '| c | d |', '|'];
		const block: DrawnBlock[] = [{ type: 'table', lineIndex: 0, end: 4 }];
		expect(pieces(lonePipe, block, [0, 2], [0, 3])).toEqual(['0:2-0:3']);
		expect(pieces(lonePipe, block, [0, 2], [2, 7])).toEqual([
			'0:2-0:3',
			'0:6-0:7',
			'2:2-2:3',
			'2:6-2:7'
		]);
		expect(pieces(lonePipe, block, [0, 2], [3, 1])).toEqual(['0:0-3:1']);
	});

	it('takes the text of the only cell of a table as text, and the table only from beyond it', () => {
		const single = ['x', '| Name |', '| ---- |', ''];
		const block: DrawnBlock[] = [{ type: 'table', lineIndex: 1, end: 3 }];
		expect(pieces(single, block, [1, 2], [1, 6])).toEqual(['1:2-1:6']);
		expect(pieces(single, block, [1, 0], [1, 6])).toEqual(['1:0-2:8']);
		expect(pieces(single, block, [1, 2], [1, 8])).toEqual(['1:0-2:8']);
		expect(pieces(single, block, [0, 1], [1, 6])).toEqual(['0:1-2:8']);
	});
});
