import { render } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NoteBodyDisplay from './NoteBodyDisplay.svelte';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import { noteActionsStyles } from '$panda/styles';

const PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function note(partial: Partial<Note> = {}): Note {
	return {
		id: 'note-1',
		title: 'Wasm',
		body: 'https://webassembly.org/',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: [],
		images: [
			{
				id: 'photo-1',
				mime: 'image/png',
				dataUrl: PNG,
				name: 'who-wins.png',
				width: 1,
				height: 1,
				byteSize: 100,
				createdAt: 1
			}
		],
		...partial
	};
}

afterEach(() => {
	notesStore.notes = [];
	uiStore.rawMarkdown = false;
	uiStore.search = '';
});

describe('NoteBodyDisplay photo chips', () => {
	it('draws a marker as a live chip only when its id is a photo', () => {
		notesStore.notes = [
			note({
				body: '![who-wins.png](photo:photo-1)\n![plan.pdf](photo:file-1)',
				images: [
					{
						id: 'photo-1',
						mime: 'image/png',
						dataUrl: PNG,
						name: 'who-wins.png',
						createdAt: 1
					},
					{
						id: 'file-1',
						mime: 'application/pdf',
						dataUrl: 'data:application/pdf;base64,JVBERi0=',
						name: 'plan.pdf',
						createdAt: 1
					}
				]
			})
		];
		const { container } = render(NoteBodyDisplay, { props: { note: notesStore.notes[0] } });

		const chips = [...container.querySelectorAll('.markdown-token-photo')];
		expect(chips.map((chip) => chip.textContent)).toEqual(['who-wins.png', 'plan.pdf']);
		expect(chips[0].className).not.toContain('markdown-token-photo-missing');
		expect(chips[1].className).toContain('markdown-token-photo-missing');
	});

	it('gives the first body paragraph float clearance and keeps row padding on checklist/bullet rows (F14)', () => {
		const { container } = render(NoteBodyDisplay, {
			props: {
				note: note({ title: '', body: 'First line\nSecond line', images: [] }),
				topRoom: true
			}
		});

		const paragraphs = [...container.querySelectorAll('p')];
		const floatClasses = noteActionsStyles.topRoomParagraph.split(/\s+/);
		for (const cls of floatClasses) {
			expect(paragraphs[0].classList.contains(cls)).toBe(true);
			expect(paragraphs[1].classList.contains(cls)).toBe(false);
		}
		expect(paragraphs[0].classList.contains(noteActionsStyles.topRoom)).toBe(false);

		const listRender = render(NoteBodyDisplay, {
			props: {
				note: note({ title: '', body: '- [ ] First task\n- [ ] Second task', images: [] }),
				topRoom: true
			}
		});
		const rows = [...listRender.container.querySelectorAll('[data-check-line]')];
		expect(rows[0].classList.contains(noteActionsStyles.topRoom)).toBe(true);
		expect(rows[1].classList.contains(noteActionsStyles.topRoom)).toBe(false);
	});
});

describe('NoteBodyDisplay attachment order', () => {
	it('lists links with the file rows after the note body, photos last', () => {
		const { container } = render(NoteBodyDisplay, { props: { note: note() } });
		const filesAndLinks = container.querySelector('[aria-label="Files and links"]');
		const photos = container.querySelector('[aria-label="Photos"]');
		expect(filesAndLinks).toBeTruthy();
		expect(photos).toBeTruthy();
		expect(
			filesAndLinks!.compareDocumentPosition(photos!) & Node.DOCUMENT_POSITION_FOLLOWING
		).toBeTruthy();
		// A URL renders as a pseudo file row showing its hostname.
		expect(filesAndLinks!.textContent).toContain('webassembly.org');
	});
});

