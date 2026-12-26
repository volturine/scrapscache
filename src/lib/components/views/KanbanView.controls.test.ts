import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
import { kanbanDrag } from '#lib/kanbanDrag.svelte.js';
import { kanbanStore } from '#lib/stores/kanban.svelte.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import KanbanView from './KanbanView.svelte';

vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({ startNewNote: vi.fn(), openNote: vi.fn(), closeNote: vi.fn() })
}));

function note(id: string, labels: string[] = [], partial: Partial<Note> = {}): Note {
	return {
		id,
		title: id,
		body: '',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels,
		...partial
	};
}

const desktopMatchMedia = window.matchMedia;

function phone() {
	window.matchMedia = (query: string) => ({
		...desktopMatchMedia(query),
		matches: query === '(max-width: 767px)'
	});
}

let boardId = '';

/** A card in a column, by its title: the article itself has no name of its own. */
function cardNamed(region: HTMLElement, title: string): HTMLElement {
	const found = within(region)
		.getAllByRole('article')
		.find((card) => card.querySelector('h3')?.textContent === title);
	if (!found) throw new Error(`no card ${title}`);
	return found;
}

beforeEach(() => {
	// jsdom has no animations; the card flip asks for them when the list changes.
	Element.prototype.getAnimations = () => [];
	notesStore.labels = [
		{ id: 'todo', name: 'Todo', createdAt: 1, updatedAt: 1 },
		{ id: 'doing', name: 'Doing', createdAt: 1, updatedAt: 1 },
		{ id: 'work', name: 'Work', createdAt: 1, updatedAt: 1 }
	];
	notesStore.loaded = true;
	notesStore.notes = [
		note('Plain'),
		note('Worky', ['work']),
		note('Task', ['todo', 'work']),
		note('Busy', ['doing'])
	];
	const board = kanbanStore.createBoard('Sprint');
	boardId = board.id;
	kanbanStore.addTagColumn(boardId, 'todo');
	kanbanStore.addTagColumn(boardId, 'doing');
	kanbanStore.selectBoard(boardId);
});

afterEach(() => {
	window.matchMedia = desktopMatchMedia;
	notesStore.loaded = false;
	notesStore.notes = [];
	notesStore.labels = [];
	uiStore.clearSearch();
	actionUndo.clear();
});

/** A column's section, by its name. */
function column(name: string): HTMLElement {
	const pattern = new RegExp(`^${name} (Kanban|label) column$`);
	const found = [...document.querySelectorAll<HTMLElement>('section[aria-label$=" column"]')].find(
		(section) => pattern.test(section.getAttribute('aria-label') ?? '')
	);
	if (!found) throw new Error(`no column ${name}`);
	return found;
}

function cardTitles(region: HTMLElement): string[] {
	return within(region)
		.getAllByRole('article')
		.map((card) => card.querySelector('h3')?.textContent ?? '');
}

/** Open a menu and pick an item the way a mouse does. */
async function pick(
	trigger: HTMLElement,
	item: string,
	role: 'menuitem' | 'menuitemradio' = 'menuitem'
) {
	await fireEvent.click(trigger);
	const option = await screen.findByRole(role, { name: item });
	await fireEvent.pointerDown(option, { pointerType: 'mouse' });
	await fireEvent.click(option);
}

