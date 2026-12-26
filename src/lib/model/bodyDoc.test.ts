import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { BodyAuthor, isReadableBodyDoc, mergeBodies, replaceBodySnapshot } from './bodyDoc';

describe('note body documents', () => {
	it('keeps edits on a stored root text document in their existing history', () => {
		const doc = new Y.Doc();
		doc.getText('body').insert(0, 'shared');
		const base = {
			body: 'shared',
			bodyDoc: btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc)))
		};
		const phone = new BodyAuthor().edit('n', base, 'shared phone');
		const laptop = new BodyAuthor().edit('n', base, 'laptop shared');
		const merged = mergeBodies(phone, laptop);
		expect(merged.body).toBe('laptop shared phone');
		expect(mergeBodies(laptop, phone)).toEqual(merged);
		expect(isReadableBodyDoc(merged.bodyDoc, merged.body)).toBe(true);
	});

	it('merges edits from three writers into the same bytes in any order', () => {
		const base = new BodyAuthor().edit('n', { body: '' }, 'alpha\nbeta\ngamma');
		const one = new BodyAuthor().edit('n', base, 'ALPHA\nbeta\ngamma');
		const two = new BodyAuthor().edit('n', base, 'alpha\nbeta\ngamma\ndelta');
		const three = new BodyAuthor().edit('n', base, 'alpha\ngamma');

		const forward = mergeBodies(mergeBodies(one, two), three);
		const backward = mergeBodies(three, mergeBodies(two, one));
		expect(forward.body).toBe('ALPHA\ngamma\ndelta');
		expect(backward).toEqual(forward);
	});

	it('derives the same document for the same text on every device', () => {
		// Two devices first editing a note from before documents must not duplicate its text.
		const phone = new BodyAuthor().edit('n', { body: 'shared' }, 'shared, phone');
		const laptop = new BodyAuthor().edit('n', { body: 'shared' }, 'laptop: shared');
		expect(mergeBodies(phone, laptop).body).toBe('laptop: shared, phone');
	});

	it('keeps a readable document authoritative when its plain projection is stale', () => {
		const current = new BodyAuthor().edit('n', { body: '' }, 'first');
		const stale = { body: 'rewritten elsewhere', bodyDoc: current.bodyDoc };
		const forward = mergeBodies(stale, current);
		const backward = mergeBodies(current, stale);
		const replayed = mergeBodies(forward, stale);

		expect(forward.body).toBe('first');
		expect(backward).toEqual(forward);
		expect(replayed).toEqual(forward);
	});

	it('applies a full snapshot once and lets a later snapshot replace it', () => {
		const base = new BodyAuthor().edit('n', { body: '' }, 'base');
		const write = { time: 30, writer: 'snapshot' };
		const first = replaceBodySnapshot(base, 'ZZZ', write);
		const replayed = replaceBodySnapshot(first, 'ZZZ', write);

		expect(first.body).toBe('ZZZ');
		expect(replayed).toEqual(first);

		const cleared = replaceBodySnapshot(base, '', write);
		const clearedAgain = replaceBodySnapshot(cleared, '', write);
		const restored = replaceBodySnapshot(clearedAgain, 'again', { time: 40, writer: 'snapshot' });
		const oldReplay = replaceBodySnapshot(restored, '', write);

		expect(cleared.body).toBe('');
		expect(clearedAgain).toEqual(cleared);
		expect(restored.body).toBe('again');
		expect(oldReplay).toEqual(restored);
	});

	it('rebuilds an unreadable document from the text', () => {
		const broken = { body: 'text survives', bodyDoc: 'not-a-yjs-update' };
		expect(isReadableBodyDoc(broken.bodyDoc)).toBe(false);
		expect(mergeBodies(broken, broken).body).toBe('text survives');
	});

	it('never reuses a clock after a note lost what this author wrote', () => {
		const author = new BodyAuthor();
		const base = new BodyAuthor().edit('n', { body: '' }, 'base');
		const kept = author.edit('n', base, 'base + kept');
		// A replacement dropped `kept`; the next edit must not collide with it.
		const next = author.edit('n', base, 'base + next');
		expect(mergeBodies(kept, next).body).toContain('kept');
		expect(mergeBodies(kept, next).body).toContain('next');
	});
});

/** One body, and what each device makes of it before they hear of each other. */
function concurrent(base: string, ...edits: string[][]) {
	const shared = new BodyAuthor().edit('n', { body: '' }, base);
	return edits.map((steps) => {
		const author = new BodyAuthor();
		return steps.reduce((state, step) => author.edit('n', state, step), shared);
	});
}