describe('NoteBodyDisplay inline Markdown', () => {
	it('shows the markdown source with its markers, not a separate rendered document', () => {
		const { container } = render(NoteBodyDisplay, {
			props: { note: note({ body: '**bold** *italic* `code` ~~removed~~' }) }
		});

		expect(container.querySelector('.markdown-content')?.classList).toContain('markdown-raw');
		expect(container.querySelector('.markdown-token-strong')?.textContent).toBe('bold');
		expect(container.textContent).toContain('**');
		expect(container.querySelector('h1, h2, h3')).toBeNull();
	});

	it('renders task lines in the same source view', () => {
		const { container } = render(NoteBodyDisplay, {
			props: {
				note: note({
					body: '# Hello World\n## Subheading\n- [ ] Task item'
				})
			}
		});

		expect(container.querySelector('[data-markdown-token="heading"]')?.textContent).toContain('#');
		expect(container.textContent).toContain('Hello World');
		expect(container.textContent).toContain('Task item');
		expect(container.querySelector('input[type="checkbox"]')).toBeNull();
	});

	it('tells assistive technology which tasks are done', () => {
		const { getByRole } = render(NoteBodyDisplay, {
			props: { note: note({ body: '- [x] milk\n- [ ] eggs' }) }
		});

		expect(getByRole('checkbox', { name: 'milk' }).getAttribute('aria-checked')).toBe('true');
		expect(getByRole('checkbox', { name: 'eggs' }).getAttribute('aria-checked')).toBe('false');
	});

	it('names a blank task, which has no text to be named by', () => {
		const { getAllByRole, getByRole } = render(NoteBodyDisplay, {
			props: { note: note({ body: '- [ ] milk\n- [ ]\n  - [x]' }) }
		});

		expect(getAllByRole('checkbox')).toHaveLength(3);
		expect(getByRole('checkbox', { name: 'Empty item' }).getAttribute('aria-checked')).toBe(
			'false'
		);
		expect(getByRole('checkbox', { name: 'Empty sub-task' }).getAttribute('aria-checked')).toBe(
			'true'
		);
		// A named item keeps its text as its name.
		expect(getByRole('checkbox', { name: 'milk' }).hasAttribute('aria-label')).toBe(false);
	});

	it('reveals raw delimiters and syntax colors when enabled', () => {
		uiStore.rawMarkdown = true;
		const { container } = render(NoteBodyDisplay, {
			props: { note: note({ body: '## **bold** `code` ~~removed~~' }) }
		});

		expect(container.querySelector('.markdown-content')?.classList.contains('markdown-raw')).toBe(
			true
		);
		expect(container.querySelectorAll('.markdown-token-marker-hidden')).toHaveLength(0);
		expect(container.querySelector('[data-markdown-token="heading"]')?.textContent).toBe('## ');
		expect(
			container.querySelector('.markdown-token-strong:not(.markdown-token-marker)')?.textContent
		).toBe('bold');
	});
});