describe('Kanban columns', () => {
	it('calls the first column Unsorted and counts every column', () => {
		render(KanbanView);
		const unsorted = column('Unsorted');
		expect(within(unsorted).getByRole('heading', { level: 2 }).textContent?.trim()).toMatch(
			/^Unsorted\s*2$/
		);
		expect(cardTitles(unsorted)).toEqual(['Plain', 'Worky']);
		expect(within(column('Todo')).getByRole('heading', { level: 2 }).textContent?.trim()).toMatch(
			/^Todo\s*1$/
		);
	});

	it("leaves the column's own label off its cards", () => {
		render(KanbanView);
		const chips = [...column('Todo').querySelectorAll('article span')]
			.map((chip) => chip.textContent?.trim())
			.filter((text) => text === 'Todo' || text === 'Work');
		expect(chips).toEqual(['Work']);
	});

	it('renames the label, moves the column and removes it from its menu', async () => {
		render(KanbanView);
		await pick(screen.getByRole('button', { name: 'Todo column actions' }), 'Rename label…');
		const field = await screen.findByRole('textbox', { name: 'Label name' });
		await fireEvent.input(field, { target: { value: 'Next' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
		await waitFor(() => expect(column('Next')).toBeTruthy());
		expect(notesStore.labelsById.get('todo')?.name).toBe('Next');

		const names = () =>
			screen
				.getAllByRole('region', { name: /column$/ })
				.map((region) => region.getAttribute('aria-label')?.split(' ')[0]);
		await pick(screen.getByRole('button', { name: 'Next column actions' }), 'Move right');
		await waitFor(() => expect(names()).toEqual(['Unsorted', 'Doing', 'Next']));
		// The last label column cannot go further, and none may pass Unsorted.
		await fireEvent.click(screen.getByRole('button', { name: 'Next column actions' }));
		expect(
			(await screen.findByRole('menuitem', { name: 'Move right' })).getAttribute('aria-disabled')
		).toBe('true');
		await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

		await pick(screen.getByRole('button', { name: 'Doing column actions' }), 'Remove column');
		await waitFor(() => expect(names()).toEqual(['Unsorted', 'Next']));
		// The label and its notes stay.
		expect(notesStore.labelsById.get('doing')?.name).toBe('Doing');
		expect(notesStore.notes.find((item) => item.id === 'Busy')?.labels).toEqual(['doing']);
	});

	it('moves a card from its menu, with an undo', async () => {
		render(KanbanView);
		const card = cardNamed(column('Unsorted'), 'Plain');
		await pick(
			within(card).getByRole('button', { name: 'Note actions' }),
			'Doing',
			'menuitemradio'
		);
		await waitFor(() => expect(cardTitles(column('Doing'))).toEqual(['Busy', 'Plain']));
		expect(notesStore.notes.find((item) => item.id === 'Plain')?.labels).toEqual(['doing']);
		expect(actionUndo.bar).toBe('Moved to Doing');
	});
});

/** Pick a card up with the mouse; `aimAt` then says where it lands and `drop` lets go. */
async function lift(region: HTMLElement, title: string) {
	const card = cardNamed(region, title);
	const mouse = (type: string, at: number) =>
		Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
			pointerType: 'mouse',
			pointerId: 1,
			isPrimary: true,
			button: 0,
			clientX: at,
			clientY: at
		});
	document.elementFromPoint = () => null;
	await fireEvent(card, mouse('pointerdown', 0));
	await fireEvent(window, mouse('pointermove', 20));
	return {
		async aimAt(name: string, index: number) {
			kanbanDrag.target = { columnId: column(name).dataset.kanbanColumn!, index };
			await tick();
		},
		drop: () => fireEvent(window, mouse('pointerup', 20))
	};
}

const order = (labelId: string | null) => [
	...kanbanStore.activeBoard.columns.find((item) => item.labelId === labelId)!.order
];
const placeholder = (region: HTMLElement) => within(region).queryByText('Drop a note here');

describe('carrying a card', () => {
	beforeEach(() => uiStore.setView('kanban'));
	afterEach(() => kanbanDrag.cancel());

	it('stores no order for a card put back where it was', async () => {
		render(KanbanView);
		const held = await lift(column('Unsorted'), 'Worky');
		await held.aimAt('Unsorted', 1);
		await held.drop();
		expect(order(null)).toEqual([]);

		const again = await lift(column('Unsorted'), 'Worky');
		await again.aimAt('Unsorted', 0);
		await again.drop();
		expect(order(null)).toEqual(['Worky', 'Plain']);
	});

	it('keeps the hidden cards of a filtered board in their places', async () => {
		notesStore.notes = ['a', 'b', 'c', 'd'].map((id, at) =>
			note(id, at % 2 ? ['todo'] : ['todo', 'work'])
		);
		kanbanStore.setNoteFilter(boardId, { action: 'keep', labelIds: ['work'] });
		render(KanbanView);
		expect(cardTitles(column('Todo'))).toEqual(['a', 'c']);
		const held = await lift(column('Todo'), 'c');
		await held.aimAt('Todo', 0);
		await held.drop();
		expect(order('todo')).toEqual(['c', 'a', 'b', 'd']);
	});

	it('leaves the copy of a card in two columns in the other one, and lands where the slot was', async () => {
		notesStore.notes = [
			note('Both', ['todo', 'doing']),
			note('x', ['doing']),
			note('y', ['doing'])
		];
		render(KanbanView);
		const held = await lift(column('Todo'), 'Both');
		const shown = () =>
			[...column('Doing').querySelectorAll<HTMLElement>('[data-kanban-card]')]
				.filter((item) => !item.hidden)
				.map((item) => item.dataset.kanbanCard);
		expect(shown()).toEqual(['Both', 'x', 'y']);
		// Between x and y, counted with the copy on show.
		await held.aimAt('Doing', 2);
		await held.drop();
		expect(order('doing')).toEqual(['x', 'Both', 'y']);
	});

	it('shows the empty box in a column whose only card is carried away, and no chip on the card', async () => {
		render(KanbanView);
		const held = await lift(column('Todo'), 'Task');
		expect(placeholder(column('Todo'))).toBeNull();
		await held.aimAt('Doing', 0);
		expect(placeholder(column('Todo'))).toBeTruthy();
		const ghost = document.querySelector('[data-lifted]')!;
		expect(ghost.textContent).toContain('Work');
		expect(ghost.textContent).not.toContain('Todo');
	});

	it('says a card left one of its columns, not that it reached Unsorted', async () => {
		notesStore.notes = [note('Both', ['todo', 'doing'])];
		render(KanbanView);
		const held = await lift(column('Todo'), 'Both');
		await held.aimAt('Unsorted', 0);
		await held.drop();
		expect(actionUndo.bar).toBe('Removed from Todo');
		actionUndo.undo();
		await tick();
		expect(cardTitles(column('Todo'))).toEqual(['Both']);
	});

	it.each([
		['another view', () => uiStore.setView('reminders')],
		['a search', () => (uiStore.search = 'x')],
		['the palette', () => (uiStore.paletteOpen = true)]
	])('ends when %s covers the board', async (_, cover) => {
		render(KanbanView);
		await lift(column('Todo'), 'Task');
		expect(kanbanDrag.active).toBe(true);
		cover();
		await tick();
		expect(kanbanDrag.active).toBe(false);
		uiStore.paletteOpen = false;
	});

	it('is not taken by a column whose label is gone', async () => {
		render(KanbanView);
		expect(column('Doing').querySelector('[data-kanban-list]')).toBeTruthy();
		notesStore.labels = notesStore.labels.filter((label) => label.id !== 'doing');
		await tick();
		const dead = column('Deleted label');
		expect(dead.querySelector('[data-kanban-list]')).toBeNull();
		expect(placeholder(dead)).toBeNull();
		await fireEvent.click(
			within(cardNamed(column('Todo'), 'Task')).getByRole('button', { name: 'Note actions' })
		);
		const targets = await screen.findAllByRole('menuitemradio');
		// The colours are radio items too, without words.
		const names = targets.map((item) => item.textContent?.trim()).filter(Boolean);
		expect(names).toEqual(['Unsorted', 'Todo']);
	});
});

describe('keyboard focus on the board', () => {
	const focused = () => document.activeElement?.getAttribute('aria-label');

	it('returns to the board name after Enter and after Escape in its rename field', async () => {
		render(KanbanView);
		for (const key of ['Enter', 'Escape']) {
			await pick(screen.getByRole('button', { name: /^Board: / }), 'Rename board');
			await fireEvent.keyDown(await screen.findByRole('textbox', { name: 'Board name' }), { key });
			await waitFor(() => expect(focused()).toBe('Board: Sprint'));
		}
	});

	it('follows a card moved from its menu', async () => {
		render(KanbanView);
		await pick(
			within(cardNamed(column('Unsorted'), 'Plain')).getByRole('button', { name: 'Note actions' }),
			'Doing',
			'menuitemradio'
		);
		await waitFor(() => expect(focused()).toBe('Open Plain'));
		expect(column('Doing').contains(document.activeElement)).toBe(true);
	});

	it('goes to the next column when one is removed, and to the add button after the last', async () => {
		render(KanbanView);
		await pick(screen.getByRole('button', { name: 'Todo column actions' }), 'Remove column');
		await waitFor(() => expect(focused()).toBe('Doing column actions'));
		await pick(screen.getByRole('button', { name: 'Doing column actions' }), 'Remove column');
		await waitFor(() => expect(focused()).toBe('Add a label column'));
	});
});

describe('a board deleted in another window', () => {
	/** The other window's delete arrives; the board made first takes its place. */
	async function deleteElsewhere() {
		kanbanStore.applySync([], { [boardId]: Date.now() + 60_000 });
		await tick();
		await tick();
		expect(kanbanStore.activeBoard.id).not.toBe(boardId);
	}

	const boardsNow = () => kanbanStore.boards.map(({ id, name, columns }) => [id, name, columns]);

	it('takes its rename with it, leaving the board shown instead alone', async () => {
		render(KanbanView);
		await pick(screen.getByRole('button', { name: /^Board: / }), 'Rename board');
		const field = await screen.findByRole('textbox', { name: 'Board name' });
		await waitFor(() => expect(document.activeElement).toBe(field));
		await fireEvent.input(field, { target: { value: 'Quarter' } });
		await deleteElsewhere();
		const before = boardsNow();

		if (field.isConnected) await fireEvent.keyDown(field, { key: 'Enter' });

		expect(boardsNow()).toEqual(before);
		expect(screen.queryByRole('textbox', { name: 'Board name' })).toBeNull();
		// The field had the keyboard; the board's button stands where it was.
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Board: / }))
		);
	});

	it('takes its open menu with it', async () => {
		render(KanbanView);
		const trigger = screen.getByRole('button', { name: /^Board: / });
		await fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' });
		await fireEvent.click(trigger);
		await screen.findByRole('menuitem', { name: 'Delete board' });
		await deleteElsewhere();
		await waitFor(() =>
			expect(screen.queryByRole('menuitem', { name: 'Delete board' })).toBeNull()
		);
	});

	it('takes its delete question with it', async () => {
		render(KanbanView);
		await pick(screen.getByRole('button', { name: /^Board: / }), 'Delete board');
		const confirm = await screen.findByRole('button', { name: 'Delete board' });
		await deleteElsewhere();
		const before = boardsNow();

		if (confirm.isConnected) await fireEvent.click(confirm);

		expect(boardsNow()).toEqual(before);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('takes its new column with it', async () => {
		render(KanbanView);
		await pick(screen.getByRole('button', { name: 'Add a label column' }), 'New label…');
		const field = await screen.findByRole('textbox', { name: 'Label name' });
		await fireEvent.input(field, { target: { value: 'Next' } });
		await deleteElsewhere();
		const before = boardsNow();

		if (field.isConnected) await fireEvent.submit(field.closest('form')!);

		expect(boardsNow()).toEqual(before);
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
	});

	it('closes its filter panel and keeps the keyboard on the board', async () => {
		render(KanbanView);
		await fireEvent.click(screen.getByRole('button', { name: 'Board filter' }));
		screen.getByRole('group', { name: 'Board filter options' }).querySelector('button')!.focus();
		await deleteElsewhere();

		expect(screen.queryByRole('group', { name: 'Board filter options' })).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Board: / }));
	});

	it('leaves a rename of another board open', async () => {
		const other = kanbanStore.boards.find((board) => board.id !== boardId)!;
		render(KanbanView);
		await pick(screen.getByRole('button', { name: /^Board: / }), 'Rename board');
		const field = await screen.findByRole('textbox', { name: 'Board name' });
		await fireEvent.input(field, { target: { value: 'Quarter' } });
		kanbanStore.applySync([], { [other.id]: Date.now() + 60_000 });
		await tick();

		await fireEvent.keyDown(field, { key: 'Enter' });

		expect(kanbanStore.activeBoard).toMatchObject({ id: boardId, name: 'Quarter' });
	});
});