function mergedBody(base: string, ...edits: string[][]): string {
	const [first, ...rest] = concurrent(base, ...edits);
	const merged = rest.reduce((state, copy) => mergeBodies(state, copy), first);
	expect(rest.reduceRight((state, copy) => mergeBodies(copy, state), first).body).toBe(merged.body);
	return merged.body;
}

describe('a task changed on two devices', () => {
	it('stays a task ticked once when both tick it', () => {
		expect(mergedBody('[ ] Milk\n[ ] Eggs', ['[x] Milk\n[ ] Eggs'], ['[x] Milk\n[ ] Eggs'])).toBe(
			'[x] Milk\n[ ] Eggs'
		);
		expect(mergedBody('  - [ ] Milk', ['  - [x] Milk'], ['  - [x] Milk'], ['  - [x] Milk'])).toBe(
			'  - [x] Milk'
		);
	});

	it('stays a task when both untick it', () => {
		expect(mergedBody('[x] Milk', ['[ ] Milk'], ['[ ] Milk'])).toBe('[ ] Milk');
	});

	it('keeps the tick when one device also took its own tick back', () => {
		expect(mergedBody('[ ] Milk', ['[x] Milk', '[ ] Milk'], ['[x] Milk'])).toBe('[x] Milk');
	});

	it('keeps what each device wrote on the same line', () => {
		expect(
			mergedBody('[ ] Milk', ['[x] Milk', '[x] Milk 2l'], ['[ ] Oat Milk', '[x] Oat Milk'])
		).toBe('[x] Oat Milk 2l');
	});

	it('stays a task when the words changed in the same save as its mark', () => {
		expect(mergedBody('- [x] buy two eggs', ['- [ ] milk'], ['- [ ] buy two eggs'])).toBe(
			'- [ ] milk'
		);
		expect(mergedBody('- [x] call Max', ['- [ ] call Max'], ['- [ ] '])).toBe('- [ ] ');
	});

	it('stays a task when one device syncs halfway through typing the tick', () => {
		expect(mergedBody('[ ] Milk', ['[x ] Milk'], ['[x] Milk'])).toBe('[x] Milk');
	});

	it('leaves brackets a person wrote, in code or out of it', () => {
		const written = '[xxx] rating\n[  ] wide\nend';
		expect(mergedBody(written, [`${written} A`], [`B ${written}`])).toBe(`B ${written} A`);
		// The same body, only older on one side: nothing was changed twice.
		const [, typed] = concurrent('[x] a', ['[x] a'], ['[xx] a']);
		expect(mergedBody('[x] a', [typed.body], ['[x] a'])).toBe('[xx] a');
		const code = '```\n[ ] a\n```';
		expect(mergedBody(code, ['```\n[x] a\n```'], ['```\n[x] a\n```'])).toBe('```\n[xx] a\n```');
	});

	it('stays a task below a line of inline code written with three backticks', () => {
		const ticked = '```npm i```\n- [x] a';
		expect(mergedBody('```npm i```\n- [ ] a', [ticked], [ticked])).toBe(ticked);
	});

	it('leaves such brackets alone when both devices edit their line', () => {
		expect(mergedBody('[xxx] rating', ['[xxx] star rating'], ['[xxx] rating 1'])).toBe(
			'[xxx] star rating 1'
		);
		expect(mergedBody('- [  ] wide', ['- [  ] very wide'], ['- [  ] wide gap'])).toBe(
			'- [  ] very wide gap'
		);
		// One device typed the second mark, the other one only the words after it.
		expect(mergedBody('[x] a', ['[xx] a'], ['[x] a b'])).toBe('[xx] a b');
	});

	it('reaches one document on every device, whatever they do and in whatever order they sync', async () => {
		const action = fc.record({
			device: fc.nat(2),
			from: fc.nat(2),
			line: fc.nat(3),
			kind: fc.constantFrom('toggle', 'type', 'sync', 'sync')
		});
		await fc.assert(
			fc.property(fc.array(action, { maxLength: 24 }), fc.boolean(), (actions, dash) => {
				const mark = dash ? '- [ ]' : '[ ]';
				const tasks = ['milk', 'eggs', 'bread'].map((word) => `${mark} ${word}`);
				// The last line has brackets a person filled in, which a toggle does not match.
				const base = [...tasks, `${dash ? '- ' : ''}[xxx] rating`].join('\n');
				const copies = concurrent(base, [base], [base], [base]);
				const authors = copies.map(() => new BodyAuthor());
				for (const { device, from, line, kind } of actions) {
					if (kind === 'sync') {
						const merged = mergeBodies(copies[device], copies[from]);
						expect(mergeBodies(copies[from], copies[device])).toEqual(merged);
						// Merging again what is already in changes nothing, so no device uploads it again.
						expect(mergeBodies(merged, copies[from])).toEqual(merged);
						copies[device] = merged;
						continue;
					}
					const lines = copies[device].body.split('\n');
					if (kind === 'type') lines[line] += ` ${device}`;
					else
						lines[line] = lines[line].replace(/\[([ x]?)\]/, (_, tick) =>
							tick === 'x' ? '[ ]' : '[x]'
						);
					copies[device] = authors[device].edit('n', copies[device], lines.join('\n'));
				}
				for (let round = 0; round < 3; round++)
					for (let device = 0; device < 3; device++)
						copies[device] = mergeBodies(copies[device], copies[(device + 1) % 3]);
				expect(copies[1]).toEqual(copies[0]);
				expect(copies[2]).toEqual(copies[0]);
				const lines = copies[0].body.split('\n');
				expect(lines).toHaveLength(4);
				expect(lines.pop()).toMatch(/^(?:- )?\[xxx\] rating( \d)*$/);
				for (const text of lines) expect(text).toMatch(/^(?:- )?\[[ x]?\] \w+( \d)*$/);
			}),
			{ numRuns: 300 }
		);
	});
});

