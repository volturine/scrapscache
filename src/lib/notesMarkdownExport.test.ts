import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { parseCheckLine } from '#lib/checklistBody.js';
import type { Note, NoteImage } from '#lib/types.js';
import { buildNoteMarkdownFile, buildNotesMarkdownZip } from './notesMarkdownExport.js';

function note(overrides: Partial<Note> = {}): Note {
	return {
		id: 'note-id',
		title: 'Trip',
		body: 'A **readable** note.',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: [],
		...overrides
	};
}

function attachment(overrides: Partial<NoteImage> = {}): NoteImage {
	return {
		id: 'attachment-id',
		name: 'map.png',
		mime: 'image/png',
		dataUrl: 'data:image/png;base64,AQID',
		createdAt: 1,
		...overrides
	};
}

describe('Markdown notes export', () => {
	it('puts notes and linked attachments in the notes folder', async () => {
		const zip = await buildNotesMarkdownZip([
			note({
				images: [
					{
						id: 'attachment-id',
						name: 'map.png',
						mime: 'image/png',
						dataUrl: 'data:image/png;base64,AQID',
						createdAt: 1
					}
				]
			})
		]);
		const files = unzipSync(zip);

		expect(Object.keys(files).sort()).toEqual(['notes/Trip.md', 'notes/attachments/Trip-map.png']);
		expect(strFromU8(files['notes/Trip.md']!)).toContain('# Trip\n\nA **readable** note.');
		expect(strFromU8(files['notes/Trip.md']!)).toContain('![map.png](attachments/Trip-map.png)');
		expect(files['notes/attachments/Trip-map.png']).toEqual(new Uint8Array([1, 2, 3]));
	});

	it('keeps duplicate note titles as distinct files', async () => {
		const zip = await buildNotesMarkdownZip([note(), note({ id: 'note-two' })]);
		const files = unzipSync(zip);

		expect(Object.keys(files).sort()).toEqual(['notes/Trip-2.md', 'notes/Trip.md']);
	});

	it('gives titles that differ only in case files a Mac or Windows disk keeps apart', async () => {
		const zip = await buildNotesMarkdownZip([
			note({ title: 'Todo', images: [attachment({ name: 'Map.png' })] }),
			note({ title: 'TODO', images: [attachment({ name: 'map.png' })] }),
			note({ title: 'todo-2' })
		]);
		const names = Object.keys(unzipSync(zip));

		expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length);
		expect(names).toContain('notes/Todo.md');
		expect(names).toContain('notes/TODO-2.md');
	});

	it('keeps every file name short enough for a disk, with its extension', async () => {
		const zip = await buildNotesMarkdownZip(
			['long '.repeat(60), '買い物'.repeat(100)].flatMap((title) => [
				note({ title, images: [attachment({ name: `${'写真'.repeat(100)}.png` })] }),
				note({ title })
			])
		);
		const names = Object.keys(unzipSync(zip)).map((path) => path.split('/').at(-1)!);

		expect(names).toHaveLength(6);
		for (const name of names) {
			expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(255);
			expect(name).toMatch(/\.(md|png)$/);
			expect(name).not.toContain('\ufffd');
		}
		// Cut from a row of dots, it is still a name: a file called only `.md` is hidden.
		const dots = await buildNoteMarkdownFile(note({ title: '. '.repeat(80) }));
		expect(dots.name).toMatch(/^[^.].*\.md$/);
	});

	it('names files in the script of their titles', async () => {
		const titles = ['Список покупок', '買い物リスト', 'Łódź trip', 'हिन्दी'];
		const zip = await buildNotesMarkdownZip(titles.map((title) => note({ title })));

		expect(Object.keys(unzipSync(zip)).sort()).toEqual(
			[
				'notes/Список-покупок.md',
				'notes/買い物リスト.md',
				'notes/Łódź-trip.md',
				'notes/हिन्दी.md'
			].sort()
		);
		expect((await buildNoteMarkdownFile(note({ title: '買い物' }))).name).toBe('買い物.md');
		expect((await buildNoteMarkdownFile(note({ title: '🎉🎉' }))).name).toBe('Untitled.md');
	});

	it('keeps the extension of an attachment whose name has nothing a file name takes', async () => {
		const file = await buildNoteMarkdownFile(note({ images: [attachment({ name: '🎉.png' })] }));
		expect(Object.keys(unzipSync(new Uint8Array(await file.arrayBuffer())))).toContain(
			'Trip/attachments/Trip-attachment-1.png'
		);
	});

	it('fails instead of silently omitting an attachment with unavailable bytes', async () => {
		await expect(
			buildNotesMarkdownZip([
				note({
					images: [
						{
							id: 'missing',
							name: 'missing.pdf',
							mime: 'application/pdf',
							dataUrl: '',
							createdAt: 1
						}
					]
				})
			])
		).rejects.toThrow('Could not read an attachment');
	});

	it('writes check rows as task list items and a placed photo as a link in its place', async () => {
		const zip = await buildNotesMarkdownZip([
			note({
				body: '[ ] Passport\n![map.png](photo:attachment-id)',
				images: [attachment()]
			})
		]);
		const markdown = strFromU8(unzipSync(zip)['notes/Trip.md']!);

		expect(markdown).toBe('# Trip\n\n- [ ] Passport\n\n![map.png](attachments/Trip-map.png)\n');
	});
});