describe('NoteBodyDisplay Markdown blocks', () => {
	it('renders Markdown tables as semantic tables', () => {
		const { container } = render(NoteBodyDisplay, {
			props: {
				note: note({
					body: [
						'| Rule name | Matches path | Limit |',
						'| --- | --- | ---: |',
						'| register | `/api/sync/register` | 5 per hour |'
					].join('\n')
				})
			}
		});

		const table = container.querySelector('[data-markdown-table]');
		expect(table).toBeTruthy();
		expect(table?.querySelectorAll('th')).toHaveLength(3);
		expect(table?.querySelectorAll('tbody tr')).toHaveLength(1);
		expect(table?.textContent).not.toContain('---');
		expect(
			table?.querySelector('.markdown-token-code:not(.markdown-token-marker)')?.textContent
		).toBe('/api/sync/register');
	});

	it('renders fenced code with safe syntax tokens', () => {
		const { container } = render(NoteBodyDisplay, {
			props: {
				note: note({
					body: [
						'before',
						'',
						'```sh',
						'# comment',
						'wrangler d1 --remote --command "SELECT 1"',
						'```',
						'',
						'after'
					].join('\n')
				})
			}
		});

		const code = container.querySelector('pre[data-markdown-code-block]');
		expect(code?.tagName).toBe('PRE');
		expect(code?.getAttribute('data-language')).toBe('sh');
		expect(code?.textContent).toContain('# comment');
		expect(code?.querySelector('.markdown-code-token-comment')?.textContent).toBe('# comment');
		expect(code?.querySelector('.markdown-code-token-flag')?.textContent).toBe('--remote');
		expect(code?.querySelector('.markdown-code-token-string')?.textContent).toBe('"SELECT 1"');
	});

	it('keeps HTML-looking code as text', () => {
		const { container } = render(NoteBodyDisplay, {
			props: { note: note({ body: '```html\n<script>alert(1)</script>\n```' }) }
		});

		const code = container.querySelector('pre[data-markdown-code-block]');
		expect(code?.querySelector('script')).toBeNull();
		expect(code?.textContent).toContain('<script>alert(1)</script>');
	});

	it('always renders tables and code blocks even when raw Markdown is enabled', () => {
		uiStore.rawMarkdown = true;
		const { container } = render(NoteBodyDisplay, {
			props: {
				note: note({
					body: [
						'| Rule name | Matches path |',
						'| --- | --- |',
						'| register | `/api` |',
						'',
						'```sh',
						'echo "hello"',
						'```',
						'',
						'Leave headroom rather than tightening the rule.'
					].join('\n')
				})
			}
		});

		// Table and code are still rendered formatted
		expect(container.querySelector('[data-markdown-table]')).toBeTruthy();
		expect(
			container.querySelector('.markdown-table-frame > [data-markdown-table-container]')
		).toBeTruthy();
		expect(
			container
				.querySelector('[data-markdown-table-container]')
				?.classList.contains('note-scrollbar-hidden')
		).toBe(false);
		expect(container.querySelector('[data-markdown-code-block]')).toBeTruthy();
		expect(container.querySelector('.markdown-content')?.textContent).toContain(
			'Leave headroom rather than tightening the rule.'
		);
		expect(container.querySelector('.markdown-content')?.classList).toContain('markdown-raw');
	});

	it('highlights python code blocks once the grammar loads and leaves unlabelled blocks on fallback', async () => {
		const { container } = render(NoteBodyDisplay, {
			props: {
				note: note({
					body: [
						'```python',
						'"""first',
						'second"""',
						'def pls():',
						'    return 1',
						'```',
						'',
						'```',
						'def plain():',
						'    return 1',
						'```'
					].join('\n')
				})
			}
		});

		const blocks = container.querySelectorAll('pre[data-markdown-code-block]');
		expect(blocks).toHaveLength(2);
		const [pyBlock, plainBlock] = blocks;

		await vi.waitFor(() => {
			expect(
				[...pyBlock.querySelectorAll('.markdown-code-token-keyword')].map((el) => el.textContent)
			).toEqual(['def', 'return']);
		});

		expect(pyBlock.querySelector('.markdown-code-token-title')?.textContent).toBe('pls');
		expect(pyBlock.querySelector('.markdown-code-token-number')?.textContent).toBe('1');
		const strings = [...pyBlock.querySelectorAll('.markdown-code-token-string')].map(
			(el) => el.textContent
		);
		expect(strings).toEqual(['"""first', 'second"""']);

		expect(plainBlock.querySelector('.markdown-code-token-keyword')).toBeNull();
		expect(plainBlock.querySelector('.markdown-code-token-number')).toBeNull();
		expect(plainBlock.textContent).toContain('def plain():');
	});

	it('marks search matches inside syntax-highlighted keywords', async () => {
		uiStore.search = 'return';
		const { container } = render(NoteBodyDisplay, {
			props: {
				note: note({
					body: '```python\ndef pls():\n    return 1\n```'
				})
			}
		});

		const code = container.querySelector('pre[data-markdown-code-block]')!;
		await vi.waitFor(() => {
			expect(code.querySelector('.markdown-code-token-keyword mark')?.textContent).toBe('return');
		});
	});
});
