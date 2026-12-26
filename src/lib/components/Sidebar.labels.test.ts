import { fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';

const navigationMocks = vi.hoisted(() => ({ goto: vi.fn().mockResolvedValue(undefined) }));
vi.mock('$app/navigation', () => navigationMocks);
const pageState = vi.hoisted(() => ({ url: new URL('https://notes.example/notes') }));
vi.mock('$app/state', () => ({ page: pageState }));
import Sidebar from './Sidebar.svelte';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import type { Label } from '#lib/types.js';

function label(name: string, id = name.toLowerCase()): Label {
	return { id, name, createdAt: 1, updatedAt: 1 };
}

async function pointer(target: Element, type: string, clientX: number, clientY = 100) {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.assign(event, { pointerType: 'touch', pointerId: 1, button: 0, clientX, clientY });
	await fireEvent(target, event);
}

function setup(labels: Label[]) {
	notesStore.notes = [];
	notesStore.labels = labels;
	const { container } = render(Sidebar, { props: {} });
	const section = container.querySelector('[data-labels-edit]') as HTMLElement;
	return { container, section };
}

afterEach(() => {
	uiStore.labelDraft = null;
	vi.restoreAllMocks();
	navigationMocks.goto.mockClear();
	pageState.url = new URL('https://notes.example/notes');
});

describe('Sidebar labels section', () => {
	function manyLabels(count: number) {
		return Array.from({ length: count }, (_, index) => label(`Label ${index + 1}`));
	}

	function field(section: HTMLElement) {
		return section.querySelector('input[aria-label="Filter labels"]') as HTMLInputElement | null;
	}

	it('shows the filter field only above a long list, and filters by it', async () => {
		// Eight labels are scanned by eye.
		expect(field(setup(manyLabels(8)).section)).toBeNull();

		const { section } = setup([...manyLabels(7), label('Work'), label('Personal')]);
		const filter = field(section)!;
		expect(filter.placeholder).toBe('Filter labels…');
		expect(section.querySelector('button[aria-label="Work"]')).toBeTruthy();

		await fireEvent.input(filter, { target: { value: 'per' } });
		await tick();

		expect(section.querySelector('button[aria-label="Work"]')).toBeNull();
		expect(section.querySelector('button[aria-label="Personal"]')).toBeTruthy();
		expect(section.querySelector('button[aria-label="Label 1"]')).toBeNull();
	});

	it('never creates from the filter field, and clears it on Escape', async () => {
		const createLabel = vi.spyOn(notesStore, 'createLabel');
		const { section } = setup(manyLabels(9));
		const filter = field(section)!;

		await fireEvent.input(filter, { target: { value: 'Fitness' } });
		await tick();
		await fireEvent.keyDown(filter, { key: 'Enter' });
		await tick();
		expect(createLabel).not.toHaveBeenCalled();
		expect(section.querySelector('[data-label-create]')).toBeNull();

		await fireEvent.keyDown(filter, { key: 'Escape' });
		await tick();
		expect(filter.value).toBe('');
	});

	it('creates a label from the + in the header and opens it', async () => {
		const createLabel = vi.spyOn(notesStore, 'createLabel').mockReturnValue(label('Projects'));
		const { section } = setup([label('Work')]);
		const add = section.querySelector('button[aria-label="New label"]') as HTMLButtonElement;
		expect(section.querySelector('[data-label-create]')).toBeNull();

		await fireEvent.click(add);
		await tick();
		const name = section.querySelector('input[aria-label="New label name"]') as HTMLInputElement;
		expect(name).toBeTruthy();
		expect(add.getAttribute('aria-expanded')).toBe('true');

		// Enter creates and opens the label.
		await fireEvent.input(name, { target: { value: 'Projects' } });
		await fireEvent.keyDown(name, { key: 'Enter' });
		await tick();
		expect(createLabel).toHaveBeenCalledWith('Projects');
		expect(navigationMocks.goto).toHaveBeenCalledWith('/label/projects');
		expect(section.querySelector('[data-label-create]')).toBeNull();

		// So does the tick.
		createLabel.mockClear();
		await fireEvent.click(add);
		await tick();
		const again = section.querySelector('input[aria-label="New label name"]') as HTMLInputElement;
		await fireEvent.input(again, { target: { value: 'Projects' } });
		await fireEvent.click(section.querySelector('button[aria-label="Create label"]')!);
		await tick();
		expect(createLabel).toHaveBeenCalledWith('Projects');
	});

	it('cancels the new label with Escape or the cross, creating nothing', async () => {
		const createLabel = vi.spyOn(notesStore, 'createLabel');
		const { section } = setup([label('Work')]);
		const add = section.querySelector('button[aria-label="New label"]') as HTMLButtonElement;

		await fireEvent.click(add);
		await tick();
		const name = section.querySelector('input[aria-label="New label name"]') as HTMLInputElement;
		await fireEvent.input(name, { target: { value: 'Half typed' } });
		await fireEvent.keyDown(name, { key: 'Escape' });
		await tick();
		expect(section.querySelector('[data-label-create]')).toBeNull();

		await fireEvent.click(add);
		await tick();
		await fireEvent.click(section.querySelector('button[aria-label="Cancel"]')!);
		await tick();
		expect(section.querySelector('[data-label-create]')).toBeNull();
		expect(createLabel).not.toHaveBeenCalled();
		expect(navigationMocks.goto).not.toHaveBeenCalled();
	});

	it('opens an existing label instead of creating a duplicate', async () => {
		const createLabel = vi.spyOn(notesStore, 'createLabel');
		const { section } = setup([label('Work')]);

		await fireEvent.click(section.querySelector('button[aria-label="New label"]')!);
		await tick();
		const name = section.querySelector('input[aria-label="New label name"]') as HTMLInputElement;
		await fireEvent.input(name, { target: { value: 'work' } });
		await fireEvent.keyDown(name, { key: 'Enter' });
		await tick();

		expect(createLabel).not.toHaveBeenCalled();
		expect(navigationMocks.goto).toHaveBeenCalledWith('/label/work');
	});

	it('creates from the field as it reads when the tick is tapped before the binding settles', async () => {
		const createLabel = vi.spyOn(notesStore, 'createLabel').mockReturnValue(label('Fast'));
		const { section } = setup([label('Work')]);
		await fireEvent.click(section.querySelector('button[aria-label="New label"]')!);
		await tick();
		const name = section.querySelector('input[aria-label="New label name"]') as HTMLInputElement;
		// Typed, but no input event has reached the binding yet.
		name.value = 'Fast';

		const tickButton = section.querySelector('button[aria-label="Create label"]') as HTMLElement;
		const press = new Event('pointerdown', { bubbles: true, cancelable: true });
		Object.assign(press, { pointerType: 'touch', pointerId: 1 });
		await fireEvent(tickButton, press);
		// The press does not blur the field, so the phone keyboard stays.
		expect(press.defaultPrevented).toBe(true);
		await fireEvent.click(tickButton);

		expect(createLabel).toHaveBeenCalledWith('Fast');
	});

	it('cancels the row on Escape before anything else can hear it', async () => {
		const { section } = setup([label('Work')]);
		await fireEvent.click(section.querySelector('button[aria-label="New label"]')!);
		await tick();
		const name = section.querySelector('input[aria-label="New label name"]') as HTMLInputElement;
		// As a dialog or a menu does: listen on the document in the capture phase.
		const listener = vi.fn();
		document.addEventListener('keydown', listener, true);
		try {
			const escape = new KeyboardEvent('keydown', {
				key: 'Escape',
				bubbles: true,
				cancelable: true
			});
			name.dispatchEvent(escape);
			await tick();

			expect(escape.defaultPrevented).toBe(true);
			expect(listener).not.toHaveBeenCalled();
			expect(section.querySelector('[data-label-create]')).toBeNull();
		} finally {
			document.removeEventListener('keydown', listener, true);
		}
	});

	it('puts the row away again when + is pressed a second time, keeping no draft', async () => {
		const { section } = setup([label('Work')]);
		const add = section.querySelector('button[aria-label="New label"]') as HTMLButtonElement;
		await fireEvent.click(add);
		await tick();
		expect(add.getAttribute('aria-expanded')).toBe('true');

		await fireEvent.click(add);
		await tick();
		expect(add.getAttribute('aria-expanded')).toBe('false');
		expect(section.querySelector('[data-label-create]')).toBeNull();
	});

	it('forgets a filter once the list is short enough to drop the field', async () => {
		const { section } = setup(manyLabels(9));
		await fireEvent.input(field(section)!, { target: { value: 'Label 9' } });
		await tick();
		expect(section.querySelector('button[aria-label="Label 1"]')).toBeNull();

		notesStore.labels = manyLabels(8);
		await tick();
		expect(field(section)).toBeNull();
		notesStore.labels = manyLabels(9);
		await tick();

		// The field is back, empty, and the list is whole.
		expect(field(section)!.value).toBe('');
		expect(section.querySelector('button[aria-label="Label 1"]')).toBeTruthy();
	});

	it('slides rename and delete in behind the row on a left swipe, without navigating', async () => {
		const { section } = setup([label('Work')]);
		const workBtn = section.querySelector('button[aria-label="Work"]') as HTMLButtonElement;

		expect(section.querySelector('[data-label-tray]')).toBeNull();

		await pointer(workBtn, 'pointerdown', 200);
		await pointer(workBtn, 'pointermove', 160);
		await pointer(workBtn, 'pointermove', 100);
		await pointer(workBtn, 'pointerup', 100);
		await tick();

		const tray = section.querySelector('[data-label-tray]') as HTMLElement;
		expect(tray).toBeTruthy();
		expect(tray.querySelector('button[aria-label="Rename Work"]')).toBeTruthy();
		expect(tray.querySelector('button[aria-label="Delete Work"]')).toBeTruthy();
		// The row gave up exactly the tray's width, so the two sit flush.
		expect(workBtn.getAttribute('style')).toContain('width: calc(100% - 88px)');

		// The release that uncovered the actions must not also open the label.
		await fireEvent.click(workBtn);
		await tick();
		expect(navigationMocks.goto).not.toHaveBeenCalled();
	});

	it('puts the actions away on an outside tap, leaving the label openable again', async () => {
		const { section } = setup([label('Work')]);
		const workBtn = section.querySelector('button[aria-label="Work"]') as HTMLButtonElement;

		await pointer(workBtn, 'pointerdown', 200);
		await pointer(workBtn, 'pointermove', 100);
		await pointer(workBtn, 'pointerup', 100);
		await tick();
		expect(section.querySelector('[data-label-tray]')).toBeTruthy();

		await fireEvent.pointerDown(document.body);
		await tick();
		expect(section.querySelector('[data-label-tray]')).toBeNull();

		await fireEvent.click(workBtn);
		await tick();
		expect(navigationMocks.goto).toHaveBeenCalled();
	});

	it('deletes a label from the swipe actions', async () => {
		const { section } = setup([label('Work')]);
		const workBtn = section.querySelector('button[aria-label="Work"]') as HTMLButtonElement;

		await pointer(workBtn, 'pointerdown', 200);
		await pointer(workBtn, 'pointermove', 100);
		await pointer(workBtn, 'pointerup', 100);
		await tick();

		const deleteBtn = section.querySelector(
			'[data-label-tray] button[aria-label="Delete Work"]'
		) as HTMLButtonElement;
		await fireEvent.click(deleteBtn);
		await tick();

		expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Delete label');
		expect(section.querySelector('[data-label-tray]')).toBeNull();
	});

	it('opens haze overlay on right click with small Rename and Delete icon buttons', async () => {
		const { section } = setup([label('Work')]);
		const workBtn = section.querySelector('button[aria-label="Work"]') as HTMLButtonElement;

		// Initially no haze overlay
		expect(section.querySelector('[data-label-haze]')).toBeNull();

		// Right click on Work
		await fireEvent.contextMenu(workBtn);
		await tick();

		const haze = section.querySelector('[data-label-haze]');
		expect(haze).toBeTruthy();

		const renameBtn = section.querySelector(
			'button[aria-label="Rename Work"]'
		) as HTMLButtonElement;
		const deleteBtn = section.querySelector(
			'button[aria-label="Delete Work"]'
		) as HTMLButtonElement;
		expect(renameBtn).toBeTruthy();
		expect(deleteBtn).toBeTruthy();
	});

	it('renames a label via right-click haze overlay, committing on Enter and cancelling on Escape', async () => {
		const renameLabel = vi.spyOn(notesStore, 'renameLabel').mockReturnValue(true);
		const { section } = setup([label('Work')]);
		const workBtn = section.querySelector('button[aria-label="Work"]') as HTMLButtonElement;

		// Open haze overlay
		await fireEvent.contextMenu(workBtn);
		await tick();

		// Click Rename icon button
		const renameBtn = section.querySelector(
			'button[aria-label="Rename Work"]'
		) as HTMLButtonElement;
		await fireEvent.click(renameBtn);
		await tick();

		// Inline rename input is now visible
		const input = section.querySelector('input[aria-label="Rename Work"]') as HTMLInputElement;
		expect(input).toBeTruthy();

		// Edit and press Enter
		await fireEvent.input(input, { target: { value: 'Errands' } });
		await fireEvent.keyDown(input, { key: 'Enter' });
		await tick();
		expect(renameLabel).toHaveBeenCalledWith('work', 'Errands');

		// Rename again and cancel with Escape
		renameLabel.mockClear();
		const errandsBtn = section.querySelector('button[aria-label="Work"]') as HTMLButtonElement;
		await fireEvent.contextMenu(errandsBtn);
		await tick();

		const renameBtn2 = section.querySelector(
			'button[aria-label="Rename Work"]'
		) as HTMLButtonElement;
		await fireEvent.click(renameBtn2);
		await tick();

		const input2 = section.querySelector('input[aria-label="Rename Work"]') as HTMLInputElement;
		await fireEvent.input(input2, { target: { value: 'Shopping' } });
		await fireEvent.keyDown(input2, { key: 'Escape' });
		await tick();
		expect(renameLabel).not.toHaveBeenCalled();
	});

	it('says a name is taken and keeps the row open, and drops it when the field is left', async () => {
		const { section } = setup([label('Work'), label('Home')]);
		await fireEvent.contextMenu(section.querySelector('button[aria-label="Work"]')!);
		await fireEvent.click(section.querySelector('button[aria-label="Rename Work"]')!);
		await tick();
		const input = section.querySelector<HTMLInputElement>('input[aria-label="Rename Work"]')!;

		await fireEvent.input(input, { target: { value: 'home' } });
		await fireEvent.keyDown(input, { key: 'Enter' });
		expect(section.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
			'You already have a label with this name.'
		);
		expect(input.isConnected).toBe(true);

		// Typing on takes the message away; the same name again, and out of the field.
		await fireEvent.input(input, { target: { value: 'homes' } });
		expect(section.querySelector('[role="alert"]')).toBeNull();
		await fireEvent.input(input, { target: { value: 'home' } });
		await fireEvent.blur(input);
		await tick();
		expect(section.querySelector('input[aria-label="Rename Work"]')).toBeNull();
		expect(notesStore.labels.map((item) => item.name)).toEqual(['Work', 'Home']);
	});

	it.each([
		[[], 'No notes currently use this label.', false],
		[[{}], 'This label is on 1 note.', true],
		[
			[{}, { archived: true }, { archived: true }],
			'This label is on 3 notes, 2 of them archived.',
			true
		],
		[[{ archived: true }], 'This label is on 1 archived note.', true],
		// A note already in Trash is not one the delete moves there.
		[[{}, { trashed: true }], 'This label is on 1 note.', true]
	])('counts every note a delete would trash: %j', async (notes, says, offersNotes) => {
		const { section } = setup([label('Work')]);
		notesStore.notes = notes.map((partial, index) => ({
			id: `n${index}`,
			title: '',
			body: 'Tagged',
			color: 'default',
			pinned: false,
			archived: false,
			trashed: false,
			trashedAt: null,
			createdAt: 1,
			updatedAt: 1,
			reminder: null,
			labels: ['work'],
			...partial
		}));
		await tick();
		await fireEvent.contextMenu(section.querySelector('button[aria-label="Work"]')!);
		await fireEvent.click(section.querySelector('button[aria-label="Delete Work"]')!);
		await tick();
		const dialog = document.querySelector('[role="dialog"]')!;
		expect(dialog.textContent).toContain(says);
		expect(dialog.textContent!.includes('Delete label and notes')).toBe(offersNotes);
	});

	it('deletes a label via right-click haze overlay', async () => {
		const removeLabel = vi.spyOn(notesStore, 'removeLabel').mockImplementation(() => {});
		const { section } = setup([label('Work')]);
		const workBtn = section.querySelector('button[aria-label="Work"]') as HTMLButtonElement;

		// Open haze overlay
		await fireEvent.contextMenu(workBtn);
		await tick();

		// Click Delete icon button
		const deleteBtn = section.querySelector(
			'button[aria-label="Delete Work"]'
		) as HTMLButtonElement;
		await fireEvent.click(deleteBtn);
		await tick();

		// Dialog should be open
		const dialogContent = document.querySelector('[role="dialog"]');
		expect(dialogContent).toBeTruthy();
		expect(dialogContent?.textContent).toContain('Delete label');

		// Click 'Delete label only'
		const confirmBtn = Array.from(document.querySelectorAll('button')).find((el) =>
			el.textContent?.includes('Delete label only')
		) as HTMLButtonElement;
		expect(confirmBtn).toBeTruthy();
		await fireEvent.click(confirmBtn);
		await tick();

		expect(removeLabel).toHaveBeenCalledWith('work', { deleteNotes: false });
	});

	it('stacks the delete actions, Cancel last, when a third one is offered', async () => {
		const { section } = setup([label('Work')]);
		notesStore.notes = [
			{
				id: 'n1',
				title: '',
				body: 'Tagged',
				color: 'default',
				pinned: false,
				archived: false,
				trashed: false,
				trashedAt: null,
				createdAt: 1,
				updatedAt: 1,
				reminder: null,
				labels: ['work']
			}
		];
		await fireEvent.contextMenu(section.querySelector('button[aria-label="Work"]') as Element);
		await tick();
		await fireEvent.click(section.querySelector('button[aria-label="Delete Work"]') as Element);
		await tick();

		const actions = [...document.querySelectorAll('[role="dialog"] button')].filter((button) =>
			/Cancel|Delete label/.test(button.textContent ?? '')
		);
		expect(actions.map((button) => button.textContent?.trim())).toEqual([
			'Cancel',
			'Delete label only',
			'Delete label and notes'
		]);
		const footer = actions[0].parentElement as HTMLElement;
		expect(footer.className).toMatch(/flex-d_column/);
		expect(footer.firstElementChild).toBe(actions[0]);
	});

	it('dismisses haze overlay on Escape key or outside click', async () => {
		const { section } = setup([label('Work')]);
		const workBtn = section.querySelector('button[aria-label="Work"]') as HTMLButtonElement;

		// Open haze overlay
		await fireEvent.contextMenu(workBtn);
		await tick();
		expect(section.querySelector('[data-label-haze]')).toBeTruthy();

		// Press Escape
		await fireEvent.keyDown(window, { key: 'Escape' });
		await tick();
		expect(section.querySelector('[data-label-haze]')).toBeNull();

		// Open again and click outside
		await fireEvent.contextMenu(workBtn);
		await tick();
		expect(section.querySelector('[data-label-haze]')).toBeTruthy();

		await fireEvent.pointerDown(document.body);
		await tick();
		expect(section.querySelector('[data-label-haze]')).toBeNull();
	});

	it('calls onNavigate when a view is selected on mobile', async () => {
		const onNavigate = vi.fn();
		const { getByRole } = render(Sidebar, { props: { onNavigate } });
		const kanbanBtn = getByRole('button', { name: 'Kanban' });
		expect(kanbanBtn).toBeTruthy();
		await fireEvent.click(kanbanBtn);
		expect(onNavigate).toHaveBeenCalledTimes(1);
	});

	it('says which place is open', () => {
		notesStore.labels = [label('Work'), label('Home')];
		pageState.url = new URL('https://notes.example/label/work');
		const { getByRole } = render(Sidebar, { props: {} });
		expect(getByRole('button', { name: 'Work' }).getAttribute('aria-current')).toBe('page');
		expect(getByRole('button', { name: 'Home' }).hasAttribute('aria-current')).toBe(false);
		expect(getByRole('button', { name: 'Notes' }).hasAttribute('aria-current')).toBe(false);
	});
});

describe('labels by keyboard', () => {
	const row = (section: HTMLElement, name: string) =>
		section.querySelector(`button[aria-label="${name}"]`) as HTMLButtonElement;

	it('renames with F2 and returns to the row', async () => {
		vi.spyOn(notesStore, 'renameLabel').mockReturnValue(true);
		const { section } = setup([label('Work'), label('Home')]);
		row(section, 'Work').focus();
		await fireEvent.keyDown(row(section, 'Work'), { key: 'F2' });
		const input = section.querySelector('input[aria-label="Rename Work"]') as HTMLInputElement;
		input.focus();

		await fireEvent.keyDown(input, { key: 'Enter' });

		await vi.waitFor(() => expect(document.activeElement).toBe(row(section, 'Work')));
	});

	it('opens Rename and Delete with Shift+F10, on the first of them, and closes them on Escape', async () => {
		const { section } = setup([label('Work')]);
		row(section, 'Work').focus();
		await fireEvent.keyDown(row(section, 'Work'), { key: 'F10', shiftKey: true });
		const rename = section.querySelector('[data-label-haze] button') as HTMLButtonElement;
		await vi.waitFor(() => expect(document.activeElement).toBe(rename));

		await fireEvent.keyDown(rename, { key: 'Escape' });
		await vi.waitFor(() => expect(document.activeElement).toBe(row(section, 'Work')));
		expect(section.querySelector('[data-label-haze]')).toBeNull();
	});

	it('asks to delete with Delete, and goes on from the next label', async () => {
		const { section } = setup([label('Work'), label('Home')]);
		row(section, 'Work').focus();
		await fireEvent.keyDown(row(section, 'Work'), { key: 'Delete' });
		const dialog = await vi.waitFor(() => {
			const found = document.querySelector('[role="dialog"]') as HTMLElement;
			expect(found?.contains(document.activeElement)).toBe(true);
			return found;
		});
		const confirm = [...dialog.querySelectorAll('button')].find(
			(item) => item.textContent?.trim() === 'Delete label only'
		)!;
		await fireEvent.click(confirm);

		await vi.waitFor(() => expect(document.activeElement).toBe(row(section, 'Home')));
	});

	it('stays on the Labels screen when the label under it is deleted', async () => {
		const wide = window.matchMedia;
		window.matchMedia = ((query: string) => ({
			...wide.call(window, query),
			matches: query.includes('max-width'),
			addEventListener() {},
			removeEventListener() {}
		})) as typeof window.matchMedia;
		try {
			pageState.url = new URL('https://notes.example/label/work');
			notesStore.notes = [];
			notesStore.labels = [label('Work')];
			uiStore.labelsOpen = true;
			uiStore.labelDraft = 'Half ty';
			expect(uiStore.labelsOpen).toBe(true);
			const { container } = render(Sidebar, {
				// As the Labels screen does: choosing a place puts the screen away.
				props: { labelsOnly: true, onNavigate: () => (uiStore.labelsOpen = false) }
			});
			await fireEvent.keyDown(row(container as HTMLElement, 'Work'), { key: 'Delete' });
			await tick();
			const confirm = [...document.querySelectorAll('[role="dialog"] button')].find(
				(item) => item.textContent?.trim() === 'Delete label only'
			)!;
			await fireEvent.click(confirm);
			expect(uiStore.labelsOpen).toBe(true);
			expect(uiStore.labelDraft).toBe('Half ty');
		} finally {
			uiStore.labelsOpen = false;
			window.matchMedia = wide;
		}
	});
});