it('keeps the rename dialog open for a name another label has', async () => {
	render(KanbanView);
	await pick(screen.getByRole('button', { name: 'Todo column actions' }), 'Rename label…');
	const field = await screen.findByRole('textbox', { name: 'Label name' });
	await fireEvent.input(field, { target: { value: 'doing' } });
	await fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
	expect((await screen.findByRole('alert')).textContent).toBe(
		'You already have a label with this name.'
	);
	expect(notesStore.labels.map((label) => label.name)).toEqual(['Todo', 'Doing', 'Work']);
	await fireEvent.input(field, { target: { value: 'Next' } });
	expect(screen.queryByRole('alert')).toBeNull();
	await fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
	await waitFor(() => expect(column('Next')).toBeTruthy());
});

it('writes no new version of a label whose name was left as it was', async () => {
	render(KanbanView);
	await pick(screen.getByRole('button', { name: 'Todo column actions' }), 'Rename label…');
	await fireEvent.click(await screen.findByRole('button', { name: 'Rename' }));
	await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Label name' })).toBeNull());
	expect(notesStore.labelsById.get('todo')?.updatedAt).toBe(1);
});

it('keeps a rename from another device when the open dialog is confirmed unedited', async () => {
	render(KanbanView);
	await pick(screen.getByRole('button', { name: 'Todo column actions' }), 'Rename label…');
	await screen.findByRole('textbox', { name: 'Label name' });
	notesStore.labels = notesStore.labels.map((label) =>
		label.id === 'todo' ? { ...label, name: 'Next', updatedAt: 2 } : label
	);
	await tick();
	await fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
	expect(notesStore.labelsById.get('todo')).toMatchObject({ name: 'Next', updatedAt: 2 });
});