describe('a save that changes several lines', () => {
	const LINES = ['first:', 'middle', 'last:'];
	const stored = [...LINES, '- [ ] Milk'].join('\n');
	const typed = (line: number, text: string) =>
		[...LINES.map((row, index) => (index === line ? row + text : row)), '[ ] Milk'].join('\n');

	it('loses no typed character to the same rewrite of a line on another device', async () => {
		const words = fc
			.array(fc.constantFrom('the', 'quick', '- [', 'a', '[ ]', 'x'), {
				minLength: 1,
				maxLength: 9
			})
			.map((parts) => ` ${parts.join(' ')}`);
		await fc.assert(
			fc.property(words, words, (one, two) => {
				expect(mergedBody(stored, [typed(0, one)], [typed(2, two)])).toBe(
					[`first:${one}`, 'middle', `last:${two}`, '[ ] Milk'].join('\n')
				);
			}),
			{ numRuns: 300 }
		);
	});

	it('keeps a sentence typed on an empty line above such a line', () => {
		const said = 'THE QUICK BROWN FOX';
		expect(mergedBody('a\n\n- [ ] Milk', [`a\n${said}\n[ ] Milk`], ['a!\n\n[ ] Milk'])).toBe(
			`a!\n${said}\n[ ] Milk`
		);
	});

	it('keeps an edit inside a line that the other device split, joined or moved', () => {
		expect(mergedBody('a\nalpha beta\nz', ['a\nalpha\nbeta\nz'], ['a\nalpha beXta\nz'])).toBe(
			'a\nalpha\nbeXta\nz'
		);
		expect(mergedBody('a\nalpha\nbeta\nz', ['a\nalphabeta\nz'], ['a\nalpha\nbeXta\nz'])).toBe(
			'a\nalphabeXta\nz'
		);
		expect(mergedBody('milk\neggs\nbread', ['eggs\nbread\nmilk'], ['milk\neggXs\nbread'])).toBe(
			'eggXs\nbread\nmilk'
		);
	});

	it('keeps text typed at the end of a line out of a line added below it', () => {
		// Which of two insertions at one place comes first is up to the devices' random ids.
		for (let run = 0; run < 20; run++)
			expect(
				mergedBody('milk\neggs\nbread', ['milk\njam\neggs\nbread'], ['milk 2l\neggs\nbread'])
			).toBe('milk 2l\njam\neggs\nbread');
	});

	it('writes exactly the text it was given', async () => {
		const text = fc
			.array(fc.constantFrom('a', 'b', ' ', '\n', '[', ']', 'x', '👋', '- [ ] '), { maxLength: 24 })
			.map((parts) => parts.join(''));
		await fc.assert(
			fc.property(text, text, (from, to) => {
				const [edited] = concurrent(from, [to]);
				expect(isReadableBodyDoc(edited.bodyDoc, to)).toBe(true);
			}),
			{ numRuns: 500 }
		);
	});
});
