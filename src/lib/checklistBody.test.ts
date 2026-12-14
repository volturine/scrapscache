import { describe, expect, it } from 'vitest';
import {
	adjustTextIndent,
	formatBulletLine,
	formatCheckLine,
	noteToPlainText,
	parseBody,
	parseBulletLine,
	parseCheckLine,
	splitPastedHeading,
	toggleLineAt
} from './checklistBody';
import type { Note } from './types';

function plainNote(partial: Partial<Note> = {}): Note {
	return {
		id: 'n',
		title: 'Trip',
		body: 'packing list',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: [],
		images: [],
		...partial
	};
}

describe('noteToPlainText export', () => {
	it('copies a wrapped URL as the one link the note shows', () => {
		expect(noteToPlainText(plainNote({ body: 'https://shop.example/item?\n_id=abc' }))).toBe(
			'# Trip\nhttps://shop.example/item?_id=abc'
		);
	});

	it('exports the title as a top-level markdown heading', () => {
		expect(noteToPlainText(plainNote())).toBe('# Trip\npacking list');
	});

	it('exports a title-only note as a heading without an empty body line', () => {
		expect(noteToPlainText(plainNote({ body: '' }))).toBe('# Trip');
	});

	it('exports a body-only note without a heading', () => {
		expect(noteToPlainText(plainNote({ title: '' }))).toBe('packing list');
	});

	it('counts the photos instead of printing their marker lines', () => {
		const image = { id: 'p1', mime: 'image/webp', dataUrl: '', name: 'beach.webp', createdAt: 1 };
		expect(
			noteToPlainText(
				plainNote({
					body: 'packing list\n![beach.webp](photo:p1)\nsunscreen',
					images: [image]
				})
			)
		).toBe('# Trip\npacking list\nsunscreen\n[1 image(s)]');
	});

	it('keeps a link apart from the line after a photo', () => {
		const image = { id: 'p1', mime: 'image/webp', dataUrl: '', name: 'beach.webp', createdAt: 1 };
		expect(
			noteToPlainText(
				plainNote({
					title: '',
					body: 'https://shop.example/summer-\n![beach.webp](photo:p1)\nParking',
					images: [image]
				})
			)
		).toBe('https://shop.example/summer-\nParking\n[1 image(s)]');
	});
});

describe('splitPastedHeading', () => {
	it('round-trips a copied note into title and body', () => {
		expect(splitPastedHeading('# Trip\npacking list')).toEqual({
			title: 'Trip',
			body: 'packing list'
		});
	});

	it('splits a heading-only paste with an empty body', () => {
		expect(splitPastedHeading('# Solo')).toEqual({ title: 'Solo', body: '' });
	});

	it('splits CRLF text from a Windows clipboard', () => {
		expect(splitPastedHeading('# Trip\r\npacking list\r\nsocks')).toEqual({
			title: 'Trip',
			body: 'packing list\nsocks'
		});
	});

	it('skips blank lines around the heading of a markdown file', () => {
		expect(splitPastedHeading('\n# Trip\n\npacking list\n\nsocks')).toEqual({
			title: 'Trip',
			body: 'packing list\n\nsocks'
		});
	});

	it('requires the first line to be a top-level heading', () => {
		expect(splitPastedHeading('plain first line\n## Not a doc heading')).toBeNull();
		expect(splitPastedHeading('## Subhead without the h1\nbody')).toBeNull();
	});
});

describe('checklist indent / sub-tasks', () => {
	it('parses indented checklist lines as nested tasks', () => {
		const body = ['[ ] parent', '  [ ] child', '    [x] deep', 'plain'].join('\n');
		expect(parseBody(body)).toEqual([
			{ type: 'check', checked: false, text: 'parent', indent: 0, lineIndex: 0 },
			{ type: 'check', checked: false, text: 'child', indent: 1, lineIndex: 1 },
			{ type: 'check', checked: true, text: 'deep', indent: 2, lineIndex: 2 },
			{ type: 'text', text: 'plain', lineIndex: 3 }
		]);
	});

	it('round-trips indent through format/parse', () => {
		const line = formatCheckLine(2, true, 'nested');
		expect(line).toBe('    [x] nested');
		expect(parseCheckLine(line)).toEqual({ indent: 2, checked: true, text: 'nested' });
	});

	it('preserves indent when toggling and completes the parent', () => {
		const body = ['[ ] a', '  [ ] b'].join('\n');
		expect(toggleLineAt(body, 1)).toBe(['[x] a', '  [x] b'].join('\n'));
	});
});