it('leaves the move to the undo bar to announce, not the columns', () => {
	render(KanbanView);
	expect(document.querySelector('.kanban-columns [aria-live]')).toBeNull();
});

describe('the board filter', () => {
	it('is one panel of label chips with Show only or Hide, and counts what is left', async () => {
		render(KanbanView);
		await fireEvent.click(screen.getByRole('button', { name: 'Board filter' }));
		const chips = within(screen.getByRole('group', { name: 'Board filter labels' })).getAllByRole(
			'button'
		);
		// Column labels are never offered: a column already chooses by its own label.
		expect(chips.map((chip) => chip.textContent?.trim())).toEqual(['Work']);
		expect(screen.getByText('4 of 4 notes')).toBeTruthy();

		await fireEvent.click(chips[0]);
		expect(chips[0].getAttribute('aria-pressed')).toBe('true');
		expect(cardTitles(column('Unsorted'))).toEqual(['Worky']);
		expect(cardTitles(column('Todo'))).toEqual(['Task']);
		expect(screen.getByText('2 of 4 notes')).toBeTruthy();

		await fireEvent.click(screen.getByRole('radio', { name: 'Hide' }));
		expect(cardTitles(column('Unsorted'))).toEqual(['Plain']);
		expect(screen.queryAllByRole('region', { name: 'Backlog filter options' })).toHaveLength(0);
	});

	it('is off while its label is deleted, and back with an undone delete', async () => {
		kanbanStore.setNoteFilter(boardId, { action: 'keep', labelIds: ['work'] });
		render(KanbanView);
		expect(cardTitles(column('Unsorted'))).toEqual(['Worky']);

		notesStore.removeLabel('work');
		await tick();
		expect(screen.getByRole('button', { name: 'Board filter' })).toBeTruthy();
		expect(cardTitles(column('Unsorted')).toSorted()).toEqual(['Plain', 'Worky']);
		expect(cardTitles(column('Todo'))).toEqual(['Task']);

		await actionUndo.undo();
		await tick();
		expect(screen.getByRole('button', { name: 'Board filter (on)' })).toBeTruthy();
		expect(cardTitles(column('Unsorted'))).toEqual(['Worky']);
	});
});