describe('Markdown note export', () => {
	it('exports one note without attachments as a Markdown file', async () => {
		const file = await buildNoteMarkdownFile(note({ body: '[ ] Passport\n  [x] Copy' }));

		expect(file.name).toBe('Trip.md');
		expect(file.type).toBe('text/markdown');
		expect(await file.text()).toBe('# Trip\n\n- [ ] Passport\n  - [x] Copy\n');
	});

	it('writes check rows the app still reads', async () => {
		const rows = ['[ ] Passport', '  [x] Copy of passport', '    [X] Stamp', '[ ] '];
		const file = await buildNoteMarkdownFile(note({ title: '', body: rows.join('\n') }));
		const exported = (await file.text()).trimEnd().split('\n');

		expect(exported.map(parseCheckLine)).toEqual(rows.map(parseCheckLine));
		expect(exported.every((row) => /^ *- \[[x ]\] /.test(`${row} `))).toBe(true);

		const loose = await buildNoteMarkdownFile(note({ title: '', body: '[] x\n- [ ] x' }));
		expect(await loose.text()).toBe('- [ ] x\n- [ ] x\n');
	});

	it('leaves code blocks as written', async () => {
		const body = '```\n[ ] not a task\n![x](photo:p)\n```';
		const file = await buildNoteMarkdownFile(note({ body }));

		expect(await file.text()).toBe(`# Trip\n\n${body}\n`);
	});

	it('ends a code block the body leaves open before the attachments section', async () => {
		const markdownOf = async (body: string) => {
			const file = await buildNoteMarkdownFile(note({ body, images: [attachment()] }));
			return strFromU8(unzipSync(new Uint8Array(await file.arrayBuffer()))['Trip/Trip.md']!);
		};
		const section = '## Attachments\n\n![map.png](attachments/Trip-map.png)\n';

		expect(await markdownOf('```js\nconst a = 1;')).toBe(
			`# Trip\n\n\`\`\`js\nconst a = 1;\n\`\`\`\n\n${section}`
		);
		expect(await markdownOf('~~~~\nconst a = 1;\n```')).toBe(
			`# Trip\n\n~~~~\nconst a = 1;\n\`\`\`\n~~~~\n\n${section}`
		);
		expect(await markdownOf('```js\nconst a = 1;\n```')).toBe(
			`# Trip\n\n\`\`\`js\nconst a = 1;\n\`\`\`\n\n${section}`
		);
		// Indented, as a block may stand at the margin or in a list item, the end is indented alike.
		expect(await markdownOf('  ```js\nconst a = 1;')).toBe(
			`# Trip\n\n  \`\`\`js\nconst a = 1;\n  \`\`\`\n\n${section}`
		);
		expect(await markdownOf('[ ] Install\n  ```sh\n  npm install')).toBe(
			`# Trip\n\n- [ ] Install\n  \`\`\`sh\n  npm install\n  \`\`\`\n\n${section}`
		);
		// A row indented less than a list item's block ends the item and the block with it.
		expect(await markdownOf('- Setup\n  ```sh\n  npm install\n\nOutside the list.')).toBe(
			`# Trip\n\n- Setup\n  \`\`\`sh\n  npm install\n\nOutside the list.\n\n${section}`
		);
		expect(await markdownOf('- Setup\n  ```sh\n  npm install\n[ ] Check')).toBe(
			`# Trip\n\n- Setup\n  \`\`\`sh\n  npm install\n- [ ] Check\n\n${section}`
		);
		// The item's text starts where its marker ends, also across rows that continue it.
		expect(await markdownOf('- Setup\n  more\n   ```text\nOutside')).toBe(
			`# Trip\n\n- Setup\n  more\n   \`\`\`text\nOutside\n\n${section}`
		);
		expect(await markdownOf('- Setup\n   ```text\n  [ ] literal')).toBe(
			`# Trip\n\n- Setup\n   \`\`\`text\n  [ ] literal\n   \`\`\`\n\n${section}`
		);
		expect(await markdownOf('- Setup\n  - nested\n  ```text\n  code')).toBe(
			`# Trip\n\n- Setup\n  - nested\n  \`\`\`text\n  code\n  \`\`\`\n\n${section}`
		);
		// A list marker in code above is code, not the item a later block belongs to.
		expect(await markdownOf('```text\n- sample\n  ```\n   ```text\n[ ] literal')).toBe(
			`# Trip\n\n\`\`\`text\n- sample\n  \`\`\`\n   \`\`\`text\n[ ] literal\n   \`\`\`\n\n${section}`
		);
		expect(await markdownOf('- Setup\n  ```sh\n  npm install\n```\nraw')).toBe(
			`# Trip\n\n- Setup\n  \`\`\`sh\n  npm install\n\`\`\`\nraw\n\`\`\`\n\n${section}`
		);
	});

	it('leaves an open code block as written when nothing follows the body', async () => {
		const file = await buildNoteMarkdownFile(note({ body: '```js\nconst a = 1;' }));

		expect(await file.text()).toBe('# Trip\n\n```js\nconst a = 1;\n');
	});

	it('puts a placed photo where its marker stands and lists only the rest', async () => {
		const file = await buildNoteMarkdownFile(
			note({
				body: 'Before\n![lake.png](photo:img-1)\nAfter',
				images: [
					attachment({ id: 'img-1', name: 'lake.png' }),
					attachment({ id: 'img-2', name: 'shore.png' }),
					attachment({ id: 'pdf-1', name: 'Ticket.pdf', mime: 'application/pdf' })
				]
			})
		);
		const markdown = strFromU8(
			unzipSync(new Uint8Array(await file.arrayBuffer()))['Trip/Trip.md']!
		);

		expect(markdown).toBe(
			'# Trip\n\nBefore\n\n![lake.png](attachments/Trip-lake.png)\n\nAfter\n\n' +
				'## Attachments\n\n![shore.png](attachments/Trip-shore.png)\n' +
				'- [Ticket.pdf](attachments/Trip-Ticket.pdf)\n'
		);
	});

	it('keeps photos that follow one another apart without stacking blank lines', async () => {
		const file = await buildNoteMarkdownFile(
			note({
				body: '- bullet\n![a.png](photo:a)\n![gone](photo:gone)\n![b.png](photo:b)\n\nEnd',
				images: [attachment({ id: 'a', name: 'a.png' }), attachment({ id: 'b', name: 'b.png' })]
			})
		);
		const markdown = strFromU8(
			unzipSync(new Uint8Array(await file.arrayBuffer()))['Trip/Trip.md']!
		);

		expect(markdown).toBe(
			'# Trip\n\n- bullet\n\n![a.png](attachments/Trip-a.png)\n\n' +
				'![b.png](attachments/Trip-b.png)\n\nEnd\n'
		);
	});

	it('drops the marker of a photo the note no longer has', async () => {
		const file = await buildNoteMarkdownFile(note({ body: 'a\n![gone](photo:gone)\nb' }));

		expect(file.name).toBe('Trip.md');
		expect(await file.text()).toBe('# Trip\n\na\nb\n');
	});

	it('exports a note with attachments as a zip laid out like the workspace export', async () => {
		const withAttachment = note({
			body: '[ ] Pack\n![map.png](photo:attachment-id)',
			images: [attachment()]
		});
		const file = await buildNoteMarkdownFile(withAttachment);
		const single = unzipSync(new Uint8Array(await file.arrayBuffer()));
		const workspace = unzipSync(await buildNotesMarkdownZip([withAttachment]));

		expect(file.name).toBe('Trip.zip');
		expect(file.type).toBe('application/zip');
		expect(Object.keys(single).sort()).toEqual(['Trip/Trip.md', 'Trip/attachments/Trip-map.png']);
		expect(single['Trip/attachments/Trip-map.png']).toEqual(new Uint8Array([1, 2, 3]));
		expect(strFromU8(single['Trip/Trip.md']!)).toBe(strFromU8(workspace['notes/Trip.md']!));
	});

	it("names an untitled note's file without inventing a heading", async () => {
		const untitled = await buildNoteMarkdownFile(note({ title: '  ', body: 'only body' }));
		expect(untitled.name).toBe('Untitled.md');
		expect(await untitled.text()).toBe('only body\n');

		const punctuated = await buildNoteMarkdownFile(note({ title: 'a/b: c?' }));
		expect(punctuated.name).toBe('a-b-c.md');
		expect(await punctuated.text()).toBe('# a/b: c?\n\nA **readable** note.\n');
	});
});