describe('markdown bullet lines', () => {
	it('parses standard markdown bullet markers as bullet segments', () => {
		const body = ['- dash', '* star', '+ plus', '• dot', 'plain - not a bullet'].join('\n');
		expect(parseBody(body)).toEqual([
			{ type: 'bullet', text: 'dash', indent: 0, lineIndex: 0 },
			{ type: 'bullet', text: 'star', indent: 0, lineIndex: 1 },
			{ type: 'bullet', text: 'plus', indent: 0, lineIndex: 2 },
			{ type: 'bullet', text: 'dot', indent: 0, lineIndex: 3 },
			{ type: 'text', text: 'plain - not a bullet', lineIndex: 4 }
		]);
	});

	it('parses indented bullets as nested and keeps checklist lines ahead of bullets', () => {
		const body = ['- parent', '  - child', '- [ ] task', '[ ] plain task'].join('\n');
		expect(parseBody(body)).toEqual([
			{ type: 'bullet', text: 'parent', indent: 0, lineIndex: 0 },
			{ type: 'bullet', text: 'child', indent: 1, lineIndex: 1 },
			{ type: 'check', checked: false, text: 'task', indent: 0, lineIndex: 2 },
			{ type: 'check', checked: false, text: 'plain task', indent: 0, lineIndex: 3 }
		]);
	});

	it('round-trips bullets through format/parse', () => {
		const line = formatBulletLine(2, 'nested');
		expect(line).toBe('    - nested');
		expect(parseBulletLine(line)).toEqual({ indent: 2, text: 'nested' });
	});
});

describe('plain-text segment indent', () => {
	it('indents and outdents a line by two spaces', () => {
		expect(adjustTextIndent('Hello', 1)).toEqual({ text: '  Hello', offsetDelta: 2 });
		expect(adjustTextIndent('  Hello', -1)).toEqual({ text: 'Hello', offsetDelta: -2 });
	});

	it('outdents a leading tab or leftover space', () => {
		expect(adjustTextIndent('\tHello', -1)).toEqual({ text: 'Hello', offsetDelta: -1 });
		expect(adjustTextIndent(' Hello', -1)).toEqual({ text: 'Hello', offsetDelta: -1 });
	});

	it('stops at the maximum indent and at the left edge', () => {
		expect(adjustTextIndent('Hello', -1)).toEqual({ text: 'Hello', offsetDelta: 0 });
		expect(adjustTextIndent('        Hello', 1, 4)).toEqual({
			text: '        Hello',
			offsetDelta: 0
		});
	});

	it('allows twenty indent levels by default', () => {
		let text = 'Hello';
		for (let level = 0; level < 20; level++) {
			const next = adjustTextIndent(text, 1);
			expect(next.offsetDelta).toBe(2);
			text = next.text;
		}
		expect(text).toBe(`${'  '.repeat(20)}Hello`);
		expect(adjustTextIndent(text, 1)).toEqual({ text, offsetDelta: 0 });
	});
});

describe('checklist toggle propagation', () => {
	const body = ['[ ] parent', '  [ ] a', '  [ ] b', '[ ] other'].join('\n');

	it.each(['', '# Work', 'paragraph'])('stops propagation in both directions at %j', (gap) => {
		const separate = `[ ] parent\n${gap}\n  [ ] child`;
		expect(toggleLineAt(separate, 0)).toBe(`[x] parent\n${gap}\n  [ ] child`);
		expect(toggleLineAt(separate, 2)).toBe(`[ ] parent\n${gap}\n  [x] child`);
		expect(toggleLineAt(`[x] parent\n${gap}\n  [x] child`, 2)).toBe(
			`[x] parent\n${gap}\n  [ ] child`
		);
	});

	it('completes all sub-tasks when the main task is completed', () => {
		expect(toggleLineAt(body, 0)).toBe(
			['[x] parent', '  [x] a', '  [x] b', '[ ] other'].join('\n')
		);
	});

	it('completes the main task when all sub-tasks are completed', () => {
		let next = body;
		next = toggleLineAt(next, 1);
		expect(next).toBe(['[ ] parent', '  [x] a', '  [ ] b', '[ ] other'].join('\n'));
		next = toggleLineAt(next, 2);
		expect(next).toBe(['[x] parent', '  [x] a', '  [x] b', '[ ] other'].join('\n'));
	});

	it('leaves sub-task state untouched when completing a task with no sub-tasks', () => {
		expect(toggleLineAt(body, 3)).toBe(
			['[ ] parent', '  [ ] a', '  [ ] b', '[x] other'].join('\n')
		);
	});

	it('does not complete the parent while any sub-task is unchecked', () => {
		const partial = ['[ ] parent', '  [x] a', '  [ ] b', '  [ ] c'].join('\n');
		const next = toggleLineAt(partial, 2);
		expect(next).toBe(['[ ] parent', '  [x] a', '  [x] b', '  [ ] c'].join('\n'));
	});

	it('unchecks the main task when a sub-task is unchecked', () => {
		const done = ['[x] parent', '  [x] a', '  [x] b', '[ ] other'].join('\n');
		expect(toggleLineAt(done, 2)).toBe(
			['[ ] parent', '  [x] a', '  [ ] b', '[ ] other'].join('\n')
		);
	});
});