describe('on a phone', () => {
	beforeEach(phone);

	/**
	 * jsdom has no layout: put the board's columns 300 px apart on a 390 px wide
	 * scroller, each moving with its scrollLeft, as a phone lays them out.
	 */
	function layOutBoard(): HTMLElement {
		const scroller = document.querySelector<HTMLElement>('.kanban-columns')!;
		Object.defineProperties(scroller, {
			scrollWidth: { configurable: true, value: 1000 },
			clientWidth: { configurable: true, value: 390 }
		});
		scroller.querySelectorAll<HTMLElement>('section[data-kanban-column]').forEach((section, at) => {
			section.getBoundingClientRect = () =>
				DOMRect.fromRect({ x: at * 300 - scroller.scrollLeft, width: 290, height: 400 });
		});
		return scroller;
	}

	/** The phone's column tabs, in board order. */
	function tabs(): HTMLElement[] {
		return within(screen.getByRole('toolbar', { name: 'Columns' })).getAllByRole('button');
	}

	const lit = () => tabs().findIndex((tab) => tab.getAttribute('aria-current') === 'true');

	it('moves between the tabs with the arrows, Home and End, one tab stop, bringing each column up', async () => {
		render(KanbanView);
		const board = layOutBoard();
		expect(tabs().map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
		expect(tabs()[0].getAttribute('aria-controls')).toBe(column('Unsorted').id);
		expect(lit()).toBe(0);

		tabs()[0].focus();
		await fireEvent.keyDown(tabs()[0], { key: 'ArrowRight' });
		expect(lit()).toBe(1);
		expect(document.activeElement).toBe(tabs()[1]);
		expect(tabs().map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);
		expect(board.scrollLeft).toBe(300);

		await fireEvent.keyDown(tabs()[1], { key: 'End' });
		expect(document.activeElement).toBe(tabs()[2]);
		expect(board.scrollLeft).toBe(600);
		await fireEvent.keyDown(tabs()[2], { key: 'ArrowRight' });
		expect(document.activeElement).toBe(tabs()[2]);
		await fireEvent.keyDown(tabs()[2], { key: 'Home' });
		expect(document.activeElement).toBe(tabs()[0]);
		expect(board.scrollLeft).toBe(0);
	});

	it('shows every column, a tab brings its column up, and the lit tab follows the board', async () => {
		render(KanbanView);
		const board = layOutBoard();
		expect(tabs().map((tab) => tab.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
			'Unsorted 2',
			'Todo 1',
			'Doing 1'
		]);
		// The whole board is there to drag across, not only the column in view.
		expect(cardTitles(column('Unsorted'))).toEqual(['Plain', 'Worky']);
		expect(cardTitles(column('Todo'))).toEqual(['Task']);
		expect(cardTitles(column('Doing'))).toEqual(['Busy']);

		await fireEvent.click(tabs()[2]);
		expect(board.scrollLeft).toBe(600);
		expect(lit()).toBe(2);
		// The board reports getting there, as a browser does once a slide lands.
		await fireEvent.scroll(board);
		await new Promise((done) => requestAnimationFrame(done));

		// A swipe back to Todo lights its tab.
		board.scrollLeft = 310;
		await fireEvent.scroll(board);
		await waitFor(() => expect(lit()).toBe(1));
		// At the end of the board the last column counts as in view, though it cannot reach the start.
		board.scrollLeft = 610;
		await fireEvent.scroll(board);
		await waitFor(() => expect(lit()).toBe(2));
	});

	it('keeps a tapped tab lit while the board slides past the columns on the way', async () => {
		render(KanbanView);
		const board = layOutBoard();
		const frame = () => new Promise((done) => requestAnimationFrame(done));

		await fireEvent.click(tabs()[2]);
		// Mid-glide, over Todo: Doing stays lit.
		board.scrollLeft = 300;
		await fireEvent.scroll(board);
		await frame();
		await frame();
		expect(lit()).toBe(2);
		// Arrived: from here a swipe moves the lit tab again.
		board.scrollLeft = 600;
		await fireEvent.scroll(board);
		await frame();
		board.scrollLeft = 310;
		await fireEvent.scroll(board);
		await waitFor(() => expect(lit()).toBe(1));
	});

	it('lets the tabs follow again when a slide ends without arriving', async () => {
		render(KanbanView);
		const board = layOutBoard();

		await fireEvent.click(tabs()[2]);
		// A swipe took the board over half way, and it came to rest on Todo.
		board.scrollLeft = 300;
		await fireEvent(board, new Event('scrollend'));
		await waitFor(() => expect(lit()).toBe(1));
	});

	it('lets the tabs follow again a second after a slide stopped short, with nothing more to say so', async () => {
		render(KanbanView);
		const board = layOutBoard();

		await fireEvent.click(tabs()[2]);
		// A swipe stopped the slide over Todo; this browser reports no scroll end.
		board.scrollLeft = 300;
		await fireEvent.scroll(board);
		await new Promise((done) => requestAnimationFrame(done));
		expect(lit()).toBe(2);
		await waitFor(() => expect(lit()).toBe(1), { timeout: 2000 });
	});

	it('lays its drag hint over the board name, clear of an open filter panel', async () => {
		uiStore.setView('kanban');
		render(KanbanView);
		await fireEvent.click(screen.getByRole('button', { name: 'Board filter' }));
		await lift(column('Todo'), 'Task');
		const row = screen.getByText('Drop on a column to move the note').parentElement!;
		expect(within(row).getByRole('button', { name: /^Board: / })).toBeTruthy();
		kanbanDrag.cancel();
	});

	it('brings up a column that was just added', async () => {
		render(KanbanView);
		const board = layOutBoard();
		// The new column stands after the three that jsdom was told about.
		const original = HTMLElement.prototype.getBoundingClientRect;
		vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
			this: HTMLElement
		) {
			return this.matches('section[data-kanban-column]')
				? DOMRect.fromRect({ x: 900 - board.scrollLeft, width: 290, height: 400 })
				: original.call(this);
		});
		await pick(screen.getByRole('button', { name: 'Add a label column' }), 'Work');
		await waitFor(() => expect(tabs()).toHaveLength(4));
		await waitFor(() => expect(lit()).toBe(3));
		expect(board.scrollLeft).toBe(900);
		vi.restoreAllMocks();
	});

	it('brings the top of the board back for a column that ends above the screen, and only then', async () => {
		render(KanbanView);
		const board = layOutBoard();
		// The page's one scroller, 700 px down a long Unsorted column.
		const feed = document.createElement('main');
		feed.className = 'app-feed';
		board.parentElement!.replaceWith(feed);
		feed.append(board.parentElement!);
		feed.getBoundingClientRect = () => new DOMRect(0, 50, 390, 700);
		feed.scrollTop = 700;
		const at = (top: number, height: number) => () =>
			DOMRect.fromRect({ y: top + 700 - feed.scrollTop, width: 390, height });
		screen.getByRole('toolbar', { name: 'Columns' }).getBoundingClientRect = at(-550, 44);
		const doing = column('Doing');
		const wide = doing.getBoundingClientRect.bind(doing);
		doing.getBoundingClientRect = () =>
			DOMRect.fromRect({ x: wide().x, y: at(-500, 100)().y, width: 290, height: 100 });

		// Todo reaches the screen: nothing moves.
		await fireEvent.click(tabs()[1]);
		expect(feed.scrollTop).toBe(700);
		await fireEvent.click(tabs()[2]);
		expect(feed.scrollTop).toBe(100);

		// A swipe that comes to rest on it does the same.
		feed.scrollTop = 700;
		board.scrollLeft = 600;
		await fireEvent.scroll(board);
		await waitFor(() => expect(feed.scrollTop).toBe(100));
	});

	it('returns to the lit column when the phone is turned on its side and back', async () => {
		const listeners = new Set<(event: Event) => void>();
		let narrow = true;
		window.matchMedia = (query: string) =>
			({
				...desktopMatchMedia(query),
				get matches() {
					return query === '(max-width: 767px)' && narrow;
				},
				addEventListener: (_: string, listener: (event: Event) => void) => listeners.add(listener),
				removeEventListener: (_: string, listener: (event: Event) => void) =>
					listeners.delete(listener)
			}) as MediaQueryList;
		const turn = async (to: boolean) => {
			narrow = to;
			for (const listener of listeners) listener(new Event('change'));
			await tick();
		};
		render(KanbanView);
		const board = layOutBoard();
		await fireEvent.click(tabs()[2]);
		await fireEvent.scroll(board);
		await new Promise((done) => requestAnimationFrame(done));

		await turn(false);
		// The wide board has less room to scroll, and the way back snaps to Todo.
		board.scrollLeft = 300;
		await turn(true);
		expect(board.scrollLeft).toBe(600);
		expect(lit()).toBe(2);
	});

	it('follows a card moved with Move to over to its column', async () => {
		render(KanbanView);
		const board = layOutBoard();
		const card = cardNamed(column('Doing'), 'Busy');
		await pick(within(card).getByRole('button', { name: 'Note actions' }), 'Todo', 'menuitemradio');
		await waitFor(() => expect(cardTitles(column('Todo'))).toEqual(['Task', 'Busy']));
		expect(lit()).toBe(1);
		expect(board.scrollLeft).toBe(300);
	});
});
