import { fireEvent, render } from '@testing-library/svelte';
import { flushSync, tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BodyEditor from './BodyEditor.svelte';
import { multiCursorStyles } from '$panda/styles';
import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';

function textNode(element: Node): Node {
	return element instanceof Element ? (element.firstChild ?? element) : element;
}

function select(start: Node, startOffset: number, end: Node = start, endOffset = startOffset) {
	const range = document.createRange();
	range.setStart(textNode(start), startOffset);
	range.setEnd(textNode(end), endOffset);
	const selection = window.getSelection();
	selection?.removeAllRanges();
	selection?.addRange(range);
}

/**
 * jsdom lays nothing out. The editor's arrow keys measure where the caret is drawn,
 * so tests get a fixed-width layout: each character is 8px wide, each row starts a
 * new 20px line, and a row wraps every `layout.wrapAt` characters.
 */
const layout = { wrapAt: Infinity };

function fakePosition(node: Node, offset: number): { x: number; top: number } | null {
	const element = node instanceof Element ? node : node.parentElement;
	const text = element?.closest('[data-line-text]');
	const row = text?.closest('[data-editor-line]');
	if (!text || !row) return null;
	const before = document.createRange();
	before.selectNodeContents(text);
	before.setEnd(node, offset);
	const column = before.toString().replaceAll('\u200b', '').length;
	const wraps = Number.isFinite(layout.wrapAt) ? Math.floor(column / layout.wrapAt) : 0;
	const x = wraps === 0 ? column : column - wraps * layout.wrapAt;
	return { x: x * 8, top: Number(row.getAttribute('data-editor-line')) * 200 + wraps * 20 };
}

/** A collapsed range is a caret; a one-line range is the box of its characters. */
function fakeCaretRects(this: Range): DOMRect[] {
	const start = fakePosition(this.startContainer, this.startOffset);
	if (!start) return [];
	const end = this.collapsed ? start : fakePosition(this.endContainer, this.endOffset);
	const width = end && end.top === start.top ? end.x - start.x : 0;
	return [new DOMRect(start.x, start.top, width, 20)];
}

beforeEach(() => {
	layout.wrapAt = Infinity;
	Range.prototype.getClientRects = function (this: Range) {
		return fakeCaretRects.call(this) as unknown as DOMRectList;
	};
	Range.prototype.getBoundingClientRect = function (this: Range) {
		return fakeCaretRects.call(this)[0] ?? new DOMRect();
	};
});

function lineTexts(container: HTMLElement): string[] {
	return [...container.querySelectorAll('[data-line-text]')].map((line) =>
		(line.textContent ?? '').replaceAll('\u200b', '')
	);
}

function selectionLine(): number | null {
	const node = window.getSelection()?.focusNode ?? null;
	const element = node instanceof Element ? node : node?.parentElement;
	const row = element?.closest('[data-editor-line]');
	const value = row?.getAttribute('data-editor-line');
	return value == null ? null : Number(value);
}

function rawCaretText(line: Element): string {
	const selection = window.getSelection();
	if (!selection?.anchorNode) return '';
	const range = document.createRange();
	range.selectNodeContents(line);
	range.setEnd(selection.anchorNode, selection.anchorOffset);
	return range.toString();
}

function caretAt(container: HTMLElement, line: number, offset: number) {
	const text = container.querySelector(`[data-editor-line="${line}"] [data-line-text]`);
	if (!text) throw new Error(`Expected editor line ${line}`);
	const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
	let remaining = offset;
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const length = node.textContent?.length ?? 0;
		if (remaining <= length) return select(node, remaining);
		remaining -= length;
	}
	if (offset === 0) {
		const range = document.createRange();
		range.setStart(text, 0);
		range.collapse(true);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);
		return;
	}
	throw new Error(`Offset ${offset} is outside editor line ${line}`);
}

type RowOffset = [line: number, offset: number];

/** Select from one row offset to another, as a drag or Shift+Arrow leaves the selection. */
function selectBetween(container: HTMLElement, from: RowOffset, to: RowOffset) {
	const selection = window.getSelection()!;
	caretAt(container, ...from);
	const anchor = { node: selection.focusNode!, offset: selection.focusOffset };
	caretAt(container, ...to);
	selection.setBaseAndExtent(
		anchor.node,
		anchor.offset,
		selection.focusNode!,
		selection.focusOffset
	);
}

/** The caret as `line:offset` in the note's own text. */
function caretPoint(container: HTMLElement): string {
	const line = selectionLine();
	const text = container.querySelector(`[data-editor-line="${line}"] [data-line-text]`);
	return text ? `${line}:${rawCaretText(text).replaceAll('​', '').length}` : 'none';
}

/** Put the caret on a row as a person would; the task focus follows it. */
function showTask(container: HTMLElement, line: number, offset = 0) {
	(container.querySelector('[data-body-editor]') as HTMLElement).focus();
	caretAt(container, line, offset);
	document.dispatchEvent(new Event('selectionchange'));
	flushSync();
}

/** The root task of the focused group, or null without one. */
function focusedRoot(container: HTMLElement): string | null {
	return container.querySelector('[data-focus-group] [data-line-text]')?.textContent ?? null;
}

/** jsdom has no PointerEvent; a MouseEvent carries the pointer fields the editor reads. */
function touchPointer(
	target: Element,
	type: 'pointerdown' | 'pointerup' | 'pointercancel',
	pointerId = 1
): MouseEvent {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true });
	Object.defineProperties(event, {
		pointerType: { value: 'touch' },
		pointerId: { value: pointerId }
	});
	target.dispatchEvent(event);
	return event;
}

function openSubtask(container: HTMLElement, parent = 0) {
	const label = container.querySelectorAll('[data-line-text]')[parent];
	showTask(container, parent, label.textContent!.length);
	input(container.querySelector('[data-body-editor]')!, 'insertParagraph');
	container.querySelector<HTMLButtonElement>('[aria-label="Make sub-task"]')!.click();
}

function swipeTask(row: Element, dx: number, dy = 0, cancel = false) {
	const send = (type: string, x: number, y: number) => {
		const event = new Event(type, { bubbles: true, cancelable: true });
		const point = { clientX: x, clientY: y };
		Object.defineProperties(event, {
			touches: { value: type === 'touchend' ? [] : [point] },
			changedTouches: { value: [point] }
		});
		row.dispatchEvent(event);
	};
	send('touchstart', 100, 100);
	send('touchmove', 100 + dx, 100 + dy);
	if (cancel) send('touchcancel', 100 + dx, 100 + dy);
	send('touchend', 100 + dx, 100 + dy);
	flushSync();
}

function selectedEditorText(): string {
	return window.getSelection()?.toString() ?? '';
}

afterEach(() => {
	uiStore.rawMarkdown = false;
	vi.unstubAllGlobals();
	actionUndo.clear();
});

describe('BodyEditor native editing', () => {
	it('holds a mount-time focus until the chunks have painted once', async () => {
		const frames: FrameRequestCallback[] = [];
		const raf = vi
			.spyOn(window, 'requestAnimationFrame')
			.mockImplementation((callback) => frames.push(callback));
		try {
			const { component, container } = render(BodyEditor, { props: { body: 'Hello' } });
			const editor = container.querySelector('[data-body-editor]');
			component.focusDefault();
			await tick();
			expect(document.activeElement).not.toBe(editor);

			frames.shift()?.(0);
			await tick();
			expect(document.activeElement).not.toBe(editor);

			frames.shift()?.(0);
			await vi.waitFor(() => expect(document.activeElement).toBe(editor));
		} finally {
			raf.mockRestore();
		}
	});

	it('leaves the caret where the writer put it when asked to focus again', async () => {
		const { component, container } = render(BodyEditor, { props: { body: 'cat cat' } });
		const editor = container.querySelector<HTMLElement>('[data-body-editor]')!;
		component.focusDefault();
		await vi.waitFor(() => expect(document.activeElement).toBe(editor));
		// The writer has moved the caret since; a note opening asks for focus a second time.
		const text = editor.querySelector('[data-line-text]')!.firstChild!;
		window.getSelection()!.collapse(text, 2);

		component.focusDefault();
		await tick();
		await tick();

		expect(window.getSelection()!.anchorNode).toBe(text);
		expect(window.getSelection()!.anchorOffset).toBe(2);
	});

	it('focuses the body without scrolling after it places the caret', async () => {
		// WebKit on iOS refocuses the body, without options, when the caret is placed,
		// and its keyboard then pans the page unless the last focus kept preventScroll.
		const calls: string[] = [];
		const focus = HTMLElement.prototype.focus;
		const place = Selection.prototype.setBaseAndExtent;
		const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
			this: HTMLElement,
			options?: FocusOptions
		) {
			if (this.matches('[data-body-editor]')) calls.push(`focus ${JSON.stringify(options)}`);
			focus.call(this, options);
		});
		const placeSpy = vi.spyOn(Selection.prototype, 'setBaseAndExtent').mockImplementation(function (
			this: Selection,
			...args
		) {
			calls.push('caret');
			place.apply(this, args);
		});
		try {
			const { component, container } = render(BodyEditor, { props: { body: 'Hello' } });
			const editor = container.querySelector('[data-body-editor]');
			component.focusDefault();
			await vi.waitFor(() => expect(document.activeElement).toBe(editor));

			expect(calls.slice(-2)).toEqual(['caret', 'focus {"preventScroll":true}']);
		} finally {
			focusSpy.mockRestore();
			placeSpy.mockRestore();
		}
	});

	it('renders exactly one block row for each saved newline', () => {
		const { container } = render(BodyEditor, {
			props: { body: 'Plain line\n[ ] Task line\nLast line' }
		});
		const rows = [...container.querySelectorAll('[data-editor-line]')];

		expect(rows).toHaveLength(3);
		expect(lineTexts(container)).toEqual(['Plain line', 'Task line', 'Last line']);
		for (const row of rows) {
			expect(row.querySelector(':scope > [data-line-text]')).not.toBeNull();
			expect(row.querySelector(':scope > div')).toBeNull();
		}
	});

	it('toggles a checklist item without moving focus from the editor', async () => {
		const { component, container } = render(BodyEditor, { props: { body: '[ ] Task' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const toggle = container.querySelector('[data-checklist-toggle]') as HTMLInputElement;
		editor.focus();

		const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
		toggle.dispatchEvent(pointerDown);
		await fireEvent.click(toggle);

		expect(pointerDown.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(editor);
		// A clicked box checks itself; only the note's own text shows the editor took the toggle.
		expect(component.syncBodyNow()).toBe('[x] Task');
		expect(toggle.checked).toBe(true);
	});

	it('exposes each toggle as a checkbox with its state', () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] Open\n[x] Done' } });
		const [open, done] = Array.from(
			container.querySelectorAll<HTMLInputElement>('[data-checklist-toggle]')
		);

		// The native control carries the role and the state itself.
		expect(open).toBeInstanceOf(HTMLInputElement);
		expect(open.type).toBe('checkbox');
		expect(open.checked).toBe(false);
		expect(done.checked).toBe(true);
		expect(open.hasAttribute('role')).toBe(false);
		expect(open.hasAttribute('aria-checked')).toBe(false);
		expect(open.getAttribute('aria-label')).toBe('Toggle item');
	});

	it('toggles a checklist item clicked in the first moments of the page', async () => {
		// A click within the touch window of time zero must not read as a tap's echo.
		const now = vi.spyOn(performance, 'now').mockReturnValue(120);
		try {
			const { container } = render(BodyEditor, { props: { body: '[ ] Task' } });
			const toggle = container.querySelector('[data-checklist-toggle]') as HTMLInputElement;
			await fireEvent.click(toggle);
			expect(toggle.checked).toBe(true);
		} finally {
			now.mockRestore();
		}
	});

	it('keeps the word on a double click and selects the whole task on a third', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] Parent task with words\n[x] Done' }
		});
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		window.getSelection()?.setBaseAndExtent(textNode(line), 7, textNode(line), 11);

		await fireEvent.click(line, { detail: 2 });
		expect(selectedEditorText()).toBe('task');

		await fireEvent.click(line, { detail: 3 });
		expect(selectedEditorText()).toBe('Parent task with words');
	});

	it('selects the whole task on a third click past the end of its text', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] Parent task with words\n[x] Done' }
		});
		const row = container.querySelector('[data-editor-line]') as HTMLElement;

		await fireEvent.click(row, { detail: 3 });

		expect(selectedEditorText()).toBe('Parent task with words');
	});

	it('keeps a multi-click drag across rows when it ends on a task', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] Parent task\n[x] Done\n[ ] Tail' }
		});
		const texts = [...container.querySelectorAll('[data-line-text]')] as HTMLElement[];
		window.getSelection()?.setBaseAndExtent(textNode(texts[0]), 0, textNode(texts[2]), 4);

		await fireEvent.click(texts[2], { detail: 3 });

		expect(selectedEditorText()).toContain('Parent task');
		expect(selectedEditorText()).toContain('Tail');
	});

	it('keeps a single click on a task from selecting the whole line', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] Parent task with words\n[x] Done' }
		});
		const line = container.querySelector('[data-line-text]') as HTMLElement;

		await fireEvent.click(line, { detail: 1 });

		expect(selectedEditorText()).toBe('');
	});

	it('leaves a third click on a paragraph alone', async () => {
		const { container } = render(BodyEditor, { props: { body: 'Hello world' } });
		const line = container.querySelector('[data-line-text]') as HTMLElement;

		await fireEvent.click(line, { detail: 3 });

		expect(selectedEditorText()).toBe('');
	});

	it('toggles a checkbox on touch release without focusing the editor', async () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] Task' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const toggle = container.querySelector('[data-checklist-toggle]') as HTMLInputElement;
		const pointer = (type: string) => {
			const event = new MouseEvent(type, { bubbles: true, cancelable: true });
			Object.defineProperties(event, {
				pointerId: { value: 3 },
				pointerType: { value: 'touch' }
			});
			toggle.dispatchEvent(event);
		};

		pointer('pointerdown');
		pointer('pointerup');
		await tick();
		const touchEnd = new Event('touchend', { bubbles: true, cancelable: true });
		toggle.dispatchEvent(touchEnd);
		// A browser that still sends the tap's click must not toggle it back.
		await fireEvent.click(toggle);

		expect(touchEnd.defaultPrevented).toBe(true);
		expect(document.activeElement).not.toBe(editor);
		expect(toggle.checked).toBe(true);
	});

	it('does not focus a task when a checkbox touch ends over its label', () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] Task' } });
		const toggle = container.querySelector('[data-checklist-toggle]') as HTMLInputElement;
		const label = container.querySelector('[data-line-text]') as HTMLElement;
		const pointer = (type: string, target: Element) => {
			const event = new MouseEvent(type, { bubbles: true, cancelable: true });
			Object.defineProperties(event, {
				pointerId: { value: 7 },
				pointerType: { value: 'touch' }
			});
			target.dispatchEvent(event);
		};

		pointer('pointerdown', toggle);
		pointer('pointerup', label);
		label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

		expect(container.querySelector('[data-focus-group]')).toBeNull();
	});

	it('does not read a checkbox toggle as typing', async () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] Task\nplain' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const toggle = container.querySelector('[data-checklist-toggle]') as HTMLInputElement;
		caretAt(container, 1, 2);
		await fireEvent.compositionStart(editor);

		// A toggled checkbox reports its own change, which bubbles to the editing host.
		toggle.dispatchEvent(new Event('input', { bubbles: true }));
		await tick();

		expect(container.querySelector('[data-composing]')).not.toBeNull();
		expect(lineTexts(container)).toEqual(['Task', 'plain']);
	});

	it("checks the boxes of a parent's sub-tasks with it", async () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] Parent\n  [ ] Child' } });
		const toggles = container.querySelectorAll<HTMLInputElement>('[data-checklist-toggle]');

		await fireEvent.click(toggles[0]);

		expect([...toggles].map((toggle) => toggle.checked)).toEqual([true, true]);
	});

	describe('a selection boundary beside a checkbox', () => {
		const tasks = '[ ] zero\n[ ] one\n[ ] two\n[ ] three\n[ ] four';

		function copied(container: HTMLElement): string {
			const setData = vi.fn();
			const copy = new Event('copy', { bubbles: true, cancelable: true });
			Object.defineProperty(copy, 'clipboardData', { value: { setData } });
			container.querySelector('[data-body-editor]')!.dispatchEvent(copy);
			return setData.mock.calls.find(([type]) => type === 'text/plain')?.[1] ?? '';
		}

		it.each([true, false])(
			'keeps a handle on the label when dragging across a sub-task (backwards %s)',
			(backwards) => {
				const { container, component } = render(BodyEditor, {
					props: { body: '[x] Keep\n[ ] First\n  [ ] Child\n[ ] Last' }
				});
				const editor = container.querySelector<HTMLElement>('[data-body-editor]')!;
				editor.focus();
				const rows = container.querySelectorAll('[data-task-row]');
				const texts = [...container.querySelectorAll('[data-line-text]')].map(textNode);
				const selection = window.getSelection()!;
				if (backwards) selection.setBaseAndExtent(texts[3], 4, rows[1], 0);
				else selection.setBaseAndExtent(rows[1], 0, texts[3], 4);
				document.dispatchEvent(new Event('selectionchange'));
				expect(selection.anchorNode).toBe(backwards ? texts[3] : texts[1]);
				expect(selection.focusNode).toBe(backwards ? texts[1] : texts[3]);
				expect(selection.anchorOffset).toBe(backwards ? 4 : 0);
				expect(selection.focusOffset).toBe(backwards ? 0 : 4);
				expect(copied(container)).toBe('[ ] First\n  [ ] Child\n[ ] Last');
				input(editor, 'deleteContentBackward');
				expect(component.syncBodyNow()).toBe('[x] Keep');
			}
		);

		it('moves a collapsed caret off the checkbox without selecting text', () => {
			const { container } = render(BodyEditor, { props: { body: tasks } });
			showTask(container, 1);
			const row = container.querySelectorAll('[data-task-row]')[1];
			const selection = window.getSelection()!;
			selection.collapse(row, 1);
			document.dispatchEvent(new Event('selectionchange'));
			expect(selection.isCollapsed).toBe(true);
			expect(selection.focusNode).toBe(textNode(row.querySelector('[data-line-text]')!));
			expect(selection.focusOffset).toBe(0);
		});

		it('covers the row when the selection starts there', () => {
			const { container } = render(BodyEditor, { props: { body: tasks } });
			const rows = container.querySelectorAll('[data-task-row]');
			const texts = container.querySelectorAll('[data-line-text]');

			window.getSelection()?.setBaseAndExtent(rows[2], 0, textNode(texts[4]), 3);

			expect(copied(container)).toBe('[ ] two\n[ ] three\nfou');
		});

		it('stops before the row when the selection ends there', () => {
			const { container } = render(BodyEditor, { props: { body: tasks } });
			const rows = container.querySelectorAll('[data-task-row]');
			const texts = container.querySelectorAll('[data-line-text]');

			window.getSelection()?.setBaseAndExtent(textNode(texts[0]), 2, rows[2], 0);

			expect(copied(container)).toBe('ro\n[ ] one\n');
		});
	});

	describe('a horizontal arrow beside a checkbox', () => {
		/** jsdom has no Selection.modify; each call plays the browser's next caret move. */
		function scriptModify(...moves: Array<(selection: Selection, alter: string) => void>) {
			const modify = vi.fn<Selection['modify']>(function (this: Selection, alter) {
				moves.shift()?.(this, alter ?? 'move');
			});
			Selection.prototype.modify = modify;
			return modify;
		}

		function place(selection: Selection, alter: string, node: Node, offset: number) {
			if (alter === 'extend') selection.extend(node, offset);
			else selection.collapse(node, offset);
		}

		/** The key, the browser's own move that follows it, and the editor's turn after that. */
		async function arrow(
			editor: HTMLElement,
			init: KeyboardEventInit,
			browserMove: (selection: Selection) => void
		) {
			await fireEvent.keyDown(editor, init);
			browserMove(window.getSelection()!);
			await new Promise((resolve) => setTimeout(resolve));
		}

		afterEach(() => {
			delete (Selection.prototype as Partial<Selection>).modify;
		});

		it('passes the stops on either side of the box', async () => {
			const { container } = render(BodyEditor, { props: { body: '[ ] one\n[ ] two' } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			const rows = container.querySelectorAll('[data-task-row]');
			const above = textNode(container.querySelectorAll('[data-line-text]')[0]);
			const modify = scriptModify(
				(selection, alter) => place(selection, alter, rows[1], 0),
				(selection, alter) => place(selection, alter, above, 3)
			);
			caretAt(container, 1, 0);

			await arrow(editor, { key: 'ArrowLeft' }, (selection) => selection.collapse(rows[1], 1));

			expect(modify.mock.calls).toEqual([
				['move', 'left', 'character'],
				['move', 'left', 'character']
			]);
			const selection = window.getSelection()!;
			expect(selection.isCollapsed).toBe(true);
			expect(selection.focusNode).toBe(above);
			expect(selection.focusOffset).toBe(3);
		});

		it('keeps the selection while Shift passes the stops', async () => {
			const { container } = render(BodyEditor, { props: { body: '[ ] one\n[ ] two' } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			const rows = container.querySelectorAll('[data-task-row]');
			const [above, below] = [...container.querySelectorAll('[data-line-text]')].map(textNode);
			const modify = scriptModify(
				(selection, alter) => place(selection, alter, rows[1], 0),
				(selection, alter) => place(selection, alter, above, 3)
			);
			window.getSelection()!.setBaseAndExtent(below, 2, below, 0);

			await arrow(editor, { key: 'ArrowLeft', shiftKey: true }, (selection) =>
				selection.extend(rows[1], 1)
			);

			expect(modify.mock.calls).toEqual([
				['extend', 'left', 'character'],
				['extend', 'left', 'character']
			]);
			const selection = window.getSelection()!;
			expect(selection.anchorNode).toBe(below);
			expect(selection.anchorOffset).toBe(2);
			expect(selection.focusNode).toBe(above);
			expect(selection.focusOffset).toBe(3);
		});

		it('returns the caret to the text of a first task with nothing before it', async () => {
			const { container } = render(BodyEditor, { props: { body: '[ ] one\n[ ] two' } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			const rows = container.querySelectorAll('[data-task-row]');
			// The browser has nowhere further to go.
			const modify = scriptModify();
			caretAt(container, 0, 0);

			await arrow(editor, { key: 'ArrowLeft' }, (selection) => selection.collapse(rows[0], 1));

			expect(modify).toHaveBeenCalledTimes(2);
			const selection = window.getSelection()!;
			expect(selection.isCollapsed).toBe(true);
			expect(selection.anchorNode).toBe(textNode(rows[0].querySelector('[data-line-text]')!));
			expect(selection.anchorOffset).toBe(0);
		});

		it('only drops a selection, leaving the caret in the row the selection started at', async () => {
			const { container } = render(BodyEditor, { props: { body: '[ ] one\n[ ] two\n[ ] three' } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			const rows = container.querySelectorAll('[data-task-row]');
			const texts = [...container.querySelectorAll('[data-line-text]')].map(textNode);
			// A further move would carry the caret onto the row above.
			const modify = scriptModify((selection) => selection.collapse(texts[0], 3));
			// A drag up from "three" that ended over the box of "two".
			window.getSelection()!.setBaseAndExtent(texts[2], 3, rows[1], 0);

			await arrow(editor, { key: 'ArrowLeft' }, (selection) => selection.collapse(rows[1], 0));

			expect(modify).not.toHaveBeenCalled();
			const selection = window.getSelection()!;
			expect(selection.isCollapsed).toBe(true);
			expect(selection.focusNode).toBe(texts[1]);
			expect(selection.focusOffset).toBe(0);
		});

		it('moves on from a selection that holds nothing, though its ends are different nodes', async () => {
			const { container } = render(BodyEditor, { props: { body: '[ ] one\n[ ] two' } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			const rows = container.querySelectorAll('[data-task-row]');
			const spans = container.querySelectorAll('[data-line-text]');
			const above = textNode(spans[0]);
			const modify = scriptModify(
				(selection, alter) => place(selection, alter, rows[1], 0),
				(selection, alter) => place(selection, alter, above, 3)
			);
			// WebKit after Shift+ArrowLeft, Shift+ArrowRight at a task's start.
			window.getSelection()!.setBaseAndExtent(spans[1], 0, textNode(spans[1]), 0);
			expect(window.getSelection()!.isCollapsed).toBe(false);

			await arrow(editor, { key: 'ArrowLeft' }, (selection) => selection.collapse(rows[1], 1));

			expect(modify).toHaveBeenCalledTimes(2);
			const selection = window.getSelection()!;
			expect(selection.isCollapsed).toBe(true);
			expect(selection.focusNode).toBe(above);
			expect(selection.focusOffset).toBe(3);
		});

		describe('Shift+ArrowLeft the browser does not act on', () => {
			const body = 'plain\n[ ] one\n[ ] two\n[ ] three';

			it("takes a selection back from a task's text start to the end of the row above", async () => {
				const { container } = render(BodyEditor, { props: { body } });
				const editor = container.querySelector('[data-body-editor]') as HTMLElement;
				const spans = container.querySelectorAll('[data-line-text]');
				const [, one, two] = [...spans].map(textNode);
				const modify = scriptModify();
				// Chromium after Shift+ArrowRight from inside "one", up to the start of "three".
				window.getSelection()!.setBaseAndExtent(one, 2, spans[3], 0);

				await arrow(editor, { key: 'ArrowLeft', shiftKey: true }, () => {});

				expect(modify).not.toHaveBeenCalled();
				const selection = window.getSelection()!;
				expect([selection.anchorNode, selection.anchorOffset]).toEqual([one, 2]);
				expect([selection.focusNode, selection.focusOffset]).toEqual([two, 3]);
			});

			it('returns to a caret when the selection held only that line break', async () => {
				const { container } = render(BodyEditor, { props: { body } });
				const editor = container.querySelector('[data-body-editor]') as HTMLElement;
				const spans = container.querySelectorAll('[data-line-text]');
				const two = textNode(spans[2]);
				scriptModify();
				window.getSelection()!.setBaseAndExtent(two, 3, spans[3], 0);

				await arrow(editor, { key: 'ArrowLeft', shiftKey: true }, () => {});

				const selection = window.getSelection()!;
				expect(selection.isCollapsed).toBe(true);
				expect([selection.focusNode, selection.focusOffset]).toEqual([two, 3]);
			});

			it('extends onto the closing fence above the task', async () => {
				const { container } = render(BodyEditor, {
					props: { body: 'plain\n```\ncode\n```\n[ ] task' }
				});
				const editor = container.querySelector('[data-body-editor]') as HTMLElement;
				scriptModify();
				selectBetween(container, [0, 2], [4, 0]);

				await arrow(editor, { key: 'ArrowLeft', shiftKey: true }, () => {});

				const selection = window.getSelection()!;
				const fence = container.querySelector('[data-editor-line="3"] [data-line-text]')!;
				const toFocus = document.createRange();
				toFocus.selectNodeContents(fence);
				toFocus.setEnd(selection.focusNode!, selection.focusOffset);
				expect(toFocus.toString()).toBe('```');
				expect(selection.anchorNode).toBe(textNode(container.querySelector('[data-line-text]')!));
				expect(selection.anchorOffset).toBe(2);
			});

			it('leaves a step the browser took alone', async () => {
				const { container } = render(BodyEditor, { props: { body } });
				const editor = container.querySelector('[data-body-editor]') as HTMLElement;
				const spans = container.querySelectorAll('[data-line-text]');
				const [, , two, three] = [...spans].map(textNode);
				scriptModify();
				window.getSelection()!.setBaseAndExtent(two, 3, three, 1);

				await arrow(editor, { key: 'ArrowLeft', shiftKey: true }, (selection) =>
					selection.extend(three, 0)
				);

				const selection = window.getSelection()!;
				expect([selection.anchorNode, selection.anchorOffset]).toEqual([two, 3]);
				expect([selection.focusNode, selection.focusOffset]).toEqual([three, 0]);
			});

			it.each([
				['ArrowRight', 'ArrowRight', 2],
				['the first row of the note', 'ArrowLeft', 0]
			])('has nowhere to take the selection for %s', async (_case, key, row) => {
				const { container } = render(BodyEditor, { props: { body: body.slice('plain\n'.length) } });
				const editor = container.querySelector('[data-body-editor]') as HTMLElement;
				const spans = container.querySelectorAll('[data-line-text]');
				scriptModify();
				window.getSelection()!.setBaseAndExtent(textNode(spans[0]), 2, spans[row], 0);

				await arrow(editor, { key, shiftKey: true }, () => {});

				const selection = window.getSelection()!;
				expect([selection.anchorNode, selection.anchorOffset]).toEqual([textNode(spans[0]), 2]);
				expect([selection.focusNode, selection.focusOffset]).toEqual([spans[row], 0]);
			});
		});

		it('leaves an arrow that lands in text alone', async () => {
			const { container } = render(BodyEditor, { props: { body: '[ ] one\n[ ] two' } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			const below = textNode(container.querySelectorAll('[data-line-text]')[1]);
			const modify = scriptModify();
			caretAt(container, 1, 3);

			await arrow(editor, { key: 'ArrowLeft' }, (selection) => selection.collapse(below, 2));

			expect(modify).not.toHaveBeenCalled();
			expect(window.getSelection()!.focusNode).toBe(below);
			expect(window.getSelection()!.focusOffset).toBe(2);
		});

		describe('Option+Arrow on an Apple keyboard', () => {
			beforeEach(() => {
				vi.stubGlobal('navigator', { ...navigator, platform: 'MacIntel' });
			});

			it('moves by word itself when no word is left in the row', async () => {
				const { container } = render(BodyEditor, { props: { body: '[ ] one two\n[ ] three' } });
				const editor = container.querySelector('[data-body-editor]') as HTMLElement;
				const rows = container.querySelectorAll('[data-task-row]');
				const above = textNode(container.querySelectorAll('[data-line-text]')[0]);
				// The browser's logical move, which may stop beside the box on its way.
				const modify = scriptModify((selection) => selection.collapse(rows[0], 1));
				caretAt(container, 1, 0);

				const allowed = await fireEvent.keyDown(editor, { key: 'ArrowLeft', altKey: true });

				expect(allowed).toBe(false);
				expect(modify.mock.calls).toEqual([['move', 'backward', 'word']]);
				expect(window.getSelection()!.focusNode).toBe(above);
				expect(window.getSelection()!.focusOffset).toBe(0);
			});

			it('moves forward by word from the end of a row', async () => {
				const { container } = render(BodyEditor, { props: { body: '[ ] one two\n[ ] three' } });
				const editor = container.querySelector('[data-body-editor]') as HTMLElement;
				const below = textNode(container.querySelectorAll('[data-line-text]')[1]);
				const modify = scriptModify((selection) => selection.collapse(below, 5));
				caretAt(container, 0, 7);

				const allowed = await fireEvent.keyDown(editor, { key: 'ArrowRight', altKey: true });

				expect(allowed).toBe(false);
				expect(modify.mock.calls).toEqual([['move', 'forward', 'word']]);
				expect(window.getSelection()!.focusNode).toBe(below);
				expect(window.getSelection()!.focusOffset).toBe(5);
			});

			it.each([
				['a word is left in the row', { key: 'ArrowLeft', altKey: true }, 5],
				['Shift extends the selection', { key: 'ArrowLeft', altKey: true, shiftKey: true }, 0]
			])('leaves the move to the browser when %s', async (_case, init, offset) => {
				const { container } = render(BodyEditor, { props: { body: '[ ] one two\n[ ] three' } });
				const editor = container.querySelector('[data-body-editor]') as HTMLElement;
				const modify = scriptModify();
				caretAt(container, 1, offset);

				const allowed = await fireEvent.keyDown(editor, init);

				expect(allowed).toBe(true);
				expect(modify).not.toHaveBeenCalled();
			});
		});

		it('leaves Alt+Arrow alone where it is not a word move', async () => {
			const { container } = render(BodyEditor, { props: { body: '[ ] one two\n[ ] three' } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			const modify = scriptModify();
			caretAt(container, 1, 0);

			const allowed = await fireEvent.keyDown(editor, { key: 'ArrowLeft', altKey: true });

			expect(allowed).toBe(true);
			expect(modify).not.toHaveBeenCalled();
		});
	});

	it('replaces an empty root task with a focused plain-text line', async () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] \nafter' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const emptyTask = container.querySelector('[data-line-text]') as HTMLElement;
		select(emptyTask, 0);

		await fireEvent.keyDown(editor, { key: 'Enter' });

		expect(container.querySelector('[data-checklist-toggle]')).toBeNull();
		expect(lineTexts(container)).toEqual(['', 'after']);
		expect(document.activeElement).toBe(editor);
	});

	it('gives blank lines a full editable line height after Enter', async () => {
		const { container } = render(BodyEditor, { props: { body: 'before\nafter' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const first = container.querySelector('[data-line-text]') as HTMLElement;
		select(first, 'before'.length);

		await fireEvent.keyDown(editor, { key: 'Enter' });

		const blank = container.querySelector('[data-editor-line="1"] [data-line-text]');
		expect(lineTexts(container)).toEqual(['before', '', 'after']);
		expect(blank?.className).toContain('min-h_1lh');
	});

	it('keeps the existing empty sub-task Enter behavior', async () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] parent\n  [ ] ' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const tasks = container.querySelectorAll('[data-line-text]');
		select(tasks[1], 0);

		await fireEvent.keyDown(editor, { key: 'Enter' });

		expect(container.querySelectorAll('[data-task-row]')).toHaveLength(2);
		expect(container.querySelector('[aria-label="Make sub-task"]')).not.toBeNull();
	});

	it('supports one native selection across multiple task rows and deletes it', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] First task\n[ ] Second task\n[ ] Keep' }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const tasks = container.querySelectorAll('[data-line-text]');
		select(tasks[0], 0, tasks[1], 'Second task'.length);

		expect(window.getSelection()?.toString()).toContain('First task');
		expect(window.getSelection()?.toString()).toContain('Second task');
		const setData = vi.fn();
		const copy = new Event('copy', { bubbles: true, cancelable: true });
		Object.defineProperty(copy, 'clipboardData', { value: { setData } });
		editor.dispatchEvent(copy);
		expect(setData).toHaveBeenCalledWith('text/plain', '[ ] First task\n[ ] Second task');

		const beforeInput = new InputEvent('beforeinput', {
			bubbles: true,
			cancelable: true,
			inputType: 'deleteContentBackward'
		});
		editor.dispatchEvent(beforeInput);
		await tick();

		expect(beforeInput.defaultPrevented).toBe(true);
		expect(lineTexts(container)).toEqual(['Keep']);
		expect(container.querySelectorAll('[data-task-row]')).toHaveLength(1);
	});

	it('lets autocorrect replace a word natively and syncs the replaced line', () => {
		const { container } = render(BodyEditor, { props: { body: 'Helo world\nSecond' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const [first, second] = container.querySelectorAll('[data-line-text]');
		select(first, 0, first, 4);

		// iOS commits a pending correction when a tap moves the caret: the event
		// carries no data and the selection still covers the corrected word.
		const beforeInput = new InputEvent('beforeinput', {
			bubbles: true,
			cancelable: true,
			inputType: 'insertReplacementText'
		});
		Object.defineProperty(beforeInput, 'getTargetRanges', {
			value: () => [{ startContainer: first.firstChild }]
		});
		editor.dispatchEvent(beforeInput);
		expect(beforeInput.defaultPrevented).toBe(false);

		first.firstChild!.textContent = 'Hello world';
		select(second, 3);
		editor.dispatchEvent(
			new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' })
		);

		expect(lineTexts(container)).toEqual(['Hello world', 'Second']);
		const range = document.createRange();
		range.selectNodeContents(editor);
		window.getSelection()?.removeAllRanges();
		window.getSelection()?.addRange(range);
		const setData = vi.fn();
		const copy = new Event('copy', { bubbles: true, cancelable: true });
		Object.defineProperty(copy, 'clipboardData', { value: { setData } });
		editor.dispatchEvent(copy);
		expect(setData).toHaveBeenCalledWith('text/plain', 'Hello world\nSecond');
	});

	it('keeps line order and copy intact across render chunks', async () => {
		const body = Array.from({ length: 130 }, (_, index) => `line ${index}`).join('\n');
		const { container } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		expect(container.querySelectorAll('[data-editor-chunk]')).toHaveLength(3);

		select(container.querySelector('[data-line-text]') as HTMLElement, 'line 0'.length);
		await fireEvent.keyDown(editor, { key: 'Enter' });

		const rows = [...container.querySelectorAll<HTMLElement>('[data-editor-line]')];
		expect(rows).toHaveLength(131);
		expect(rows.every((row, index) => row.dataset.editorLine === String(index))).toBe(true);
		expect(lineTexts(container).slice(63, 66)).toEqual(['line 62', 'line 63', 'line 64']);

		const range = document.createRange();
		range.setStart(editor, 0);
		range.setEnd(editor, editor.childNodes.length);
		window.getSelection()?.removeAllRanges();
		window.getSelection()?.addRange(range);
		const setData = vi.fn();
		const copy = new Event('copy', { bubbles: true, cancelable: true });
		Object.defineProperty(copy, 'clipboardData', { value: { setData } });
		editor.dispatchEvent(copy);
		const lines = body.split('\n');
		lines.splice(1, 0, '');
		expect(setData).toHaveBeenCalledWith('text/plain', lines.join('\n'));
	});

	it('keeps the text node when the browser types a trailing NBSP', () => {
		const { container } = render(BodyEditor, { props: { body: 'ab' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		const node = line.firstChild!;
		node.textContent = 'ab ';
		select(line, 3);
		editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
		flushSync();

		expect(line.firstChild).toBe(node);
		expect(window.getSelection()?.focusOffset).toBe(3);
	});

	it('copies the whole body from a select-all anchored on the editor host', () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] First task\nplain middle\n[ ] Last task' }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		// Ctrl/Cmd+A anchors the selection on the host element itself, not a text node.
		const range = document.createRange();
		range.setStart(editor, 0);
		range.setEnd(editor, editor.childNodes.length);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);

		const setData = vi.fn();
		const copy = new Event('copy', { bubbles: true, cancelable: true });
		Object.defineProperty(copy, 'clipboardData', { value: { setData } });
		editor.dispatchEvent(copy);

		expect(copy.defaultPrevented).toBe(true);
		expect(setData).toHaveBeenCalledWith(
			'text/plain',
			'[ ] First task\nplain middle\n[ ] Last task'
		);
	});

	it('keeps task focus when selected text is deleted from the focused task', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] Focused task' }
		});
		showTask(container, 0);
		await tick();
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const task = container.querySelector('[data-line-text]') as HTMLElement;
		select(task, 0, task, 'Focused '.length);

		const beforeInput = new InputEvent('beforeinput', {
			bubbles: true,
			cancelable: true,
			inputType: 'deleteContentBackward'
		});
		editor.dispatchEvent(beforeInput);
		await tick();

		expect(lineTexts(container)).toEqual(['task']);
		expect(container.querySelector('[data-focus-group]')).not.toBeNull();
		expect(document.activeElement).toBe(editor);
		expect(window.getSelection()?.anchorOffset).toBe(0);
		expect(focusedRoot(container)).toBe('task');
	});

	it('keeps task focus when selected text is deleted from a subtask and can undo the deletion', async () => {
		const { container } = render(BodyEditor, {
			props: {
				body: '[ ] Parent\n  [ ] Focused subtask'
			}
		});
		showTask(container, 0);
		await tick();
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const subtask = container.querySelectorAll('[data-line-text]')[1];
		select(subtask, 'Focused '.length, subtask, 'Focused sub'.length);

		editor.dispatchEvent(
			new InputEvent('beforeinput', {
				bubbles: true,
				cancelable: true,
				inputType: 'deleteContentBackward'
			})
		);
		await tick();

		expect(lineTexts(container)).toEqual(['Parent', 'Focused task']);
		expect(container.querySelector('[data-focus-group]')).not.toBeNull();
		expect(document.activeElement).toBe(editor);
		expect(focusedRoot(container)).toBe('Parent');

		await fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
		await tick();

		expect(lineTexts(container)).toEqual(['Parent', 'Focused subtask']);
		expect(container.querySelector('[data-focus-group]')).not.toBeNull();
	});

	it('removes a fully selected task row', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] Remove task\n[ ] Keep task' }
		});
		showTask(container, 0);
		await tick();
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const task = container.querySelector('[data-line-text]') as HTMLElement;
		select(task, 0, task, 'Remove task'.length);

		editor.dispatchEvent(
			new InputEvent('beforeinput', {
				bubbles: true,
				cancelable: true,
				inputType: 'deleteContentBackward'
			})
		);
		await tick();

		expect(lineTexts(container)).toEqual(['Keep task']);
		expect(container.querySelectorAll('[data-task-row]')).toHaveLength(1);
	});

	it('turns an empty first-row task back into a plain line with Backspace', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] \nAfter' }
		});
		showTask(container, 0);
		await tick();
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const task = container.querySelector('[data-line-text]') as HTMLElement;
		select(task, 0);

		await fireEvent.keyDown(editor, { key: 'Backspace' });

		expect(lineTexts(container)).toEqual(['', 'After']);
		expect(container.querySelector('[data-editor-line="0"] [data-checklist-toggle]')).toBeNull();
		expect(container.querySelector('[data-focus-group]')).toBeNull();
	});

	it('undoes and redoes a selected-text deletion while restoring the caret', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] Focused task' }
		});
		showTask(container, 0);
		await tick();
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const task = container.querySelector('[data-line-text]') as HTMLElement;
		select(task, 0, task, 'Focused '.length);

		editor.dispatchEvent(
			new InputEvent('beforeinput', {
				bubbles: true,
				cancelable: true,
				inputType: 'deleteContentBackward'
			})
		);
		await tick();
		expect(lineTexts(container)).toEqual(['task']);

		await fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
		await tick();
		expect(lineTexts(container)).toEqual(['Focused task']);
		expect(window.getSelection()?.anchorOffset).toBe(0);
		expect(window.getSelection()?.focusOffset).toBe('Focused '.length);

		await fireEvent.keyDown(editor, { key: 'Z', ctrlKey: true, shiftKey: true });
		await tick();
		expect(lineTexts(container)).toEqual(['task']);
		expect(container.querySelector('[data-focus-group]')).not.toBeNull();
	});

	it('cuts the selected task rows from the model', async () => {
		const { container } = render(BodyEditor, {
			props: {
				body: '[ ] First task\n[ ] Second task\n[ ] Keep'
			}
		});
		showTask(container, 0);
		await tick();
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const tasks = container.querySelectorAll('[data-line-text]');
		select(tasks[0], 0, tasks[1], 'Second task'.length);

		const setData = vi.fn();
		const cut = new Event('cut', { bubbles: true, cancelable: true });
		Object.defineProperty(cut, 'clipboardData', { value: { setData } });
		editor.dispatchEvent(cut);
		await tick();

		expect(cut.defaultPrevented).toBe(true);
		expect(setData).toHaveBeenCalledWith('text/plain', '[ ] First task\n[ ] Second task');
		expect(lineTexts(container)).toEqual(['Keep']);
		expect(container.querySelectorAll('[data-task-row]')).toHaveLength(1);
		expect(focusedRoot(container)).toBe('Keep');
	});

	it('removes a fully selected single row instead of leaving a micro row', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] Keep before\nplain row to remove\n[ ] Keep after' }
		});
		showTask(container, 1);
		await tick();
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const row = container.querySelector('[data-editor-line="1"] [data-line-text]') as HTMLElement;
		select(row, 0, row, 'plain row to remove'.length);
		const beforeInput = new InputEvent('beforeinput', {
			bubbles: true,
			cancelable: true,
			inputType: 'deleteContentBackward'
		});

		editor.dispatchEvent(beforeInput);
		await tick();

		expect(lineTexts(container)).toEqual(['Keep before', 'Keep after']);
		expect(container.querySelectorAll('[data-editor-line]')).toHaveLength(2);
		expect(container.querySelector('[data-focus-group]')).not.toBeNull();
	});

	it.each([
		['the only word of a row', 'Above\none\nBelow', 0, 3, 'One', 'Above\nOne\nBelow'],
		['the only word of a task', '[ ] Above\n[ ] one', 0, 3, 'One', '[ ] Above\n[ ] One'],
		['a word inside a row', 'Above\nsee teh cat', 4, 7, 'the', 'Above\nsee the cat'],
		['a letter it takes back', 'Above\nxyAbc', 1, 2, '', 'Above\nxAbc'],
		['the word before a dash', 'Above\nteh - foo', 0, 3, 'the', 'Above\nthe - foo']
	])(
		'lets an Android keyboard replace %s once',
		async (_, body, start, end, replacement, expected) => {
			const { container, component } = render(BodyEditor, { props: { body } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			editor.focus();
			caretAt(container, 1, end);
			const edit = (inputType: string, data?: string) =>
				editor.dispatchEvent(
					new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data })
				);

			// The text is selected and deleted, and the other one typed, each behind its own key.
			await fireEvent.keyDown(editor, { key: 'Unidentified', keyCode: 229 });
			const row = container.querySelectorAll('[data-line-text]')[1] as HTMLElement;
			select(row, start, row, end);
			edit('deleteContentBackward');
			// Chrome deletes the range it was told to, whether or not the event was canceled.
			await tick();
			const text = document.createTreeWalker(
				container.querySelectorAll('[data-line-text]')[1],
				NodeFilter.SHOW_TEXT
			);
			(text.nextNode() as Text | null)?.deleteData(start, end - start);
			editor.dispatchEvent(
				new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })
			);
			await tick();
			await fireEvent.keyUp(editor, { key: 'Unidentified', keyCode: 229 });
			if (replacement) {
				caretAt(container, 1, start);
				await fireEvent.keyDown(editor, { key: 'Unidentified', keyCode: 229 });
				edit('insertText', replacement);
				await tick();
			}

			expect(component.syncBodyNow()).toBe(expected);
			expect(lineTexts(container).join('\n')).toBe(expected.replaceAll('[ ] ', ''));
			component.undo();
			if (replacement) component.undo();
			await tick();
			expect(component.syncBodyNow()).toBe(body);
		}
	);

	it('pastes multiple clipboard lines as structured task rows', async () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] ' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const emptyTask = container.querySelector('[data-line-text]') as HTMLElement;
		select(emptyTask, 0);

		const paste = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', {
			value: { getData: () => '[ ] First task\n  [x] Second task' }
		});
		editor.dispatchEvent(paste);
		await tick();

		expect(paste.defaultPrevented).toBe(true);
		expect(lineTexts(container)).toEqual(['First task', 'Second task']);
		expect(container.querySelectorAll('[data-task-row]')).toHaveLength(2);
		expect(
			container.querySelector('[data-editor-line="1"] [data-checklist-toggle]')?.className
		).toContain('checked');
		expect(
			[...editor.childNodes].filter(
				(node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()
			)
		).toHaveLength(0);
	});

	it('keeps the caret before the suffix after pasting a multiline list', async () => {
		const { container } = render(BodyEditor, { props: { body: 'suffix' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		select(container.querySelector('[data-line-text]') as HTMLElement, 0);
		const paste = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', {
			value: { getData: () => '- first\n  [ ] last' }
		});

		editor.dispatchEvent(paste);
		await tick();

		expect(lineTexts(container)).toEqual(['first', 'lastsuffix']);
		const last = container.querySelector('[data-editor-line="1"] [data-line-text]') as Element;
		expect(rawCaretText(last)).toBe('last');
	});

	it('indents the current text segment with Tab and outdents with Control+Tab', async () => {
		const { container } = render(BodyEditor, { props: { body: 'Hello' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		select(container.querySelector('[data-line-text]') as HTMLElement, 0);

		const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
		editor.dispatchEvent(tab);
		await tick();

		expect(tab.defaultPrevented).toBe(true);
		expect(lineTexts(container)).toEqual(['  Hello']);
		expect(document.activeElement).toBe(editor);

		const controlTab = new KeyboardEvent('keydown', {
			key: 'Tab',
			ctrlKey: true,
			bubbles: true,
			cancelable: true
		});
		editor.dispatchEvent(controlTab);
		await tick();

		expect(controlTab.defaultPrevented).toBe(true);
		expect(lineTexts(container)).toEqual(['Hello']);
	});

	it('releases Shift+Tab only after outdenting the first row', async () => {
		const { container } = render(BodyEditor, { props: { body: '  Hello' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		showTask(container, 0, 0);
		const back = () => fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true });
		expect(await back()).toBe(false);
		expect(lineTexts(container)).toEqual(['Hello']);
		expect(await back()).toBe(true);
	});

	function withFooter(body: string) {
		const { container, component } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector<HTMLElement>('[data-body-editor]')!;
		const footer = document.createElement('footer');
		const attach = document.createElement('button');
		footer.append(attach);
		container.append(footer);
		const tab = () => fireEvent.keyDown(editor, { key: 'Tab' });
		return { container, component, editor, footer, attach, tab };
	}

	it.each(['last', '[ ] last', '[ ] first\n  [ ] last', '- last', '- first\n        - last'])(
		'leaves a final row that cannot nest and skips inner controls for %j',
		async (body) => {
			const { container, component, footer, attach, tab } = withFooter(body);
			const disabled = document.createElement('button');
			disabled.disabled = true;
			const skipped = document.createElement('button');
			skipped.tabIndex = -1;
			const hidden = document.createElement('button');
			hidden.hidden = true;
			const inert = document.createElement('div');
			inert.setAttribute('inert', '');
			inert.append(document.createElement('button'));
			footer.prepend(disabled, skipped, hidden, inert);
			showTask(container, body.split('\n').length - 1, 4);
			expect(await tab()).toBe(false);
			expect(document.activeElement).toBe(attach);
			expect(component.syncBodyNow()).toBe(body);
		}
	);

	it.each(['[ ] ', '- '])('nests a final %sitem under one of its kind', async (prefix) => {
		const { container, component, editor, tab } = withFooter(prefix + 'one\n' + prefix + 'two');
		showTask(container, 1, 3);
		await tab();
		expect(document.activeElement).toBe(editor);
		expect(component.syncBodyNow()).toBe(prefix + 'one\n  ' + prefix + 'two');
	});

	it('keeps Tab inside a middle row even at its end', async () => {
		const { container, editor, tab } = withFooter('one\ntwo\nthree');
		showTask(container, 1, 3);
		await tab();
		expect(document.activeElement).toBe(editor);
		expect(lineTexts(container)).toEqual(['one', '  two', 'three']);
	});

	it('indents at the end of the last code row instead of focusing the footer', async () => {
		const { container, editor, tab } = withFooter('~~~js\ncode');
		showTask(container, 1, 4);
		await tab();
		expect(document.activeElement).toBe(editor);
		expect(lineTexts(container)).toEqual(['~~~js', '  code']);
	});

	it('skips the language and copy controls of a preceding block on the way out', async () => {
		const { container, attach, tab } = withFooter('~~~js\ncode\n~~~\nlast');
		showTask(container, 3, 4);
		await tab();
		expect(document.activeElement).toBe(attach);
	});

	it('leaves a deepest draft for the footer, removing it on blur', async () => {
		const { container, editor, attach, tab } = withFooter('[ ] task');
		showTask(container, 0, 4);
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tab();
		expect(document.activeElement).toBe(editor);
		expect(container.querySelector('[aria-label="Make top-level task"]')).not.toBeNull();
		await tab();
		expect(document.activeElement).toBe(attach);
		expect(lineTexts(container)).toEqual(['task']);
	});

	it('lets the browser handle Tab when no control follows the body', async () => {
		const { container } = render(BodyEditor, { props: { body: 'end' } });
		const editor = container.querySelector<HTMLElement>('[data-body-editor]')!;
		showTask(container, 0, 3);
		expect(await fireEvent.keyDown(editor, { key: 'Tab' })).toBe(true);
		expect(lineTexts(container)).toEqual(['end']);
	});

	it('outdents a text segment with Shift+Tab', async () => {
		const { container } = render(BodyEditor, { props: { body: '  Hello' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		select(container.querySelector('[data-line-text]') as HTMLElement, 2);

		await fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true });
		await tick();

		expect(lineTexts(container)).toEqual(['Hello']);
	});

	it('indents a selection that spans whole editor rows', async () => {
		const { container } = render(BodyEditor, { props: { body: 'First\nSecond\nThird' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const rows = [...container.querySelectorAll('[data-editor-line]')];
		const range = document.createRange();
		range.setStart(rows[0], 0);
		range.setEnd(rows[1], rows[1].childNodes.length);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();

		expect(lineTexts(container)).toEqual(['  First', '  Second', 'Third']);
		expect(window.getSelection()?.isCollapsed).toBe(false);
		expect(window.getSelection()?.toString()).toContain('First');
		expect(window.getSelection()?.toString()).toContain('Second');

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();

		expect(lineTexts(container)).toEqual(['    First', '    Second', 'Third']);
	});

	it('indents every selected text segment and keeps the selection', async () => {
		const { container } = render(BodyEditor, { props: { body: 'First\nSecond' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const rows = container.querySelectorAll('[data-line-text]');
		select(rows[0], 0, rows[1], 'Second'.length);

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();

		expect(lineTexts(container)).toEqual(['  First', '  Second']);
		expect(window.getSelection()?.toString()).toContain('First');
		expect(window.getSelection()?.toString()).toContain('Second');
		expect(window.getSelection()?.isCollapsed).toBe(false);

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();

		expect(lineTexts(container)).toEqual(['    First', '    Second']);
		expect(window.getSelection()?.toString()).toContain('First');
		expect(window.getSelection()?.toString()).toContain('Second');
	});

	it('does not indent the previous line when the range starts on a row boundary', async () => {
		const { container } = render(BodyEditor, { props: { body: 'a\nb\nc' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const rows = [...container.querySelectorAll('[data-editor-line]')];
		const texts = [...container.querySelectorAll('[data-line-text]')];
		const range = document.createRange();
		// Shift+ArrowUp from C to the start of B lands here: B's row start is the
		// same DOM point as the end of A, which intersectsNode treats as selecting A.
		range.setStart(rows[1], 0);
		range.setEnd(textNode(texts[2]), 'c'.length);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();

		expect(lineTexts(container)).toEqual(['a', '  b', '  c']);
	});

	it('does not indent a line whose only selected point is its trailing boundary', async () => {
		const { container } = render(BodyEditor, { props: { body: 'a\nb\nc' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const texts = [...container.querySelectorAll('[data-line-text]')];
		const range = document.createRange();
		range.setStart(textNode(texts[0]), 'a'.length);
		range.setEnd(textNode(texts[2]), 'c'.length);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();

		expect(lineTexts(container)).toEqual(['a', '  b', '  c']);
	});

	it('indents a reversed keyboard selection of later lines only', async () => {
		const { container } = render(BodyEditor, { props: { body: 'a\nb\nc' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const texts = [...container.querySelectorAll('[data-line-text]')];
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.setBaseAndExtent(textNode(texts[2]), 'c'.length, textNode(texts[1]), 0);

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();

		expect(lineTexts(container)).toEqual(['a', '  b', '  c']);
		expect(window.getSelection()?.toString()).toContain('b');
		expect(window.getSelection()?.toString()).toContain('c');
		expect(window.getSelection()?.toString()).not.toContain('a');
	});

	it('indents a text segment more than four times', async () => {
		const { container } = render(BodyEditor, { props: { body: 'Hello' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		select(container.querySelector('[data-line-text]') as HTMLElement, 0);

		for (let step = 0; step < 5; step++) {
			await fireEvent.keyDown(editor, { key: 'Tab' });
			await tick();
		}

		expect(lineTexts(container)).toEqual([`${'  '.repeat(5)}Hello`]);
	});

	it('keeps a partial selection after indenting a line', async () => {
		const { container } = render(BodyEditor, { props: { body: 'Hello world' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		select(line, 6, line, 11);

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();

		expect(lineTexts(container)).toEqual(['  Hello world']);
		expect(window.getSelection()?.toString()).toBe('world');
	});

	it('inserts text through the public paste path at the current caret', async () => {
		const { component, container } = render(BodyEditor, { props: { body: 'Hello world' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 0, 5);

		expect(component.insertTextAtCaret(' brave')).toBe(true);
		await tick();

		expect(lineTexts(container)).toEqual(['Hello brave world']);
	});

	it('nests a checklist line under the previous task with Tab', async () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] parent\n[ ] child' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const rows = container.querySelectorAll('[data-line-text]');
		select(rows[1], 0);

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();

		expect(lineTexts(container)).toEqual(['parent', 'child']);
		expect(
			container.querySelector('[data-editor-line="1"] [data-checklist-toggle]')?.className
		).toContain('scrapscache-checklist__root--indented_true');
		expect(container.querySelector('[data-editor-line="1"]')?.getAttribute('style')).toContain(
			'padding-left'
		);
	});

	it.each([
		['copy', 0, 'parent'],
		['cut', 0, 'parent'],
		['copy', 1, 'child'],
		['cut', 1, 'child']
	])('takes only the label on %s of one complete task (row %i)', (type, rowIndex, expected) => {
		const { container } = render(BodyEditor, { props: { body: '[ ] parent\n  [x] child' } });
		const row = container.querySelectorAll('[data-line-text]')[rowIndex];
		select(row, 0, row, expected.length);
		const setData = vi.fn();
		const event = new Event(type, { bubbles: true, cancelable: true });
		Object.defineProperty(event, 'clipboardData', { value: { setData } });
		container.querySelector('[data-body-editor]')!.dispatchEvent(event);
		expect(setData).toHaveBeenCalledWith('text/plain', expected);
	});

	it.each(['copy', 'cut'])(
		'preserves task markers on %s across multiple task rows with indent and check state',
		(type) => {
			const { container } = render(BodyEditor, { props: { body: '[ ] parent\n  [x] child' } });
			const rows = container.querySelectorAll('[data-line-text]');
			select(rows[0], 0, rows[1], 'child'.length);
			const setData = vi.fn();
			const event = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperty(event, 'clipboardData', { value: { setData } });
			container.querySelector('[data-body-editor]')!.dispatchEvent(event);
			expect(setData).toHaveBeenCalledWith('text/plain', '[ ] parent\n  [x] child');
		}
	);

	it('keeps pasted task text in the draft and allows another sub-task immediately', () => {
		const { component, container } = render(BodyEditor, { props: { body: '[ ] parent' } });
		openSubtask(container);
		component.insertTextAtCaret('[x] child');
		expect(component.syncBodyNow()).toBe('[ ] parent\n  [ ] child');
		input(container.querySelector('[data-body-editor]')!, 'insertParagraph');
		expect(lineTexts(container)).toEqual(['parent', 'child', '']);
	});

	it('retains destination indent and checked status when pasting single task markdown at start of an existing task', () => {
		const { component, container } = render(BodyEditor, {
			props: { body: '[ ] parent\n  [x] old tail' }
		});
		const rows = container.querySelectorAll('[data-line-text]');
		select(rows[1], 0, rows[1], 3);
		component.insertTextAtCaret('[ ] new');
		expect(component.syncBodyNow()).toBe('[ ] parent\n  [x] new tail');
		expect(caretPoint(container)).toBe('1:3');

		// Replacing selected text with an empty task marker clears the selection without dropping the row.
		const updated = container.querySelectorAll('[data-line-text]');
		select(updated[1], 0, updated[1], 'new tail'.length);
		component.insertTextAtCaret('[ ] ');
		expect(component.syncBodyNow()).toBe('[ ] parent\n  [x] ');
		expect(caretPoint(container)).toBe('1:0');
	});

	it('retains destination task state across a multi-line selection paste and preserves bullet paste', () => {
		const { component, container } = render(BodyEditor, {
			props: { body: '[ ] parent\n  [x] first\n[ ] second tail' }
		});
		const rows = container.querySelectorAll('[data-line-text]');
		select(rows[1], 0, rows[2], 'second'.length);
		component.insertTextAtCaret('[ ] merged');
		expect(component.syncBodyNow()).toBe('[ ] parent\n  [x] merged tail');

		const updated = container.querySelectorAll('[data-line-text]');
		select(updated[1], 0, updated[1], 'merged tail'.length);
		component.insertTextAtCaret('- bullet item');
		expect(component.syncBodyNow()).toBe('[ ] parent\n- bullet item');
	});

	it('moves the focused task in and out, preserving the caret, checkmark and undo', () => {
		const { component, container } = render(BodyEditor, {
			props: { body: '[ ] parent\n[x] child' }
		});
		showTask(container, 1, 3);
		const child = container.querySelectorAll('[data-line-text]')[1];
		swipeTask(child, 60);
		expect(component.syncBodyNow()).toBe('[ ] parent\n  [x] child');
		expect(focusedRoot(container)).toBe('parent');
		expect(caretPoint(container)).toBe('1:3');
		swipeTask(child, -60);
		expect(component.syncBodyNow()).toBe('[ ] parent\n[x] child');
		expect(focusedRoot(container)).toBe('child');
		component.undo();
		expect(component.syncBodyNow()).toBe('[ ] parent\n  [x] child');
	});

	it('ignores short, vertical and cancelled swipes, checkboxes and the first task', () => {
		const initial = '[ ] First\n[ ] Second';
		const { container, component } = render(BodyEditor, { props: { body: initial } });
		const rows = container.querySelectorAll('[data-line-text]');
		swipeTask(rows[0], 60);
		swipeTask(rows[1], 20);
		swipeTask(rows[1], 60, 55);
		swipeTask(rows[1], 60, 0, true);
		swipeTask(container.querySelectorAll('[data-checklist-toggle]')[1], 60);
		expect(component.syncBodyNow()).toBe(initial);
		swipeTask(rows[1], 60);
		expect(component.syncBodyNow()).toBe('[ ] First\n  [ ] Second');
		expect(document.activeElement).not.toBe(container.querySelector('[data-body-editor]'));
	});

	it('accepts a tab from a software keyboard without inserting whitespace', () => {
		const { component, container } = render(BodyEditor, {
			props: { body: '[ ] parent\n[ ] child' }
		});
		showTask(container, 1, 2);
		container.querySelector('[data-body-editor]')!.dispatchEvent(
			new InputEvent('beforeinput', {
				bubbles: true,
				cancelable: true,
				inputType: 'insertText',
				data: '\t'
			})
		);
		expect(component.syncBodyNow()).toBe('[ ] parent\n  [ ] child');
		expect(caretPoint(container)).toBe('1:2');
	});

	it('discards a draft and accepts new taps when keyboard dismissal sends no click', () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] one\n[ ] two' } });
		openSubtask(container);
		expect(lineTexts(container)).toEqual(['one', '', 'two']);
		touchPointer(document.body, 'pointerdown', 4);
		document.body.dispatchEvent(new Event('touchend', { bubbles: true }));
		(container.querySelector('[data-body-editor]') as HTMLElement).blur();
		flushSync();
		expect(focusedRoot(container)).toBeNull();
		expect(lineTexts(container)).toEqual(['one', 'two']);
		showTask(container, 1);
		expect(focusedRoot(container)).toBe('two');
		showTask(container, 0);
		expect(focusedRoot(container)).toBe('one');
	});

	it('puts a tapped caret before the character that holds an empty row open', () => {
		const { container } = render(BodyEditor, { props: { body: 'one\n' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const holder = container.querySelectorAll('[data-line-text]')[1].firstChild!;
		editor.focus();
		touchPointer(editor, 'pointerdown', 5);
		touchPointer(editor, 'pointerup', 5);
		// iOS leaves it behind the character, and its keyboard then offers no capital.
		window.getSelection()!.collapse(holder, 1);
		holder.parentElement!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(window.getSelection()!.anchorNode).toBe(holder);
		expect(window.getSelection()!.anchorOffset).toBe(0);
	});

	it('restores a single copied checklist line as a task', async () => {
		const { container } = render(BodyEditor, { props: { body: '' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		select(container.querySelector('[data-line-text]') as HTMLElement, 0);
		const paste = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', {
			value: { getData: () => '[x] Finished task' }
		});

		editor.dispatchEvent(paste);
		await tick();

		expect(lineTexts(container)).toEqual(['Finished task']);
		expect(container.querySelector('[data-checklist-toggle]')?.className).toContain(
			'scrapscache-checklist__root--checked_true'
		);
	});

	it('lets the owner transform an empty-editor paste even without a caret', async () => {
		const lifted: string[] = [];
		const { container } = render(BodyEditor, {
			props: {
				body: '',
				transformPaste: (raw: string) => {
					lifted.push(raw);
					return 'body-from-owner';
				}
			}
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;

		const paste = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', { value: { getData: () => '# Heading' } });
		editor.dispatchEvent(paste);
		await tick();

		expect(lifted).toEqual(['# Heading']);
		expect(lineTexts(container)).toEqual(['body-from-owner']);
	});

	it('lets the public paste path lift a copied heading without a caret', async () => {
		const lifted: string[] = [];
		const { component, container } = render(BodyEditor, {
			props: {
				body: '',
				transformPaste: (raw: string) => {
					lifted.push(raw);
					return 'body-from-owner';
				}
			}
		});

		expect(component.insertTextAtCaret('# Heading\nbody')).toBe(true);
		await tick();

		expect(lifted).toEqual(['# Heading\nbody']);
		expect(lineTexts(container)).toEqual(['body-from-owner']);
	});

	it('keeps raw text on the empty editor when the owner declines without a caret', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '', transformPaste: () => null }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;

		const paste = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'raw\ntext' } });
		editor.dispatchEvent(paste);
		await tick();

		expect(lineTexts(container)).toEqual(['raw', 'text']);
	});
});

describe('BodyEditor markdown bullets', () => {
	it('renders markdown bullet rows with a marker', () => {
		const { container } = render(BodyEditor, { props: { body: '- Milk\n* Bread' } });
		expect(lineTexts(container)).toEqual(['Milk', 'Bread']);
		expect(container.querySelectorAll('[data-bullet-row]')).toHaveLength(2);
		expect(container.querySelectorAll('[data-task-row]')).toHaveLength(0);
	});

	it('continues a bullet list with Enter and exits on an empty bullet', async () => {
		const { container } = render(BodyEditor, { props: { body: '- Milk' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		select(line, 'Milk'.length);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();

		expect(lineTexts(container)).toEqual(['Milk', '']);
		expect(container.querySelectorAll('[data-bullet-row]')).toHaveLength(2);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();

		expect(container.querySelectorAll('[data-bullet-row]')).toHaveLength(1);
		expect(lineTexts(container)).toEqual(['Milk', '']);
		expect(document.activeElement).toBe(editor);
	});

	it('splits bullet text across two rows at the same level', async () => {
		const { container } = render(BodyEditor, { props: { body: '- Milk Bread' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		select(line, 'Milk '.length);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();

		expect(lineTexts(container)).toEqual(['Milk ', 'Bread']);
		expect(container.querySelectorAll('[data-bullet-row]')).toHaveLength(2);
	});

	it('converts a typed dash prefix into a bullet while editing', async () => {
		const { container } = render(BodyEditor, { props: { body: 'Milk' } });
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		select(line, 0);

		line.textContent = '- Milk';
		await fireEvent.input(line);

		expect(lineTexts(container)).toEqual(['Milk']);
		expect(container.querySelectorAll('[data-bullet-row]')).toHaveLength(1);
	});

	it('pastes bullet lines as bullet rows', async () => {
		const { container } = render(BodyEditor, { props: { body: '' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		select(container.querySelector('[data-line-text]') as HTMLElement, 0);

		const paste = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', {
			value: { getData: () => '- Milk\n* Bread' }
		});
		editor.dispatchEvent(paste);
		await tick();

		expect(paste.defaultPrevented).toBe(true);
		expect(lineTexts(container)).toEqual(['Milk', 'Bread']);
		expect(container.querySelectorAll('[data-bullet-row]')).toHaveLength(2);
	});

	it('copies a whole bullet line with its markdown marker', async () => {
		const { container } = render(BodyEditor, { props: { body: '- Milk\nplain' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const rows = container.querySelectorAll('[data-line-text]');
		select(rows[0], 0, rows[0], 'Milk'.length);

		const setData = vi.fn();
		const copy = new Event('copy', { bubbles: true, cancelable: true });
		Object.defineProperty(copy, 'clipboardData', { value: { setData } });
		editor.dispatchEvent(copy);

		expect(setData).toHaveBeenCalledWith('text/plain', '- Milk');
	});

	it('indents bullet rows with Tab and outdents with Shift+Tab', async () => {
		const { container } = render(BodyEditor, { props: { body: '- Milk' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		select(container.querySelector('[data-line-text]') as HTMLElement, 0);

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();

		expect(lineTexts(container)).toEqual(['Milk']);
		expect(container.querySelectorAll('[data-bullet-row]')).toHaveLength(1);
		expect(container.querySelector('[data-editor-line="0"]')?.getAttribute('style')).toContain(
			'padding-left'
		);

		await fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true });
		await tick();

		expect(
			container.querySelector('[data-editor-line="0"]')?.getAttribute('style') ?? ''
		).not.toContain('padding-left');
	});

	it('outdents a nested bullet with Backspace while keeping its text', async () => {
		const { container } = render(BodyEditor, { props: { body: '  - Milk' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		select(container.querySelector('[data-line-text]') as HTMLElement, 0);

		await fireEvent.keyDown(editor, { key: 'Backspace' });
		await tick();

		expect(lineTexts(container)).toEqual(['Milk']);
		expect(container.querySelectorAll('[data-bullet-row]')).toHaveLength(1);
		expect(
			container.querySelector('[data-editor-line="0"]')?.getAttribute('style') ?? ''
		).not.toContain('padding-left');
	});

	it('renders inline Markdown without changing the editable raw body', () => {
		const { container } = render(BodyEditor, {
			props: { body: '**bold** *italic* `code` ~~removed~~' }
		});
		const line = container.querySelector('[data-line-text]') as HTMLElement;

		expect(line.textContent).toBe('**bold** *italic* `code` ~~removed~~');
		expect(line.querySelector('.markdown-token-strong')?.textContent).toBe('bold');
		expect(line.querySelector('.markdown-token-emphasis')?.textContent).toBe('italic');
		expect(line.querySelector('.markdown-token-code')?.textContent).toBe('code');
		expect(line.querySelector('.markdown-token-strikethrough')?.textContent).toBe('removed');
		expect(line.querySelectorAll('.markdown-token-marker-hidden')).toHaveLength(0);
	});

	it('renders and edits a Markdown table without changing its source structure', async () => {
		const source = [
			'| Rule name | Matches path | Limit |',
			'| --- | --- | ---: |',
			'| register | `/api/sync/register` | 5 per hour |'
		].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		const table = container.querySelector('[data-markdown-editor-table]');

		expect(table).not.toBeNull();
		expect(table?.querySelectorAll('[data-markdown-table-cell]')).toHaveLength(6);
		expect(table?.querySelectorAll('[data-markdown-table-separator]')).toHaveLength(1);
		expect(table?.querySelector('.markdown-editor-table-header-cell')?.textContent).toBe(
			'Rule name'
		);
		expect(table?.querySelector('.markdown-token-code')?.textContent).toBe('/api/sync/register');
		expect(lineTexts(container)).toEqual(source.split('\n'));

		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const register = table?.querySelectorAll('[data-markdown-table-cell]')[3];
		const registerText = register
			? document.createTreeWalker(register, NodeFilter.SHOW_TEXT).nextNode()
			: null;
		if (!registerText) throw new Error('Expected the first table body cell');
		select(registerText, 'register'.length);
		const beforeInput = new InputEvent('beforeinput', {
			bubbles: true,
			cancelable: true,
			inputType: 'insertText',
			data: 's'
		});
		editor.dispatchEvent(beforeInput);
		await tick();

		expect(beforeInput.defaultPrevented).toBe(true);

		expect(lineTexts(container)[2]).toBe('| registers | `/api/sync/register` | 5 per hour |');
	});

	it('renders fenced code in the editor without showing its fences', () => {
		const source = [
			'```sh',
			'# Reads the VAPID pair',
			'wrangler d1 --remote --command "SELECT 1"',
			'```'
		].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		const code = container.querySelector('[data-markdown-editor-code-block]');

		expect(code).not.toBeNull();
		expect(code?.querySelectorAll('[data-markdown-code-fence]')).toHaveLength(2);
		expect(code?.querySelectorAll('[data-markdown-code-line]')).toHaveLength(2);
		expect(code?.querySelector('.markdown-code-token-comment')?.textContent).toBe(
			'# Reads the VAPID pair'
		);
		expect(code?.querySelector('.markdown-code-token-flag')?.textContent).toBe('--remote');
		expect(lineTexts(container)).toEqual(source.split('\n'));
	});

	it('copies the exact Markdown table source without moving focus', async () => {
		const source = [
			'| Rule name | Matches path | Limit |',
			'| --- | --- | ---: |',
			'| register | `/api/sync/register` | 5 per hour |'
		].join('\n');
		const writeText = vi.fn().mockResolvedValue(undefined);
		vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
		const { container } = render(BodyEditor, { props: { body: source } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const copy = container.querySelector('[aria-label="Copy table"]') as HTMLButtonElement;
		editor.focus();

		const pointerDown = new Event('pointerdown', { bubbles: true, cancelable: true });
		copy.dispatchEvent(pointerDown);
		await fireEvent.click(copy);

		expect(pointerDown.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(editor);
		expect(writeText).toHaveBeenCalledWith(source);
		expect(copy.getAttribute('aria-label')).toBe('Copied table');
	});

	it('copies only the contents of a fenced code block', async () => {
		const source = '```sh\n# comment\nwrangler d1 --remote\n```';
		const writeText = vi.fn().mockResolvedValue(undefined);
		vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
		const { container } = render(BodyEditor, { props: { body: source } });
		const copy = container.querySelector('[aria-label="Copy code"]') as HTMLButtonElement;

		await fireEvent.click(copy);

		expect(writeText).toHaveBeenCalledWith('# comment\nwrangler d1 --remote');
		expect(copy.getAttribute('aria-label')).toBe('Copied code');
	});

	it('keeps the last line visible when a fenced code block is not closed', () => {
		const { container } = render(BodyEditor, {
			props: { body: '```text\nnot closed' }
		});
		const code = container.querySelector('[data-markdown-editor-code-block]');

		expect(code?.querySelectorAll('[data-markdown-code-fence]')).toHaveLength(1);
		expect(code?.querySelectorAll('[data-markdown-code-line]')).toHaveLength(1);
		expect(code?.querySelector('[data-markdown-code-line] [data-line-text]')?.textContent).toBe(
			'not closed'
		);
	});

	it('puts only a complete Markdown table in its horizontal scroll container even in raw mode', () => {
		uiStore.rawMarkdown = true;
		const source = [
			'| Rule name | Matches path | Limit | Counting by | Action |',
			'| --- | --- | --- | --- | --- |',
			'| register | `/api/sync/register` | 5 per hour | IP | Block, 1 hour |',
			'',
			'Ordinary prose remains outside the table.'
		].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		const editor = container.querySelector('[data-body-editor]');
		const table = editor?.querySelector('[data-markdown-editor-table]');

		expect(editor?.classList).toContain('markdown-raw');
		expect(table?.querySelectorAll('[data-editor-line]')).toHaveLength(3);
		expect(table?.querySelector('.markdown-editor-table')).toBeTruthy();
		expect(table?.querySelectorAll('[data-markdown-table-cell]')).toHaveLength(10);
		expect(table?.contains(editor?.querySelector('[data-editor-line="4"]') ?? null)).toBe(false);
	});

	it('shows the rows of a note as they are stored, also after a link', async () => {
		const stored = 'https://shop.example/item?\n_id=1234567890\nhttps://youtu.be/dQw4w9WgXc_\n500g';
		const oninput = vi.fn();
		const { container, component } = render(BodyEditor, { props: { body: stored, oninput } });
		await tick();
		expect(lineTexts(container)).toEqual(stored.split('\n'));

		component.syncBodyNow();
		expect(oninput).not.toHaveBeenCalled();
	});

	it('wraps wide editor and raw Markdown blocks in horizontal scroll containers', () => {
		const source = [
			'| Column | Content |',
			'| --- | --- |',
			'| register | `/api/sync/register` |',
			'',
			'```sh',
			'wrangler d1 --remote --command "SELECT 1"',
			'```'
		].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		let scrolls = container.querySelectorAll('.markdown-block-scroll');
		expect(scrolls).toHaveLength(2);
		expect(scrolls[0].classList.contains('markdown-editor-table-scroll')).toBe(true);
		expect(scrolls[0].classList.contains('note-scrollbar-hidden')).toBe(false);
		expect(scrolls[1].classList.contains('markdown-editor-code-block')).toBe(true);
		expect(scrolls[1].classList.contains('note-scrollbar-hidden')).toBe(true);
		const shell = container.querySelector('.markdown-block-shell');
		expect(shell).not.toBeNull();
		const copyBtn = shell?.querySelector('.markdown-block-copy');
		expect(copyBtn?.nextElementSibling).toBe(shell?.querySelector('.markdown-block-scroll'));

		uiStore.rawMarkdown = true;
		const raw = render(BodyEditor, { props: { body: source } });
		scrolls = raw.container.querySelectorAll('.markdown-block-scroll');
		expect(scrolls).toHaveLength(2);
		expect(scrolls[0].querySelector('.markdown-editor-table')).not.toBeNull();
		expect(scrolls[1].classList.contains('markdown-editor-code-block')).toBe(true);
		expect(raw.container.querySelector('[data-markdown-editor-table]')).not.toBeNull();
	});

	it('keeps an empty raw line wide enough to show the caret', () => {
		uiStore.rawMarkdown = true;
		const { container } = render(BodyEditor, { props: { body: 'First\n\nThird' } });
		const emptyLine = container.querySelector('[data-editor-line="1"] [data-line-text]');

		expect(emptyLine).not.toBeNull();
		expect(emptyLine?.className).toContain('flex_1_1_0%');
		expect(emptyLine?.textContent).toBe('\u200b');
		expect(emptyLine?.firstChild?.nodeType).toBe(Node.TEXT_NODE);
	});

	it('keeps the raw caret position when a closing delimiter activates styling', async () => {
		const { container } = render(BodyEditor, { props: { body: '**bold' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		const source = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode();
		if (!source) throw new Error('Expected an editable text node');
		select(source, '**bold'.length);
		for (let typed = 0; typed < 2; typed++) {
			editor.dispatchEvent(
				new InputEvent('beforeinput', {
					bubbles: true,
					cancelable: true,
					inputType: 'insertText',
					data: '*'
				})
			);
		}
		await tick();

		const styledLine = container.querySelector('[data-line-text]') as HTMLElement;
		expect(styledLine.querySelector('.markdown-token-strong')?.textContent).toBe('bold');
		expect(rawCaretText(styledLine)).toBe('**bold**');
	});
});

describe('BodyEditor task editing', () => {
	it('opens every kind of row with an empty out-of-flow box that ends the iOS highlight shape', () => {
		const { container } = render(BodyEditor, {
			props: { body: 'plain\n[ ] task\n  [ ] sub\n- bullet\n```\ncode\n```\n| a |\n| - |\n| b |' }
		});
		const rows = [...container.querySelectorAll('[data-editor-line]')];

		expect(rows).toHaveLength(10);
		for (const row of rows) {
			const first = row.firstElementChild;
			expect(first?.className).toContain('scrapscache-note-body__selectionBreak');
			expect(first?.textContent).toBe('');
		}
	});

	it('leaves row geometry alone on focus, including inside code blocks', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] Write docs\n```md\n  - [ ] nested\n[ ] example\n```' }
		});
		const style = (index: number) =>
			(container.querySelector(`[data-editor-line="${index}"]`) as HTMLElement).style;

		showTask(container, 0);
		await tick();
		expect(style(0).width).toBe('');
		expect(style(2).marginLeft).toBe('');
		expect(style(2).width).toBe('');

		showTask(container, 3);
		await tick();
		expect(style(3).marginLeft).toBe('');
		expect(style(3).width).toBe('');
	});

	it('keeps every line in the same native editing host when a task receives focus', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] Parent\ncontext between tasks\n  [ ] Child' }
		});
		showTask(container, 0);
		await tick();

		expect(lineTexts(container)).toEqual(['Parent', 'context between tasks', 'Child']);
		expect(container.querySelectorAll('[contenteditable="plaintext-only"]')).toHaveLength(1);
	});

	it('hands focus to the line under a chunk click once the caret is there', async () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] First\n[ ] Second' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const second = container.querySelectorAll('[data-line-text]')[1];
		editor.focus();
		select(second, 1);

		await fireEvent.click(container.querySelector('[data-editor-chunk]') as HTMLElement);

		expect(focusedRoot(container)).toBe('Second');
	});

	it('shows only a direction arrow on an eligible empty task and restores its box on input', async () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] First\n[ ] ' } });
		const editor = container.querySelector<HTMLElement>('[data-body-editor]')!;
		const arrow = () => container.querySelector<HTMLButtonElement>('[data-task-level]');
		expect(arrow()).toBeNull();
		showTask(container, 1);
		expect(arrow()?.getAttribute('aria-label')).toBe('Make sub-task');
		expect(container.querySelectorAll('[data-checklist-toggle]')).toHaveLength(1);
		expect(container.querySelector('[data-placeholder]')).toBeNull();
		arrow()!.click();
		expect(arrow()?.getAttribute('aria-label')).toBe('Make top-level task');
		expect(caretPoint(container)).toBe('1:0');
		arrow()!.click();
		expect(caretPoint(container)).toBe('1:0');
		expect(document.activeElement).toBe(editor);
		await typeText(editor, 'x');
		expect(arrow()).toBeNull();
		expect(container.querySelectorAll('[data-checklist-toggle]')).toHaveLength(2);
	});

	it('keeps the normal checkbox when the first row cannot indent', () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] ' } });
		showTask(container, 0);
		expect(container.querySelector('[data-task-level]')).toBeNull();
		expect(container.querySelector('[data-checklist-toggle]')).not.toBeNull();
	});

	it('drops an empty sub-task when the caret leaves and keeps the new target', () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] Avocados\n[ ] Dark chocolate' }
		});
		openSubtask(container);
		expect(lineTexts(container)).toEqual(['Avocados', '', 'Dark chocolate']);
		showTask(container, 2, 3);
		expect(lineTexts(container)).toEqual(['Avocados', 'Dark chocolate']);
		expect(selectionLine()).toBe(1);
		expect(focusedRoot(container)).toBe('Dark chocolate');
	});

	it('ends task editing immediately on an outside press, even if it never clicks', () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] one\n[ ] two' } });
		showTask(container, 0);
		const outside = document.body.appendChild(document.createElement('button'));
		touchPointer(outside, 'pointerdown', 7);
		outside.focus();
		flushSync();
		expect(focusedRoot(container)).toBeNull();
		outside.remove();
	});

	it('moves task focus with the caret, never while a tap is still being placed', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] First\n[ ] Second\nPlain' }
		});
		showTask(container, 0);
		await tick();
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const second = container.querySelector('[data-editor-line="1"] [data-line-text]') as Element;
		editor.focus();
		caretAt(container, 0, 2);

		touchPointer(second, 'pointerdown', 3);
		touchPointer(second, 'pointerup', 3);
		// The page may focus the host first; the rows must not move under the finger.
		caretAt(container, 0, 0);
		document.dispatchEvent(new Event('selectionchange'));
		expect(focusedRoot(container)).toBe('First');

		// The browser places the caret, then clicks.
		caretAt(container, 1, 3);
		await fireEvent.click(second);
		expect(focusedRoot(container)).toBe('Second');

		// A caret moved from the keyboard carries the focus as well.
		const { container: plain } = render(BodyEditor, {
			props: { body: '[ ] First\nPlain' }
		});
		showTask(plain, 0);
		await tick();
		(plain.querySelector('[data-body-editor]') as HTMLElement).focus();
		caretAt(plain, 1, 2);
		document.dispatchEvent(new Event('selectionchange'));
		expect(focusedRoot(plain)).toBeNull();
	});

	it('settles task focus after a press that never clicks, wherever it is released', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] First\n[ ] Second' }
		});
		showTask(container, 0);
		await tick();
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const second = container.querySelector('[data-editor-line="1"] [data-line-text]') as Element;
		editor.focus();

		touchPointer(second, 'pointerdown', 4);
		touchPointer(document.body, 'pointerup', 4);
		caretAt(container, 1, 1);
		document.dispatchEvent(new Event('selectionchange'));
		expect(focusedRoot(container)).toBe('First');

		await vi.waitFor(() => expect(focusedRoot(container)).toBe('Second'));
	});
});

describe('BodyEditor composition', () => {
	it('commits unfinished phone input on blur without reopening the keyboard or freezing task focus', async () => {
		const { container, component } = render(BodyEditor, { props: { body: '[ ] one\n[ ] two' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		openSubtask(container);
		await fireEvent.compositionStart(editor);
		container.querySelectorAll('[data-line-text]')[1].textContent = '子';
		editor.blur();
		await tick();
		expect(component.syncBodyNow()).toBe('[ ] one\n  [ ] 子\n[ ] two');
		expect(document.activeElement).not.toBe(editor);
		expect(focusedRoot(container)).toBeNull();
		showTask(container, 2);
		expect(focusedRoot(container)).toBe('two');
	});

	it.each(['Enter', 'Backspace', 'Tab'])('leaves %s to the IME while composing', async (key) => {
		const { container } = render(BodyEditor, { props: { body: 'before\nafter' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 1, 0);
		await fireEvent.compositionStart(editor);
		const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });

		editor.dispatchEvent(event);
		await tick();

		expect(event.defaultPrevented).toBe(false);
		expect(lineTexts(container)).toEqual(['before', 'after']);
	});

	it('restores the caret when composition activates Markdown styling and undoes in one step', async () => {
		const oninput = vi.fn();
		const { container } = render(BodyEditor, { props: { body: '**bold', oninput } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		caretAt(container, 0, 6);
		await fireEvent.compositionStart(editor);
		line.firstChild!.textContent = '**bold**';
		select(line.firstChild!, 8);
		await fireEvent.input(editor, { inputType: 'insertCompositionText', isComposing: true });
		expect(oninput).not.toHaveBeenCalled();

		await fireEvent.compositionEnd(editor);
		await tick();

		const styled = container.querySelector('[data-line-text]') as Element;
		expect(styled.querySelector('.markdown-token-strong')?.textContent).toBe('bold');
		expect(rawCaretText(styled)).toBe('**bold**');
		await fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
		await tick();
		expect(lineTexts(container)).toEqual(['**bold']);
	});
});

describe('BodyEditor composition over a selection', () => {
	function mount(body: string) {
		const { container, component } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		/** Compose as a browser does: delete the selection in the DOM, then write at the caret. */
		async function compose(text: string) {
			await fireEvent.compositionStart(editor);
			const selection = window.getSelection()!;
			const range = selection.getRangeAt(0);
			range.deleteContents();
			let node = range.startContainer;
			let offset = range.startOffset;
			if (node.nodeType !== Node.TEXT_NODE) {
				node = node.insertBefore(document.createTextNode(''), node.childNodes[offset] ?? null);
				offset = 0;
			}
			(node as Text).insertData(offset, text);
			selection.collapse(node, offset + text.length);
			await fireEvent.input(editor, { inputType: 'insertCompositionText', isComposing: true });
			await fireEvent.compositionEnd(editor);
			await tick();
		}
		return { container, component, editor, compose };
	}

	it.each([
		['every row', 'Milk\nBread\nEggs', [0, 0], [2, 4], 'nové', 'nové slovo', '0:10'],
		['the only row', 'Milk', [0, 0], [0, 4], 'nové', 'nové slovo', '0:10'],
		['parts of rows', 'alpha\nbeta\ngamma', [0, 2], [2, 3], 'X', 'alX slovoma', '0:9'],
		['a word', 'say hello world', [0, 4], [0, 9], 'dear', 'say dear slovo world', '0:14'],
		['a task', '[x] one\n[ ] two', [0, 0], [0, 3], 'X', '[x] X slovo\n[ ] two', '0:7'],
		['a line break', 'one\ntwo', [0, 3], [1, 0], 'X', 'oneX slovotwo', '0:10']
	] as const)('replaces %s', async (_label, body, from, to, text, saved, caret) => {
		const { container, component, editor, compose } = mount(body);
		selectBetween(container, [...from], [...to]);

		await compose(text);
		for (const key of ' slovo') await typeText(editor, key);

		expect(component.syncBodyNow()).toBe(saved);
		expect(caretPoint(container)).toBe(caret);
	});

	it('undoes a composition over rows in one step, also a cancelled one', async () => {
		const { container, component, compose, editor } = mount('Milk\nBread');
		selectBetween(container, [0, 0], [1, 5]);
		await compose('nové');
		expect(component.undo()).toBe(true);
		await vi.waitFor(() => expect(lineTexts(container)).toEqual(['Milk', 'Bread']));

		selectBetween(container, [0, 0], [1, 5]);
		await fireEvent.compositionStart(editor);
		await fireEvent.compositionEnd(editor);
		expect(component.syncBodyNow()).toBe('');
		expect(component.undo()).toBe(true);
		await vi.waitFor(() => expect(lineTexts(container)).toEqual(['Milk', 'Bread']));
	});

	it('keeps the spaces typed between words composed in a table cell', async () => {
		const { container, component, editor, compose } = mount('| a | b |\n| - | - |\n| x |   |');
		caretAt(container, 2, 6);
		await compose('call');
		await typeText(editor, ' ');
		await compose('Anna');
		await typeText(editor, ' ');
		await compose('today');
		expect(component.syncBodyNow()).toContain('call Anna today');
		await typeText(editor, '!');
		expect(component.syncBodyNow()).toContain('call Anna today!');
	});

	it('leaves the non-breaking spaces of every row alone', async () => {
		const { container, component, compose } = mount('10\u00a0km\nother');
		caretAt(container, 1, 5);
		await compose('\u00a0x');
		expect(component.syncBodyNow()).toBe('10\u00a0km\nother x');
	});

	it('writes a composed letter at every cursor', async () => {
		const { container, component, editor, compose } = mount('vona vona\nvona');
		caretAt(container, 0, 1);
		await fireEvent.keyDown(editor, { code: 'KeyL', key: 'l', ctrlKey: true, shiftKey: true });
		await typeText(editor, 'v');
		await compose('ô');
		await typeText(editor, 'na');
		expect(component.syncBodyNow()).toBe('vôna vôna\nvôna');
		expect(component.undo()).toBe(true);
		await vi.waitFor(() => expect(lineTexts(container)).toEqual(['vona vona', 'vona']));
	});

	it('replaces the selection of every cursor with a composed letter', async () => {
		const { container, component, editor, compose } = mount('a b a');
		caretAt(container, 0, 0);
		await fireEvent.keyDown(editor, { code: 'KeyL', key: 'l', ctrlKey: true, shiftKey: true });
		await compose('ô');
		expect(component.syncBodyNow()).toBe('ô b ô');
	});
});

describe('BodyEditor Markdown table editing', () => {
	it('does not create a table when Enter ends a pipe row inside fenced code', async () => {
		const source = '```text\n| a | b |\n```';
		const { container } = render(BodyEditor, { props: { body: source } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 1, '| a | b |'.length);

		await fireEvent.keyDown(editor, { key: 'Enter' });

		expect(lineTexts(container)).toEqual(['```text', '| a | b |', '', '```']);
	});

	it('creates a one-column table when Enter ends a single-cell header', async () => {
		const { container } = render(BodyEditor, { props: { body: '| Name |' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 0, '| Name |'.length);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();

		expect(lineTexts(container)).toEqual(['| Name |', '| ---- |', '|      |']);
		expect(container.querySelector('[data-markdown-editor-table]')).not.toBeNull();
		expect(
			container.querySelectorAll('[data-markdown-editor-table] [data-markdown-table-cell]')
		).toHaveLength(2);
	});

	it('creates the delimiter and a first row when Enter ends a header row', async () => {
		const { container } = render(BodyEditor, { props: { body: '| Name | Status |' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 0, '| Name | Status |'.length);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();

		expect(lineTexts(container)).toEqual([
			'| Name | Status |',
			'| ---- | ------ |',
			'|      |        |'
		]);
		expect(container.querySelector('[data-markdown-editor-table]')).not.toBeNull();
	});

	it.each([
		['a | b', '---|---'],
		['| a | b |', '|---|---|']
	])(
		'adds the first row on Enter after a delimiter row typed by hand under %s',
		async (header, delimiter) => {
			const { container } = render(BodyEditor, { props: { body: `${header}\n` } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			editor.focus();
			caretAt(container, 1, 0);

			// The row is hidden as soon as it reads as a delimiter, and the rest is still typed into it.
			await typeText(editor, delimiter);
			expect(lineTexts(container)).toEqual([header, delimiter]);

			await fireEvent.keyDown(editor, { key: 'Enter' });
			await tick();

			expect(lineTexts(container)).toEqual(['| a | b |', '| - | - |', '|   |   |']);
			expect(caretPoint(container)).toBe('2:2');
		}
	);

	it('formats the table and moves between cells with Tab, adding a row at the end', async () => {
		const source = ['| a | b |', '|---|:-:|', '| long value | x |'].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 0, 3);

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();
		expect(lineTexts(container)).toEqual([
			'| a          |  b  |',
			'| ---------- | :-: |',
			'| long value |  x  |'
		]);
		expect(selectedEditorText()).toBe('b');

		await fireEvent.keyDown(editor, { key: 'Tab' });
		expect(selectedEditorText()).toBe('long value');
		await fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true });
		expect(selectedEditorText()).toBe('b');

		caretAt(container, 2, lineTexts(container)[2].length - 2);
		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();
		expect(lineTexts(container)).toHaveLength(4);
		expect(lineTexts(container)[3]).toBe('|            |     |');
	});

	it('adds a row with Enter and leaves the table from an empty last row', async () => {
		const source = ['| a | b |', '| - | - |', '| 1 | 2 |'].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 2, 3);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();
		expect(lineTexts(container)).toEqual(['| a | b |', '| - | - |', '| 1 | 2 |', '|   |   |']);

		caretAt(container, 3, 2);
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();
		expect(lineTexts(container)).toEqual(['| a | b |', '| - | - |', '| 1 | 2 |', '']);
		expect(
			container.querySelectorAll('[data-markdown-editor-table] [data-editor-line]')
		).toHaveLength(3);
	});

	it('formats an edited table once focus leaves the editor', async () => {
		const source = ['| a | b |', '|---|---|', '| long value | x |'].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 2, '| long value'.length);
		editor.dispatchEvent(
			new InputEvent('beforeinput', {
				bubbles: true,
				cancelable: true,
				inputType: 'insertText',
				data: '!'
			})
		);
		await tick();
		expect(lineTexts(container)[0]).toBe('| a | b |');

		await fireEvent.blur(editor);
		await tick();

		expect(lineTexts(container)).toEqual([
			'| a           | b |',
			'| ----------- | - |',
			'| long value! | x |'
		]);
	});

	it('leaves task rows that happen to contain pipes untouched', async () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] | a | b |' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 0, '| a | b |'.length);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();

		expect(container.querySelector('[data-markdown-editor-table]')).toBeNull();
	});
});

function input(editor: HTMLElement, inputType: string, data?: string): InputEvent {
	const event = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data });
	editor.dispatchEvent(event);
	return event;
}

async function typeText(editor: HTMLElement, text: string) {
	for (const character of text) input(editor, 'insertText', character);
	await tick();
}

/** Backspace as a browser sends it: the key, then the input the editor did not stop. */
async function pressBackspace(editor: HTMLElement) {
	if (await fireEvent.keyDown(editor, { key: 'Backspace' })) input(editor, 'deleteContentBackward');
	await tick();
}

describe('BodyEditor controlled input', () => {
	it('adopts a synced body only once typed input has settled, without reporting input', async () => {
		const oninput = vi.fn();
		const { container, component } = render(BodyEditor, { props: { body: 'Hello', oninput } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;

		expect(component.adoptBody('Synced\nbody')).toBe(true);
		await tick();
		expect(lineTexts(container)).toEqual(['Synced', 'body']);
		expect(oninput).not.toHaveBeenCalled();

		caretAt(container, 1, 4);
		await typeText(editor, '!');
		// The model has not serialized this keystroke yet; replacing it would lose it.
		expect(component.adoptBody('Other')).toBe(false);
		expect(lineTexts(container)).toEqual(['Synced', 'body!']);
	});

	it.each([
		[
			'a row added below',
			'[ ] milk\nend',
			'[ ] milk\nend\nremote',
			1,
			'[ ] milk\n[ ] eggs\nend\nremote'
		],
		['a row added above', '[ ] milk\nend', 'new\n[ ] milk\nend', 2, 'new\n[ ] milk\n[ ] eggs\nend'],
		['a changed row', '[ ] milk\nend', '[ ] milk 2l\nend', 1, '[ ] milk 2l\n[ ] eggs\nend'],
		['a row right below, at the end', '[ ] milk', '[ ] milk\nend', 1, '[ ] milk\n[ ] eggs\nend']
	])('keeps the empty new task under the caret through %s', async (_, body, synced, line, left) => {
		const oninput = vi.fn();
		const { container, component } = render(BodyEditor, { props: { body, oninput } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 0, 4);
		await fireEvent.keyDown(editor, { key: 'Enter' });
		component.syncBodyNow();
		await tick();
		oninput.mockClear();

		expect(component.adoptBody(synced)).toBe(true);
		await tick();
		expect(caretPoint(container)).toBe(`${line}:0`);
		// The task is still no part of the note, so nothing is saved or sent for it.
		expect(component.syncBodyNow()).toBe(synced);
		expect(oninput).not.toHaveBeenCalled();
		await typeText(editor, 'eggs');
		expect(component.syncBodyNow()).toBe(left);
	});

	it('reports input from syncBodyNow only when the body changed', async () => {
		// The note editor's save timer calls syncBodyNow; reporting input for an
		// unchanged body re-armed that timer and rewrote the note every 800ms.
		const oninput = vi.fn();
		const { container, component } = render(BodyEditor, { props: { body: 'Hello', oninput } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;

		component.syncBodyNow();
		expect(oninput).not.toHaveBeenCalled();

		caretAt(container, 0, 5);
		await typeText(editor, '!');
		oninput.mockClear();
		component.syncBodyNow();
		expect(oninput).toHaveBeenCalledTimes(1);
		component.syncBodyNow();
		expect(oninput).toHaveBeenCalledTimes(1);
	});

	it('reads a note it did not write without rewriting its Markdown or tables', async () => {
		// Opening and closing a note is no edit: saving the editor's own spelling of
		// its tasks, bullets and tables made every such close sync.
		const source = ['- [ ] one', '* bullet', '', '| a | b |', '|---|---|', '| long value | x |'];
		const oninput = vi.fn();
		const { container, component } = render(BodyEditor, {
			props: { body: source.join('\n'), oninput }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;

		editor.focus();
		caretAt(container, 5, 3);
		document.dispatchEvent(new Event('selectionchange'));
		caretAt(container, 1, 2);
		document.dispatchEvent(new Event('selectionchange'));
		await fireEvent.blur(editor);
		component.finishInput();
		await tick();

		expect(oninput).not.toHaveBeenCalled();
		expect(lineTexts(container).slice(3)).toEqual(source.slice(3));

		caretAt(container, 1, 'bullet'.length);
		await typeText(editor, '!');
		component.syncBodyNow();
		expect(oninput).toHaveBeenCalled();
	});

	it('leaves the Markdown of rows nobody touched as the note spells it', async () => {
		// Two devices that both rewrote `* bullet` on their first edit elsewhere merged into `-- bullet`.
		const { container, component } = render(BodyEditor, {
			props: { body: 'text\n- [ ] one\n* bullet\n\t- [x] two' }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;

		caretAt(container, 0, 4);
		await typeText(editor, '!');
		expect(component.syncBodyNow()).toBe('text!\n- [ ] one\n* bullet\n\t- [x] two');

		caretAt(container, 2, 'bullet'.length);
		await typeText(editor, 's');
		expect(component.syncBodyNow()).toBe('text!\n- [ ] one\n- bullets\n\t- [x] two');
	});

	it('shows a synced body as written until it is edited', async () => {
		const oninput = vi.fn();
		const { container, component } = render(BodyEditor, { props: { body: 'Hello', oninput } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const table = ['| a | b |', '|---|---|', '| long value | x |'];

		expect(component.adoptBody(['- [x] done', ...table].join('\n'))).toBe(true);
		await tick();
		editor.focus();
		caretAt(container, 3, 3);
		document.dispatchEvent(new Event('selectionchange'));
		await fireEvent.blur(editor);
		component.finishInput();
		await tick();

		expect(oninput).not.toHaveBeenCalled();
		expect(lineTexts(container).slice(1)).toEqual(table);
	});

	it('applies typed text to the model instead of letting the browser edit styled DOM', async () => {
		const oninput = vi.fn();
		const { container } = render(BodyEditor, { props: { body: 'Hello', oninput } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 5);

		const event = input(editor, 'insertText', ' ');
		await typeText(editor, '**bold** end');

		expect(event.defaultPrevented).toBe(true);
		expect(lineTexts(container)).toEqual(['Hello **bold** end']);
		expect(container.querySelector('.markdown-token-strong')?.textContent).toBe('bold');
		expect(rawCaretText(container.querySelector('[data-line-text]')!)).toBe('Hello **bold** end');
		expect(oninput).toHaveBeenCalled();
	});

	it('groups a burst of typing into one undo step', async () => {
		const { container } = render(BodyEditor, { props: { body: 'note' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 4);

		await typeText(editor, 'book');
		await fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
		await tick();

		expect(lineTexts(container)).toEqual(['note']);
	});

	it('turns a typed dash prefix into a bullet', async () => {
		const { container } = render(BodyEditor, { props: { body: '' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		select(container.querySelector('[data-line-text]') as HTMLElement, 0);

		await typeText(editor, '- Milk');

		expect(lineTexts(container)).toEqual(['Milk']);
		expect(container.querySelectorAll('[data-bullet-row]')).toHaveLength(1);
	});

	it('turns typed task syntax into a task without a leading space', async () => {
		const { container } = render(BodyEditor, { props: { body: '' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		select(container.querySelector('[data-line-text]') as HTMLElement, 0);

		await typeText(editor, '[ ] Milk');

		expect(lineTexts(container)).toEqual(['Milk']);
		expect(container.querySelectorAll('[data-task-row]')).toHaveLength(1);
	});

	it('keeps task syntax typed inside a code block as code', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\n\n```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		select(container.querySelector('[data-editor-line="1"] [data-line-text]') as HTMLElement, 0);

		await typeText(editor, '[ ] x');

		expect(lineTexts(container)[1]).toBe('[ ] x');
		expect(container.querySelector('[data-task-row]')).toBeNull();
	});

	it('saves text typed into a new sub-task draft', async () => {
		let body = '[ ] Parent';
		const { container } = render(BodyEditor, {
			props: {
				get body() {
					return body;
				},
				set body(next: string) {
					body = next;
				}
			}
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		openSubtask(container);
		await typeText(editor, 'child');
		await vi.waitFor(() => {
			expect(body).toBe('[ ] Parent\n  [ ] child');
		});
	});

	it('deletes characters and words without removing the row', async () => {
		const { container } = render(BodyEditor, { props: { body: 'first\nhello world\nlast' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 1, 'hello world'.length);

		input(editor, 'deleteContentBackward');
		await tick();
		expect(lineTexts(container)).toEqual(['first', 'hello worl', 'last']);

		input(editor, 'deleteWordBackward');
		input(editor, 'deleteWordBackward');
		await tick();
		expect(lineTexts(container)).toEqual(['first', '', 'last']);

		await typeText(editor, 'x');
		expect(lineTexts(container)).toEqual(['first', 'x', 'last']);
	});

	it('removes a whole emoji with one Backspace', async () => {
		const { container } = render(BodyEditor, { props: { body: 'ok 👍🏽' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 'ok 👍🏽'.length);

		input(editor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(container)).toEqual(['ok ']);
	});

	it('joins the next row with forward delete at the end of a line', async () => {
		const { container } = render(BodyEditor, { props: { body: 'one\ntwo' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 3);

		input(editor, 'deleteContentForward');
		await tick();

		expect(lineTexts(container)).toEqual(['onetwo']);
	});

	it('splits a row for a paragraph input from a soft keyboard', async () => {
		const { container } = render(BodyEditor, { props: { body: 'onetwo' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 3);

		input(editor, 'insertParagraph');
		await tick();

		expect(lineTexts(container)).toEqual(['one', 'two']);
	});

	it('adopts text written natively when an IME composition ends', async () => {
		const { container } = render(BodyEditor, { props: { body: 'ab' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		caretAt(container, 0, 1);
		await fireEvent.compositionStart(editor);

		const native = input(editor, 'insertCompositionText', 'に');
		line.firstChild!.textContent = 'aにb';
		await fireEvent.input(editor, { inputType: 'insertCompositionText', isComposing: true });
		await fireEvent.compositionEnd(editor);
		await tick();

		expect(native.defaultPrevented).toBe(false);
		expect(lineTexts(container)).toEqual(['aにb']);
		expect(rawCaretText(container.querySelector('[data-line-text]')!)).toBe('aに');
	});

	it('inserts an emoji typed through beforeinput', async () => {
		const { container } = render(BodyEditor, { props: { body: 'ok ' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 3);

		await typeText(editor, '😊');

		expect(lineTexts(container)).toEqual(['ok 😊']);
		expect(rawCaretText(container.querySelector('[data-line-text]')!)).toBe('ok 😊');
	});

	it('does not cancel a beforeinput insert that carries no payload', () => {
		const { container } = render(BodyEditor, { props: { body: 'ok' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 2);

		// iOS emoji-picker inserts can arrive with data: null; canceling them
		// would drop the emoji, so the browser must be allowed to write it.
		const event = input(editor, 'insertText');

		expect(event.defaultPrevented).toBe(false);
	});

	it('keeps the caret after the browser writes an emoji natively', async () => {
		const { container } = render(BodyEditor, { props: { body: 'ab' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		line.firstChild!.textContent = 'a😊b';
		select(line.firstChild!, 3);

		await fireEvent.input(editor, { inputType: 'insertText' });
		await tick();

		expect(lineTexts(container)).toEqual(['a😊b']);
		expect(rawCaretText(container.querySelector('[data-line-text]')!)).toBe('a😊');
	});

	it('adopts native text when a composition never receives compositionend', async () => {
		const { container } = render(BodyEditor, { props: { body: 'ab' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const line = container.querySelector('[data-line-text]') as HTMLElement;
		caretAt(container, 0, 1);
		await fireEvent.compositionStart(editor);

		line.firstChild!.textContent = 'aにb';
		await fireEvent.input(editor, { inputType: 'insertCompositionText', isComposing: true });
		await fireEvent.input(editor, { inputType: 'insertText', isComposing: false });
		await tick();

		expect(lineTexts(container)).toEqual(['aにb']);
	});

	it('replaces a trailing emoticon with an emoji when space is typed', async () => {
		const { container } = render(BodyEditor, { props: { body: '' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		select(container.querySelector('[data-line-text]') as HTMLElement, 0);

		await typeText(editor, ':)');
		await typeText(editor, ' ');

		expect(lineTexts(container)).toEqual(['🙂 ']);
		expect(rawCaretText(container.querySelector('[data-line-text]')!)).toBe('🙂 ');
	});

	it('leaves an emoticon glued to a word alone when space is typed', async () => {
		const { container } = render(BodyEditor, { props: { body: 'a:)' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 3);

		await typeText(editor, ' ');

		expect(lineTexts(container)).toEqual(['a:) ']);
	});

	it('keeps emoticons literal inside a code block', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\n\n```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		select(container.querySelector('[data-editor-line="1"] [data-line-text]') as HTMLElement, 0);

		await typeText(editor, ':)');
		await typeText(editor, ' ');

		expect(lineTexts(container)[1]).toBe(':) ');
	});
});

describe('BodyEditor rendered table writing', () => {
	const table = ['| Name | Qty |', '| ---- | --- |', '| tea  | 2   |'];

	it('adds a column when a pipe ends the last cell and removes that empty column', async () => {
		const { container } = render(BodyEditor, { props: { body: table.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 2, '| tea  | 2'.length);

		await typeText(editor, '|more');

		const cells = container.querySelectorAll('[data-editor-line="2"] [data-markdown-table-cell]');
		expect(cells).toHaveLength(3);
		expect(cells[2]?.textContent).toBe('more');
		expect(lineTexts(container)[2]).not.toContain('\\|');

		for (let press = 0; press < 'more'.length; press++) input(editor, 'deleteContentBackward');
		await tick();
		input(editor, 'deleteContentBackward');
		await tick();

		expect(
			container.querySelectorAll('[data-editor-line="0"] [data-markdown-table-cell]')
		).toHaveLength(2);
		expect(lineTexts(container)[2]).not.toContain('more');
	});

	it('keeps a pipe typed before the end of the last cell inside that cell', async () => {
		const { container } = render(BodyEditor, { props: { body: table.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 2, '| tea  | '.length);

		await typeText(editor, '|x');

		expect(lineTexts(container)[2]).toContain('\\|x');
		expect(
			container.querySelectorAll('[data-editor-line="2"] [data-markdown-table-cell]')
		).toHaveLength(2);
	});

	it('removes an empty body row without removing its neighbors', async () => {
		const body = ['| a | b |', '| - | - |', '| 1 | 2 |', '|   |   |', '| 3 | 4 |'].join('\n');
		const { container } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 3, 2);

		input(editor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(container)).toEqual(['| a | b |', '| - | - |', '| 1 | 2 |', '| 3 | 4 |']);
		expect(container.querySelector('[data-markdown-editor-table]')).not.toBeNull();
	});

	it('inserts a column when a pipe ends an earlier cell', async () => {
		const { container } = render(BodyEditor, { props: { body: table.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 2, '| tea'.length);

		await typeText(editor, '|x');

		const cells = container.querySelectorAll('[data-editor-line="2"] [data-markdown-table-cell]');
		expect(cells).toHaveLength(3);
		expect(cells[0]?.textContent).toBe('tea');
		expect(cells[1]?.textContent).toBe('x');
		expect(cells[2]?.textContent).toBe('2');
	});

	it('keeps a typed pipe inside the cell', async () => {
		const { container } = render(BodyEditor, { props: { body: table.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 2, '| te'.length);

		await typeText(editor, '|x');

		expect(lineTexts(container)[2]).toBe('| te\\|xa  | 2   |');
		const cell = container.querySelector('[data-editor-line="2"] [data-markdown-table-cell]');
		expect(cell?.querySelector('.markdown-token-marker-hidden')?.textContent).toBe('\\');
		expect(
			container.querySelectorAll('[data-editor-line="2"] [data-markdown-table-cell]')
		).toHaveLength(2);
	});

	it('does not merge columns when Backspace reaches the start of a cell', async () => {
		const { container } = render(BodyEditor, { props: { body: table.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 2, '| tea  | 2'.length);

		for (let press = 0; press < 3; press++) input(editor, 'deleteContentBackward');
		await tick();

		expect(
			container.querySelectorAll('[data-editor-line="2"] [data-markdown-table-cell]')
		).toHaveLength(2);
		expect(
			container
				.querySelectorAll('[data-editor-line="2"] [data-markdown-table-cell]')[1]
				?.textContent?.replaceAll('\u200b', '')
		).toBe('');
	});

	it('deletes the table when Backspace hits the start of the header', async () => {
		const { container } = render(BodyEditor, { props: { body: table.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 2);

		input(editor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(container)).toEqual(['']);
		expect(container.querySelector('[data-markdown-editor-table]')).toBeNull();
	});

	it('deletes the table when the last empty body row is removed', async () => {
		const body = ['| Name | Qty |', '| ---- | --- |', '|      |     |'].join('\n');
		const { container } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 2, 2);

		input(editor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(container)).toEqual(['']);
		expect(container.querySelector('[data-markdown-editor-table]')).toBeNull();
	});

	it('deletes the table when the selection covers it', async () => {
		const { container } = render(BodyEditor, { props: { body: table.join('\n') + '\nafter' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		selectBetween(container, [0, 2], [2, '| tea  | 2'.length]);

		input(editor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(container)).toEqual(['after']);
		expect(container.querySelector('[data-markdown-editor-table]')).toBeNull();
	});

	it('removes an empty body row with Backspace', async () => {
		const body = [...table, '|      |     |'].join('\n');
		const { container } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 3, 2);

		input(editor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(container)).toEqual(table);
		expect(rawCaretText(container.querySelector('[data-editor-line="2"] [data-line-text]')!)).toBe(
			'| tea  | 2'
		);
	});

	it('moves to the row above in the same cell and column', async () => {
		const { container } = render(BodyEditor, { props: { body: table.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 2, 3);

		await fireEvent.keyDown(editor, { key: 'ArrowUp' });
		expect(selectionLine()).toBe(0);
		await typeText(editor, '!');
		expect(lineTexts(container)[0]).toBe('| N!ame | Qty |');
	});

	it('opens a paragraph below a table that ends the note', async () => {
		const { container } = render(BodyEditor, { props: { body: table.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 2, 3);

		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		await typeText(editor, 'after');

		expect(lineTexts(container)).toEqual([...table, 'after']);
		expect(
			container.querySelectorAll('[data-markdown-editor-table] [data-editor-line]')
		).toHaveLength(3);
	});

	it('opens a paragraph below a raw table that ends the note', async () => {
		uiStore.rawMarkdown = true;
		const { container } = render(BodyEditor, { props: { body: table.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 2, 3);

		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		await typeText(editor, 'after');

		expect(lineTexts(container)).toEqual([...table, 'after']);
	});

	it('leaves the table with Mod+Enter from any row', async () => {
		const body = [...table, 'tail'].join('\n');
		const { container } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 3);

		await fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });
		await typeText(editor, 'note');

		expect(lineTexts(container)).toEqual([...table, 'note', 'tail']);
	});

	it('types into an empty cell after Enter adds a row', async () => {
		const { container } = render(BodyEditor, { props: { body: table.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 2, 3);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, 'milk');

		expect(lineTexts(container)[3]).toMatch(/^\| milk +\| +\|$/);
	});

	const between = ['above', '| a | b |', '| - | - |', '| c | d |', 'below'];

	async function deleteBetween(from: RowOffset, to: RowOffset) {
		const { container } = render(BodyEditor, { props: { body: between.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		selectBetween(container, from, to);
		input(editor, 'deleteContentBackward');
		await tick();
		return container;
	}

	it('clears the text of the selected cells and keeps their pipes', async () => {
		const container = await deleteBetween([1, 2], [1, 7]);

		expect(lineTexts(container)[1]).toBe('|  |  |');
		expect(container.querySelector('[data-markdown-editor-table]')).not.toBeNull();
	});

	it('does not join a paragraph into the header row', async () => {
		const container = await deleteBetween([0, 2], [1, 3]);

		expect(lineTexts(container).slice(0, 2)).toEqual(['ab', '|  | b |']);
		expect(container.querySelector('[data-markdown-editor-table]')).not.toBeNull();
	});

	it('does not join the last row into the paragraph below', async () => {
		const container = await deleteBetween([3, 2], [4, 2]);

		expect(lineTexts(container).slice(3)).toEqual(['|  |  |', 'low']);
		expect(
			container.querySelectorAll('[data-markdown-editor-table] [data-editor-line]')
		).toHaveLength(3);
	});

	it('types into the first cell over a selection that runs from the row above into it', async () => {
		const { container } = render(BodyEditor, { props: { body: between.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		selectBetween(container, [0, 5], [1, 3]);

		await typeText(editor, 'X');

		expect(lineTexts(container).slice(0, 2)).toEqual(['above', '| X | b |']);
		expect(container.querySelector('[data-markdown-editor-table]')).not.toBeNull();
	});

	it('leaves the caret in a cell, not on the pipes, after such a selection is deleted', async () => {
		const container = await deleteBetween([0, 5], [1, 3]);
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		expect(lineTexts(container)[1]).toBe('|  | b |');
		expect(caretPoint(container)).toBe('1:2');

		await typeText(editor, 'X');

		expect(lineTexts(container)[1]).toBe('| X | b |');
	});

	function cellTexts(container: HTMLElement, line: number): string[] {
		return [
			...container.querySelectorAll(`[data-editor-line="${line}"] [data-markdown-table-cell]`)
		].map((cell) => (cell.textContent ?? '').replaceAll('​', ''));
	}

	function renderBetween(body = between.join('\n')) {
		const view = render(BodyEditor, { props: { body } });
		const editor = view.container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		return { ...view, editor };
	}

	it('keeps the words apart when a space is typed at the end of a cell', async () => {
		const { container, editor } = renderBetween();
		caretAt(container, 3, '| c'.length);

		await typeText(editor, ' x');

		expect(cellTexts(container, 3)).toEqual(['c x', 'd']);
	});

	it('types words into an empty cell', async () => {
		const { container, editor } = renderBetween('| a | b |\n| - | - |\n|   |   |');
		caretAt(container, 2, 2);

		await typeText(editor, 'hello world');

		expect(cellTexts(container, 2)).toEqual(['hello world', '']);
	});

	it('keeps a space typed over the selected end of a cell', async () => {
		const { container, editor } = renderBetween('| a | b |\n| - | - |\n| cd | e |');
		selectBetween(container, [2, '| c'.length], [2, '| cd'.length]);

		await typeText(editor, ' x');

		expect(cellTexts(container, 2)).toEqual(['c x', 'e']);
	});

	it('keeps typing after text the browser wrote at the end of a cell', async () => {
		const { container, editor } = renderBetween('| a | b |\n| - | - |\n| cant | d |');
		caretAt(container, 2, '| cant'.length);
		const cell = container.querySelector('[data-editor-line="2"] [data-markdown-table-cell]')!;
		const word = [...cell.childNodes].find((node) => node.textContent === 'cant')!;

		// Autocorrect on iOS rewrites the word itself and reports it afterwards. The caret
		// it leaves is past the padding and the pipe of the row as it was before.
		expect(input(editor, 'insertReplacementText').defaultPrevented).toBe(false);
		word.textContent = 'cannot';
		select(word, 'cannot'.length);
		await fireEvent.input(editor, { inputType: 'insertReplacementText' });
		await tick();
		await typeText(editor, '!');

		expect(lineTexts(container)[2]).toBe('| cannot! | d |');
	});

	it('does not join the row above into the header with Delete', async () => {
		const { container, editor } = renderBetween();
		caretAt(container, 0, 'above'.length);

		input(editor, 'deleteContentForward');
		await tick();

		expect(lineTexts(container)).toEqual(between);
		expect(container.querySelector('[data-markdown-editor-table]')).not.toBeNull();
	});

	it('removes an empty row above a table with Delete and puts the caret in the first cell', async () => {
		const { container, editor } = renderBetween(['', ...between.slice(1)].join('\n'));
		caretAt(container, 0, 0);

		input(editor, 'deleteContentForward');
		await tick();
		expect(lineTexts(container)).toEqual(between.slice(1));

		await typeText(editor, 'X');
		expect(lineTexts(container)[0]).toBe('| Xa | b |');
	});

	it('moves into the last cell on Backspace instead of joining the row below onto it', async () => {
		const { container, editor } = renderBetween();
		caretAt(container, 4, 0);

		await pressBackspace(editor);
		expect(lineTexts(container)).toEqual(between);
		expect(caretPoint(container)).toBe('3:7');

		await typeText(editor, 'Y');
		expect(lineTexts(container)[3]).toBe('| c | dY |');
	});

	it.each([
		['row', ''],
		['task', '[ ] ']
	])(
		'removes an empty %s below a table with Backspace and puts the caret in the last cell',
		async (_kind, row) => {
			const { container, editor } = renderBetween([...between.slice(0, 4), row].join('\n'));
			caretAt(container, 4, 0);

			await pressBackspace(editor);
			expect(lineTexts(container)).toEqual(between.slice(0, 4));
			expect(caretPoint(container)).toBe('3:7');

			await typeText(editor, 'Y');
			expect(lineTexts(container)[3]).toBe('| c | dY |');
		}
	);

	it('puts the caret on the opening fence below when the table above it is removed', async () => {
		const { container, editor } = renderBetween('| a | b |\n| - | - |\n```\ncode\n```');
		caretAt(container, 0, 2);

		await pressBackspace(editor);
		expect(lineTexts(container)).toEqual(['```', 'code', '```']);
		expect(caretPoint(container)).toBe('0:0');
	});

	const wide = ['above', '| one | two |', '| --- | --- |', '| three | four |', 'below'];

	it('clears only the selected cell text from the middle of the header to the middle of the last row', async () => {
		const { container, editor } = renderBetween(wide.join('\n'));
		selectBetween(container, [1, '| o'.length], [3, '| thr'.length]);

		input(editor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(container)).toEqual([
			'above',
			'| o |  |',
			'| --- | --- |',
			'| ee | four |',
			'below'
		]);
		expect(container.querySelector('[data-markdown-editor-table]')).not.toBeNull();
	});

	it('cuts only the selected cell text from the middle of the header to the middle of the last row', async () => {
		const { container, editor } = renderBetween(wide.join('\n'));
		selectBetween(container, [1, '| o'.length], [3, '| thr'.length]);
		const setData = vi.fn();
		const cut = new Event('cut', { bubbles: true, cancelable: true });
		Object.defineProperty(cut, 'clipboardData', { value: { setData } });

		editor.dispatchEvent(cut);
		await tick();

		expect(setData).toHaveBeenCalledWith('text/plain', 'ne\ttwo\nthr');
		expect(lineTexts(container)).toEqual([
			'above',
			'| o |  |',
			'| --- | --- |',
			'| ee | four |',
			'below'
		]);
	});

	it('removes the table selected from the start of its first cell to the end of its last', async () => {
		const { container, editor } = renderBetween(wide.join('\n'));
		selectBetween(container, [1, 2], [3, '| three | four'.length]);

		input(editor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(container)).toEqual(['above', 'below']);
	});

	it.each([
		['the key', (editor: HTMLElement) => fireEvent.keyDown(editor, { key: 'Enter' })],
		['a soft keyboard', (editor: HTMLElement) => input(editor, 'insertParagraph')]
	])(
		'adds a row, never splitting one, on Enter from %s over part of a cell',
		async (_path, enter) => {
			const { container, editor } = renderBetween(wide.join('\n'));
			selectBetween(container, [3, '| t'.length], [3, '| thr'.length]);

			await enter(editor);
			await tick();

			expect(lineTexts(container)).toEqual([
				'above',
				'| one | two  |',
				'| --- | ---- |',
				'| tee | four |',
				'|     |      |',
				'below'
			]);
			expect(
				container.querySelectorAll('[data-markdown-editor-table] [data-editor-line]')
			).toHaveLength(4);
			expect(caretPoint(container)).toBe('4:2');
		}
	);

	it('removes the table when a selection from outside covers every row', async () => {
		const container = await deleteBetween([0, 2], [4, 2]);

		expect(lineTexts(container)).toEqual(['ablow']);
	});

	it('puts text typed over a selected table in the table’s place', async () => {
		const { container } = render(BodyEditor, { props: { body: between.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		selectBetween(container, [1, 2], [3, 7]);

		await typeText(editor, 'X');

		expect(lineTexts(container)).toEqual(['above', 'X', 'below']);
	});

	it('puts text typed over a selected table that ends the note in the table’s place', async () => {
		const { container } = render(BodyEditor, { props: { body: between.slice(0, 4).join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		selectBetween(container, [1, 2], [3, 7]);

		await typeText(editor, 'X');

		expect(lineTexts(container)).toEqual(['above', 'X']);
	});

	it('copies the cells of a partial selection with tabs between them', async () => {
		const { container } = render(BodyEditor, { props: { body: between.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		selectBetween(container, [1, 2], [1, 7]);
		const setData = vi.fn();
		const copy = new Event('copy', { bubbles: true, cancelable: true });
		Object.defineProperty(copy, 'clipboardData', { value: { setData } });

		editor.dispatchEvent(copy);

		expect(setData).toHaveBeenCalledWith('text/plain', 'a\tb');
	});

	it('does not indent table rows a selection reaches into', async () => {
		const { container } = render(BodyEditor, { props: { body: between.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		selectBetween(container, [0, 2], [3, 3]);

		await fireEvent.keyDown(editor, { key: 'Tab' });
		await tick();

		expect(lineTexts(container)).toEqual(['  above', ...between.slice(1)]);
	});

	describe('a table whose last row is a lone pipe', () => {
		const lonePipe = ['| a | b |', '| - | - |', '| c | d |', '|'];

		it('clears a selected cell', async () => {
			const { container, editor } = renderBetween(lonePipe.join('\n'));
			selectBetween(container, [0, 2], [0, 3]);

			input(editor, 'deleteContentBackward');
			await tick();

			expect(lineTexts(container)).toEqual(['|  | b |', ...lonePipe.slice(1)]);
			expect(caretPoint(container)).toBe('0:2');
		});

		it('types over a selected cell', async () => {
			const { container, editor } = renderBetween(lonePipe.join('\n'));
			selectBetween(container, [0, 2], [0, 3]);

			await typeText(editor, 'Z');

			expect(lineTexts(container)).toEqual(['| Z | b |', ...lonePipe.slice(1)]);
			expect(caretPoint(container)).toBe('0:3');
		});

		it.each(['copy', 'cut'] as const)('takes a selected cell on %s', async (type) => {
			const { container, editor } = renderBetween(lonePipe.join('\n'));
			selectBetween(container, [0, 2], [0, 3]);
			const setData = vi.fn();
			const event = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperty(event, 'clipboardData', { value: { setData } });

			editor.dispatchEvent(event);
			await tick();

			expect(setData).toHaveBeenCalledWith('text/plain', 'a');
			expect(event.defaultPrevented).toBe(true);
			expect(lineTexts(container)[0]).toBe(type === 'cut' ? '|  | b |' : '| a | b |');
		});

		it('goes whole with a selection that reaches the end of that row', async () => {
			const { container, editor } = renderBetween(['x', ...lonePipe].join('\n'));
			selectBetween(container, [0, 0], [4, 1]);

			input(editor, 'deleteContentBackward');
			await tick();

			expect(lineTexts(container)).toEqual(['']);
		});
	});

	describe('a table of one cell', () => {
		const single = ['x', '| Name |', '| ---- |', ''];

		it('keeps the table when the text of the cell is typed over', async () => {
			const { container, editor } = renderBetween(single.join('\n'));
			selectBetween(container, [1, 2], [1, 6]);

			await typeText(editor, 'Z');

			expect(lineTexts(container)).toEqual(['x', '| Z |', '| ---- |', '']);
			expect(caretPoint(container)).toBe('1:3');
			expect(container.querySelector('[data-markdown-editor-table]')).not.toBeNull();
		});

		it('keeps the table when the text of the cell is deleted', async () => {
			const { container, editor } = renderBetween(single.join('\n'));
			selectBetween(container, [1, 2], [1, 6]);

			input(editor, 'deleteContentBackward');
			await tick();

			expect(lineTexts(container)).toEqual(['x', '|  |', '| ---- |', '']);
			expect(caretPoint(container)).toBe('1:2');
		});

		it('types over the cell that Shift+Tab selects', async () => {
			const { container, editor } = renderBetween(single.join('\n'));
			caretAt(container, 1, 4);

			await fireEvent.keyDown(editor, { key: 'Tab', shiftKey: true });
			await typeText(editor, 'Z');

			expect(lineTexts(container)).toEqual(['x', '| Z |', '| ---- |', '']);
		});

		it('goes whole with a selection that starts on the row above', async () => {
			const { container, editor } = renderBetween(single.join('\n'));
			selectBetween(container, [0, 0], [1, 6]);

			await typeText(editor, 'Z');

			expect(lineTexts(container)).toEqual(['Z', '']);
		});
	});

	describe('Enter over the whole row above a block', () => {
		const enters = [
			['the key', (editor: HTMLElement) => fireEvent.keyDown(editor, { key: 'Enter' })],
			['a soft keyboard', (editor: HTMLElement) => input(editor, 'insertParagraph')]
		] as const;

		it.each(enters)('leaves an empty row above a table, from %s', async (_path, enter) => {
			const { container, editor } = renderBetween(wide.join('\n'));
			selectBetween(container, [0, 0], [0, 5]);

			await enter(editor);
			await tick();

			expect(lineTexts(container)).toEqual(['', ...wide.slice(1)]);
			expect(caretPoint(container)).toBe('1:2');
		});

		it.each(enters)('leaves an empty row above a code block, from %s', async (_path, enter) => {
			const code = ['above', '```js', 'const a = 1;', '```', 'below'];
			const { container, editor } = renderBetween(code.join('\n'));
			selectBetween(container, [0, 0], [0, 5]);

			await enter(editor);
			await tick();

			expect(lineTexts(container)).toEqual(['', ...code.slice(1)]);
			expect(caretPoint(container)).toBe('1:0');
		});

		it('leaves one plain row for several rows, a task among them', async () => {
			const { container, editor } = renderBetween(['top', '[ ] task', ...wide.slice(1)].join('\n'));
			selectBetween(container, [0, 0], [1, 4]);

			await fireEvent.keyDown(editor, { key: 'Enter' });
			await tick();

			expect(lineTexts(container)).toEqual(['', ...wide.slice(1)]);
			expect(container.querySelector('[data-task-row]')).toBeNull();
			expect(caretPoint(container)).toBe('1:2');
		});

		it('leaves one empty row for a table taken whole from its first cell to its last', async () => {
			const code = ['```js', 'const a = 1;', '```', 'below'];
			const { container, editor } = renderBetween([...wide.slice(1, 4), ...code].join('\n'));
			selectBetween(container, [0, '| '.length], [2, '| three | four'.length]);

			await fireEvent.keyDown(editor, { key: 'Enter' });
			await tick();

			expect(lineTexts(container)).toEqual(['', ...code]);
			expect(caretPoint(container)).toBe('1:0');
		});

		it('breaks a row that only looks like a table header, not into a table', async () => {
			const { container, editor } = renderBetween('| a | b |x\nbelow');
			selectBetween(container, [0, '| a | b |'.length], [0, '| a | b |x'.length]);

			await fireEvent.keyDown(editor, { key: 'Enter' });
			await tick();

			expect(lineTexts(container)).toEqual(['| a | b |', '', 'below']);
			expect(caretPoint(container)).toBe('1:0');
		});

		it('keeps the following paragraph separate when Enter replaces the first row', async () => {
			const { container, editor } = renderBetween('above\nnext\nbelow');
			selectBetween(container, [0, 0], [0, 5]);

			await fireEvent.keyDown(editor, { key: 'Enter' });
			await tick();

			expect(lineTexts(container)).toEqual(['', '', 'next', 'below']);
			expect(caretPoint(container)).toBe('1:0');
		});

		it.each(enters)(
			'keeps both sides of a selected middle row intact, from %s',
			async (_path, enter) => {
				const { container, editor } = renderBetween('A\nB\nC');
				selectBetween(container, [1, 0], [1, 1]);
				await enter(editor);
				await typeText(editor, 'Next');
				expect(lineTexts(container)).toEqual(['A', '', 'Next', 'C']);
			}
		);

		it('replaces the selected last row with a break and keeps the caret after it', async () => {
			const { container, editor } = renderBetween('A\nB');
			selectBetween(container, [1, 0], [1, 1]);
			await fireEvent.keyDown(editor, { key: 'Enter' });
			await typeText(editor, 'Next');
			expect(lineTexts(container)).toEqual(['A', '', 'Next']);
		});
	});

	const escaped = ['| a\\|b | c |', '| --- | --- |', '| d | e |'];

	it('deletes an escaped pipe with its hidden backslash, backward and forward', async () => {
		const backward = render(BodyEditor, { props: { body: escaped.join('\n') } });
		caretAt(backward.container, 0, '| a\\|'.length);
		input(
			backward.container.querySelector('[data-body-editor]') as HTMLElement,
			'deleteContentBackward'
		);
		await tick();
		expect(lineTexts(backward.container)[0]).toBe('| ab | c |');
		backward.unmount();

		const forward = render(BodyEditor, { props: { body: escaped.join('\n') } });
		caretAt(forward.container, 0, '| a'.length);
		input(
			forward.container.querySelector('[data-body-editor]') as HTMLElement,
			'deleteContentForward'
		);
		await tick();
		expect(lineTexts(forward.container)[0]).toBe('| ab | c |');
	});

	it('types before an escaped pipe, never between the pipe and its backslash', async () => {
		const { container } = render(BodyEditor, { props: { body: escaped.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		// After the hidden backslash: where a click just before the drawn pipe puts the caret.
		caretAt(container, 0, '| a\\'.length);

		await typeText(editor, 'X');

		expect(lineTexts(container)[0]).toBe('| aX\\|b | c |');
	});

	it('types after two backslashes that end a cell, which escape each other and not the pipe', async () => {
		const row = '| a\\\\| b |';
		const { container, editor } = renderBetween(['| h | i |', '| - | - |', row].join('\n'));
		expect(cellTexts(container, 2)).toEqual(['a\\\\', 'b']);
		caretAt(container, 2, '| a\\\\'.length);

		await typeText(editor, 'X');

		expect(lineTexts(container)[2]).toBe('| a\\\\X| b |');
		expect(cellTexts(container, 2)).toEqual(['a\\\\X', 'b']);
	});

	it('draws and deletes a pipe in code without the backslash pair before it', async () => {
		const row = '| `a\\\\|b` | c |';
		const backward = renderBetween(['| h | i |', '| - | - |', row].join('\n'));
		const hidden = backward.container.querySelectorAll(
			'[data-editor-line="2"] [data-markdown-table-cell] .markdown-token-marker-hidden'
		);
		expect([...hidden].map((part) => part.textContent)).not.toContain('\\');
		caretAt(backward.container, 2, '| `a\\\\|'.length);
		input(backward.editor, 'deleteContentBackward');
		await tick();
		expect(lineTexts(backward.container)[2]).toBe('| `a\\\\b` | c |');
		backward.unmount();

		const forward = renderBetween(['| h | i |', '| - | - |', row].join('\n'));
		caretAt(forward.container, 2, '| `a\\'.length);
		input(forward.editor, 'deleteContentForward');
		await tick();
		expect(lineTexts(forward.container)[2]).toBe('| `a\\|b` | c |');
	});
});

describe('BodyEditor code block writing', () => {
	function rowKinds(container: HTMLElement): ('fence' | 'code' | 'text')[] {
		return [...container.querySelectorAll('[data-editor-line]')].map((row) =>
			row.hasAttribute('data-markdown-code-fence')
				? 'fence'
				: row.hasAttribute('data-markdown-code-line')
					? 'code'
					: 'text'
		);
	}

	it('opens a writable code line from a fence and keeps the following paragraph', async () => {
		const { container } = render(BodyEditor, { props: { body: '\nhello' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		select(container.querySelector('[data-line-text]') as HTMLElement, 0);

		await typeText(editor, '```ts');

		expect(lineTexts(container)).toEqual(['```ts', '```', 'hello']);
		expect(container.querySelector('[data-markdown-editor-code-block]')).not.toBeNull();
		expect(rowKinds(container)).toEqual(['fence', 'fence', 'text']);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, 'print');

		expect(selectionLine()).toBe(1);
		expect(lineTexts(container)).toEqual(['```ts', 'print', '```', 'hello']);
		const code = container.querySelector('[data-markdown-editor-code-block]');
		expect(code?.querySelector('[data-markdown-code-line] [data-line-text]')?.textContent).toBe(
			'print'
		);
		expect(code?.contains(container.querySelector('[data-editor-line="3"]') ?? null)).toBe(false);
		expect(code?.querySelector('[data-placeholder]')).toBeNull();
	});

	it('removes the editor closing fence when a block is closed by hand', async () => {
		const { container } = render(BodyEditor, { props: { body: '' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 0, 0);

		await typeText(editor, '```');
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, 'jgh');
		await fireEvent.keyDown(editor, { key: 'Enter' });
		expect(lineTexts(container)).toEqual(['```', 'jgh', '', '```']);
		expect(rowKinds(container)).toEqual(['fence', 'code', 'code', 'fence']);

		await typeText(editor, '```');
		expect(lineTexts(container)).toEqual(['```', 'jgh', '```']);
		expect(rowKinds(container)).toEqual(['fence', 'code', 'fence']);
		expect(caretPoint(container)).toBe('2:3');

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, 'after');
		expect(lineTexts(container)).toEqual(['```', 'jgh', '```', 'after']);
		expect(rowKinds(container)).toEqual(['fence', 'code', 'fence', 'text']);
		expect(caretPoint(container)).toBe('3:5');
	});

	it('keeps both blocks intact when two blocks are each closed by hand', async () => {
		const { container } = render(BodyEditor, { props: { body: '' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 0, 0);

		await typeText(editor, '```');
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, 'jgh');
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, '```');
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, 'mid');
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, '```');
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, 'jlhk');
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, '```');
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, 'end');

		expect(lineTexts(container)).toEqual(['```', 'jgh', '```', 'mid', '```', 'jlhk', '```', 'end']);
		expect(rowKinds(container)).toEqual([
			'fence',
			'code',
			'fence',
			'text',
			'fence',
			'code',
			'fence',
			'text'
		]);
		expect(container.querySelectorAll('[data-markdown-editor-code-block]')).toHaveLength(2);
	});

	it('splits a closed code block without flipping later rows when a fence is typed inside it', async () => {
		const initial = ['  ```ts', 'aa', 'bb', '```', 'mid', '```', 'cc', '```', 'end'];
		const { container } = render(BodyEditor, { props: { body: initial.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 1, 2);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		expect(lineTexts(container)).toEqual([
			'  ```ts',
			'aa',
			'',
			'bb',
			'```',
			'mid',
			'```',
			'cc',
			'```',
			'end'
		]);
		expect(rowKinds(container)).toEqual([
			'fence',
			'code',
			'code',
			'code',
			'fence',
			'text',
			'fence',
			'code',
			'fence',
			'text'
		]);

		await typeText(editor, '```');
		expect(lineTexts(container)).toEqual([
			'  ```ts',
			'aa',
			'```',
			'  ```ts',
			'bb',
			'```',
			'mid',
			'```',
			'cc',
			'```',
			'end'
		]);
		expect(rowKinds(container)).toEqual([
			'fence',
			'code',
			'fence',
			'fence',
			'code',
			'fence',
			'text',
			'fence',
			'code',
			'fence',
			'text'
		]);
		expect(caretPoint(container)).toBe('2:3');
		expect(container.querySelectorAll('[data-markdown-editor-code-block]')).toHaveLength(3);
	});

	it('seals an opening fence typed above existing code blocks, directly or with paragraphs between', async () => {
		const adjacent = render(BodyEditor, {
			props: { body: ['first', '', '```', 'jgh', '```', '```', 'jlhk', '```'].join('\n') }
		});
		const adjacentEditor = adjacent.container.querySelector('[data-body-editor]') as HTMLElement;
		adjacentEditor.focus();
		caretAt(adjacent.container, 1, 0);

		await typeText(adjacentEditor, '```');
		expect(lineTexts(adjacent.container)).toEqual([
			'first',
			'```',
			'```',
			'```',
			'jgh',
			'```',
			'```',
			'jlhk',
			'```'
		]);
		expect(rowKinds(adjacent.container)).toEqual([
			'text',
			'fence',
			'fence',
			'fence',
			'code',
			'fence',
			'fence',
			'code',
			'fence'
		]);
		expect(caretPoint(adjacent.container)).toBe('1:3');
		adjacent.unmount();

		const spaced = render(BodyEditor, {
			props: { body: ['first', '', 'para', '```', 'jgh', '```'].join('\n') }
		});
		const spacedEditor = spaced.container.querySelector('[data-body-editor]') as HTMLElement;
		spacedEditor.focus();
		caretAt(spaced.container, 1, 0);

		await typeText(spacedEditor, '```');
		expect(lineTexts(spaced.container)).toEqual([
			'first',
			'```',
			'```',
			'para',
			'```',
			'jgh',
			'```'
		]);
		expect(rowKinds(spaced.container)).toEqual([
			'text',
			'fence',
			'fence',
			'text',
			'fence',
			'code',
			'fence'
		]);
		expect(caretPoint(spaced.container)).toBe('1:3');
	});

	it('seals an opening fence typed above tilde and four-backtick blocks', async () => {
		for (const [typed, below] of [
			['```', ['~~~py', 'code', '~~~']],
			['```', ['````md', 'code', '````']],
			['~~~', ['```js', 'code', '```']]
		] as const) {
			const view = render(BodyEditor, { props: { body: ['', ...below].join('\n') } });
			const editor = view.container.querySelector('[data-body-editor]') as HTMLElement;
			editor.focus();
			caretAt(view.container, 0, 0);

			await typeText(editor, typed);
			expect(lineTexts(view.container)).toEqual([typed, typed, ...below]);
			expect(rowKinds(view.container)).toEqual(['fence', 'fence', 'fence', 'code', 'fence']);
			expect(caretPoint(view.container)).toBe(`0:${typed.length}`);
			view.unmount();
		}
	});

	it('removes the paired closing fence when backspacing the opener of a bare pair', async () => {
		const { container } = render(BodyEditor, { props: { body: '\npara' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 0, 0);

		await typeText(editor, '```');
		expect(lineTexts(container)).toEqual(['```', '```', 'para']);
		expect(rowKinds(container)).toEqual(['fence', 'fence', 'text']);

		await pressBackspace(editor);
		expect(lineTexts(container)).toEqual(['``', 'para']);
		expect(rowKinds(container)).toEqual(['text', 'text']);
		expect(caretPoint(container)).toBe('0:2');
	});

	it('removes the paired opening fence when backspacing the closer of a bare pair', async () => {
		const { container } = render(BodyEditor, { props: { body: '\npara' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 0, 0);

		await typeText(editor, '```');
		expect(lineTexts(container)).toEqual(['```', '```', 'para']);
		expect(rowKinds(container)).toEqual(['fence', 'fence', 'text']);

		caretAt(container, 1, 3);
		await pressBackspace(editor);
		expect(lineTexts(container)).toEqual(['``', 'para']);
		expect(rowKinds(container)).toEqual(['text', 'text']);
		expect(caretPoint(container)).toBe('0:2');
	});

	it.each([
		[
			'flow A (closing a block by hand)',
			['```', 'jgh', '``', '```'],
			[2, 2] as const,
			['```', 'jgh', '```'],
			['fence', 'code', 'code', 'fence'] as const,
			['fence', 'code', 'fence'] as const
		],
		[
			'flow B (splitting a closed block)',
			['```js', 'aa', '``', 'bb', '```', 'mid', '```', 'cc', '```', 'end'],
			[2, 2] as const,
			['```js', 'aa', '```', '```js', 'bb', '```', 'mid', '```', 'cc', '```', 'end'],
			['fence', 'code', 'code', 'code', 'fence', 'text', 'fence', 'code', 'fence', 'text'] as const,
			[
				'fence',
				'code',
				'fence',
				'fence',
				'code',
				'fence',
				'text',
				'fence',
				'code',
				'fence',
				'text'
			] as const
		],
		[
			'flow C (opening above an existing block)',
			['first', '``', '```', 'jgh', '```'],
			[1, 2] as const,
			['first', '```', '```', '```', 'jgh', '```'],
			['text', 'text', 'fence', 'code', 'fence'] as const,
			['text', 'fence', 'fence', 'fence', 'code', 'fence'] as const
		]
	])(
		'undoes and redoes %s in one step',
		async (_label, before, [line, offset], after, kindsBefore, kindsAfter) => {
			const { container, component } = render(BodyEditor, { props: { body: before.join('\n') } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			editor.focus();
			caretAt(container, line, offset);

			await typeText(editor, '`');
			expect(lineTexts(container)).toEqual(after);
			expect(rowKinds(container)).toEqual([...kindsAfter]);

			expect(component.undo()).toBe(true);
			await vi.waitFor(() => expect(lineTexts(container)).toEqual(before));
			expect(rowKinds(container)).toEqual([...kindsBefore]);

			expect(component.redo()).toBe(true);
			await vi.waitFor(() => expect(lineTexts(container)).toEqual(after));
			expect(rowKinds(container)).toEqual([...kindsAfter]);
		}
	);

	it('closes an unclosed code block by hand without adding a fence', async () => {
		const atEnd = render(BodyEditor, {
			props: { body: ['```js', 'alpha', 'beta', ''].join('\n') }
		});
		const atEndEditor = atEnd.container.querySelector('[data-body-editor]') as HTMLElement;
		atEndEditor.focus();
		caretAt(atEnd.container, 3, 0);
		expect(rowKinds(atEnd.container)).toEqual(['fence', 'code', 'code', 'code']);

		await typeText(atEndEditor, '```');
		expect(lineTexts(atEnd.container)).toEqual(['```js', 'alpha', 'beta', '```']);
		expect(rowKinds(atEnd.container)).toEqual(['fence', 'code', 'code', 'fence']);
		expect(caretPoint(atEnd.container)).toBe('3:3');
		atEnd.unmount();

		const inMiddle = render(BodyEditor, {
			props: { body: ['```js', 'alpha', '', 'tail'].join('\n') }
		});
		const inMiddleEditor = inMiddle.container.querySelector('[data-body-editor]') as HTMLElement;
		inMiddleEditor.focus();
		caretAt(inMiddle.container, 2, 0);
		expect(rowKinds(inMiddle.container)).toEqual(['fence', 'code', 'code', 'code']);

		await typeText(inMiddleEditor, '```');
		expect(lineTexts(inMiddle.container)).toEqual(['```js', 'alpha', '```', 'tail']);
		expect(rowKinds(inMiddle.container)).toEqual(['fence', 'code', 'fence', 'text']);
		expect(caretPoint(inMiddle.container)).toBe('2:3');
	});

	async function composeIntoRow(
		container: HTMLElement,
		editor: HTMLElement,
		row: number,
		nextText: string,
		inserted: string
	) {
		await fireEvent.compositionStart(editor);
		const native = input(editor, 'insertCompositionText', inserted);
		expect(native.defaultPrevented).toBe(false);
		const line = container.querySelector(`[data-editor-line="${row}"] [data-line-text]`)!;
		line.textContent = nextText;
		await fireEvent.input(editor, { inputType: 'insertCompositionText', isComposing: true });
		await fireEvent.compositionEnd(editor);
		await tick();
	}

	it('repairs flow A via composition and undoes in one step', async () => {
		const before = ['first', '```', 'jgh', '``', '```'];
		const after = ['first', '```', 'jgh', '```'];
		const { container, component } = render(BodyEditor, { props: { body: before.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 3, 2);

		await composeIntoRow(container, editor, 3, '```', '`');
		expect(lineTexts(container)).toEqual(after);
		expect(rowKinds(container)).toEqual(['text', 'fence', 'code', 'fence']);
		expect(selectionLine()).toBe(3);
		expect(caretPoint(container)).toBe('3:3');

		expect(component.undo()).toBe(true);
		await vi.waitFor(() => expect(lineTexts(container)).toEqual(before));
		expect(rowKinds(container)).toEqual(['text', 'fence', 'code', 'code', 'fence']);

		expect(component.redo()).toBe(true);
		await vi.waitFor(() => expect(lineTexts(container)).toEqual(after));
		expect(rowKinds(container)).toEqual(['text', 'fence', 'code', 'fence']);
	});

	it('repairs flow C via composition and keeps the caret on the composed row', async () => {
		const before = ['first', '``', '```', 'jgh', '```', '```', 'jlhk', '```'];
		const { container } = render(BodyEditor, { props: { body: before.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 1, 2);

		await composeIntoRow(container, editor, 1, '```', '`');
		expect(lineTexts(container)).toEqual([
			'first',
			'```',
			'```',
			'```',
			'jgh',
			'```',
			'```',
			'jlhk',
			'```'
		]);
		expect(rowKinds(container)).toEqual([
			'text',
			'fence',
			'fence',
			'fence',
			'code',
			'fence',
			'fence',
			'code',
			'fence'
		]);
		expect(selectionLine()).toBe(1);
		expect(caretPoint(container)).toBe('1:3');
	});

	it('turns a bare closing fence into a code row when composition types onto it', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\n```\npara' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 1, 0);

		await composeIntoRow(container, editor, 1, 'x```', 'x');
		expect(lineTexts(container)).toEqual(['```', 'x```', '```', 'para']);
		expect(rowKinds(container)).toEqual(['fence', 'code', 'fence', 'text']);
		expect(selectionLine()).toBe(1);
		expect(caretPoint(container)).toBe('1:1');
	});

	it.each([
		['opener with Backspace', 1, 'deleteContentBackward'],
		['closer with Delete', 2, 'deleteContentForward']
	] as const)(
		'empties the fence row and removes its partner on whole-row delete of the %s and undoes in one step',
		async (_label, row, inputType) => {
			const before = ['above', '```', '```', 'below'];
			const { container, component } = render(BodyEditor, { props: { body: before.join('\n') } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			editor.focus();
			selectBetween(container, [row, 0], [row, 3]);

			input(editor, inputType);
			await tick();
			expect(lineTexts(container)).toEqual(['above', '', 'below']);
			expect(rowKinds(container)).toEqual(['text', 'text', 'text']);
			expect(caretPoint(container)).toBe('1:0');

			expect(component.undo()).toBe(true);
			await vi.waitFor(() => expect(lineTexts(container)).toEqual(before));
			expect(rowKinds(container)).toEqual(['text', 'fence', 'fence', 'text']);
		}
	);

	it.each([
		['opener', 1],
		['closer', 2]
	] as const)(
		'empties the fence row and removes its partner on whole-row cut of the %s and undoes in one step',
		async (_label, row) => {
			const before = ['above', '```', '```', '```', 'code', '```'];
			const { container, component } = render(BodyEditor, { props: { body: before.join('\n') } });
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			editor.focus();
			selectBetween(container, [row, 0], [row, 3]);

			const setData = vi.fn();
			const event = new Event('cut', { bubbles: true, cancelable: true });
			Object.defineProperty(event, 'clipboardData', { value: { setData } });
			editor.dispatchEvent(event);
			await tick();

			expect(setData).toHaveBeenCalledWith('text/plain', '```');
			expect(lineTexts(container)).toEqual(['above', '', '```', 'code', '```']);
			expect(rowKinds(container)).toEqual(['text', 'text', 'fence', 'code', 'fence']);
			expect(caretPoint(container)).toBe('1:0');

			expect(component.undo()).toBe(true);
			await vi.waitFor(() => expect(lineTexts(container)).toEqual(before));
			expect(rowKinds(container)).toEqual(['text', 'fence', 'fence', 'fence', 'code', 'fence']);
		}
	);

	it('closes an unclosed trailing block and adds a paragraph on ArrowDown at the last row', async () => {
		const { container } = render(BodyEditor, { props: { body: '```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 3);

		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		await typeText(editor, 'after');

		expect(lineTexts(container)).toEqual(['```', '```', 'after']);
		expect(selectionLine()).toBe(2);
		expect(container.querySelector('[data-markdown-editor-code-block]')?.textContent).not.toContain(
			'after'
		);
	});

	it('moves across fences and code rows with the arrow keys without inserting rows', async () => {
		const source = ['before', '```', 'alpha', 'beta', '```', 'after'].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 0);

		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		expect(selectionLine()).toBe(1);
		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		expect(selectionLine()).toBe(2);
		await typeText(editor, '!');
		expect(lineTexts(container)[2]).toBe('!alpha');

		caretAt(container, 3, 1);
		await fireEvent.keyDown(editor, { key: 'ArrowUp' });
		await typeText(editor, '?');
		expect(lineTexts(container)[2]).toBe('!?alpha');

		caretAt(container, 3, 4);
		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		expect(selectionLine()).toBe(4);
		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		expect(selectionLine()).toBe(5);
		await typeText(editor, '!');
		expect(lineTexts(container)[5]).toBe('afte!r');

		await fireEvent.keyDown(editor, { key: 'ArrowUp' });
		expect(selectionLine()).toBe(4);
		await fireEvent.keyDown(editor, { key: 'ArrowUp' });
		expect(selectionLine()).toBe(3);
		await typeText(editor, '!');
		expect(lineTexts(container)[3]).toBe('beta!');
	});

	it('moves the caret onto a blank note line instead of skipping it', async () => {
		const { container } = render(BodyEditor, { props: { body: 'alpha\n\nbeta' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 0);

		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		expect(selectionLine()).toBe(1);
		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		expect(selectionLine()).toBe(2);
		await fireEvent.keyDown(editor, { key: 'ArrowUp' });
		expect(selectionLine()).toBe(1);
		await typeText(editor, 'mid');
		expect(lineTexts(container)).toEqual(['alpha', 'mid', 'beta']);
	});

	it('steps through empty code lines instead of skipping them', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\nalpha\n\n\nbeta\n```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 1, 0);

		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		expect(selectionLine()).toBe(2);
		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		expect(selectionLine()).toBe(3);
		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		expect(selectionLine()).toBe(4);
		await fireEvent.keyDown(editor, { key: 'ArrowUp' });
		expect(selectionLine()).toBe(3);
	});

	it('edits the code language directly on the opening fence row without a separate field', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\necho hi # note\n```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		expect(container.querySelector('[data-code-language]')).toBeNull();
		expect(container.querySelector('.markdown-code-token-comment')).toBeNull();

		caretAt(container, 1, 0);
		await fireEvent.keyDown(editor, { key: 'ArrowUp' });
		expect(selectionLine()).toBe(0);
		caretAt(container, 0, 3);
		await typeText(editor, 'sh');

		expect(lineTexts(container)[0]).toBe('```sh');
		expect(lineTexts(container)[1]).toBe('echo hi # note');
		expect(container.querySelector('.markdown-code-fence-info')?.textContent).toBe('sh');
		expect(container.querySelector('.markdown-code-token-comment')?.textContent).toBe('# note');

		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		expect(selectionLine()).toBe(1);
	});

	it('lands on an empty table row that has not been typed in yet', async () => {
		const body = ['| a | b |', '| - | - |', '| 1 | 2 |', '|   |   |'].join('\n');
		const { container } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const emptyCell = container.querySelector('[data-editor-line="3"] [data-markdown-table-cell]');
		expect(emptyCell?.textContent).toBe('\u200b');
		caretAt(container, 2, 2);

		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		expect(selectionLine()).toBe(3);
		await typeText(editor, 'new');
		expect(lineTexts(container)[3]).toContain('new');
	});

	it('gives an empty code line a caret and accepts a click on the block', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\n\n```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const codeLine = container.querySelector('[data-markdown-code-line] [data-line-text]');

		expect(codeLine).not.toBeNull();
		expect(codeLine?.className).toContain('min-h_1lh');
		expect(codeLine?.getAttribute('data-placeholder')).toBeNull();
		expect(codeLine?.textContent?.replaceAll('\u200b', '')).toBe('');

		await fireEvent.click(container.querySelector('.markdown-editor-code-block') as HTMLElement);
		await typeText(editor, 'clicked');

		expect(lineTexts(container)).toEqual(['```', 'clicked', '```']);
		expect(selectionLine()).toBe(1);
	});

	it('moves to the closing fence on Backspace from the row below a code block', async () => {
		const nonEmpty = render(BodyEditor, { props: { body: '```\ncode\n```\nafter' } });
		const nonEmptyEditor = nonEmpty.container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(nonEmpty.container, 3, 0);

		input(nonEmptyEditor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(nonEmpty.container)).toEqual(['```', 'code', '```', 'after']);
		expect(caretPoint(nonEmpty.container)).toBe('2:3');
		nonEmpty.unmount();

		const emptyBelow = render(BodyEditor, { props: { body: '```\ncode\n```\n' } });
		const emptyEditor = emptyBelow.container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(emptyBelow.container, 3, 0);

		input(emptyEditor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(emptyBelow.container)).toEqual(['```', 'code', '```']);
		expect(caretPoint(emptyBelow.container)).toBe('2:3');
	});

	it('removes an empty first code row on Backspace and keeps the drawn fence pair', async () => {
		const empty = render(BodyEditor, { props: { body: '```\n\n```' } });
		const emptyEditor = empty.container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(empty.container, 1, 0);

		input(emptyEditor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(empty.container)).toEqual(['```', '```']);
		expect(caretPoint(empty.container)).toBe('0:3');
		expect(empty.container.querySelector('[data-markdown-editor-code-block]')).not.toBeNull();
		empty.unmount();

		const nonEmpty = render(BodyEditor, { props: { body: '```\ncode\n```' } });
		const nonEmptyEditor = nonEmpty.container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(nonEmpty.container, 1, 0);

		input(nonEmptyEditor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(nonEmpty.container)).toEqual(['```', 'code', '```']);
		expect(caretPoint(nonEmpty.container)).toBe('0:3');
	});

	it('keeps a blank line inside code and leaves the block with Mod+Enter', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\nalpha\n```\ntail' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 1, 5);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, 'beta');
		expect(lineTexts(container)).toEqual(['```', 'alpha', 'beta', '```', 'tail']);

		await fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });
		await typeText(editor, 'note');
		expect(lineTexts(container)).toEqual(['```', 'alpha', 'beta', '```', 'note', 'tail']);
	});

	it('does not join a paragraph into a code fence with Delete', async () => {
		const { container } = render(BodyEditor, { props: { body: 'before\n```\ncode\n```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 'before'.length);

		input(editor, 'deleteContentForward');
		await tick();

		expect(lineTexts(container)).toEqual(['before', '```', 'code', '```']);
	});

	const fenced = ['above', '```js', 'const a = 1;', 'const b = 2;', '```', 'below', 'last'];

	function renderFenced(body = fenced.join('\n')) {
		const view = render(BodyEditor, { props: { body } });
		const editor = view.container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		return { ...view, editor };
	}

	function codeTexts(container: HTMLElement): string[] {
		return [...container.querySelectorAll('[data-markdown-code-line] [data-line-text]')].map(
			(line) => (line.textContent ?? '').replaceAll('​', '')
		);
	}

	async function deleteSelection(editor: HTMLElement) {
		input(editor, 'deleteContentBackward');
		await tick();
	}

	function clipboardEvent(type: 'cut' | 'copy') {
		const setData = vi.fn();
		const event = new Event(type, { bubbles: true, cancelable: true });
		Object.defineProperty(event, 'clipboardData', { value: { setData } });
		return { event, setData };
	}

	function pasteEvent(text: string): Event {
		const paste = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', { value: { getData: () => text } });
		return paste;
	}

	it('deletes nothing when the selection holds only the line break before a fence', async () => {
		const { container, editor } = renderFenced();
		selectBetween(container, [0, 5], [1, 0]);

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(fenced);
		expect(codeTexts(container)).toEqual(['const a = 1;', 'const b = 2;']);
	});

	it('types at the start of the fence when the selection holds only the line break before it', async () => {
		const { container, editor } = renderFenced();
		selectBetween(container, [0, 5], [1, 0]);

		await typeText(editor, 'X');

		expect(lineTexts(container)).toEqual([
			'above',
			'X```js',
			'const a = 1;',
			'const b = 2;',
			'below',
			'last'
		]);
	});

	it('deletes only the drawn text from a paragraph into code', async () => {
		const { container, editor } = renderFenced();
		selectBetween(container, [0, 2], [2, 2]);

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(['ab', '```js', 'nst a = 1;', ...fenced.slice(3)]);
		expect(codeTexts(container)).toEqual(['nst a = 1;', 'const b = 2;']);
		expect(caretPoint(container)).toBe('0:2');
	});

	it('keeps one empty code row when all the code is deleted from inside', async () => {
		const { container, editor } = renderFenced();
		selectBetween(container, [2, 0], [3, 12]);

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(['above', '```js', '', '```', 'below', 'last']);
		expect(codeTexts(container)).toEqual(['']);
		expect(caretPoint(container)).toBe('2:0');

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(['above', '```js', '```', 'below', 'last']);
		expect(caretPoint(container)).toBe('1:5');
	});

	it('empties the only code row when a triple click selects it', async () => {
		const { container, editor } = renderFenced('above\n```js\nconst a = 1;\n```\nbelow');
		// Chromium ends a triple click at the start of the row after the one clicked.
		selectBetween(container, [2, 0], [3, 0]);

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(['above', '```js', '', '```', 'below']);
		expect(codeTexts(container)).toEqual(['']);
	});

	it('removes one of several code rows and leaves the caret in the block', async () => {
		const { container, editor } = renderFenced('above\n```js\na\nb\n```\nbelow');
		selectBetween(container, [3, 0], [3, 1]);

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(['above', '```js', 'a', '```', 'below']);
		expect(caretPoint(container)).toBe('3:0');
	});

	it('keeps the closing fence when a selection runs from code into the rows below', async () => {
		const into = renderFenced();
		selectBetween(into.container, [3, 6], [5, 2]);
		await deleteSelection(into.editor);
		expect(lineTexts(into.container)).toEqual([
			...fenced.slice(0, 3),
			'const ',
			'```',
			'low',
			'last'
		]);
		expect(codeTexts(into.container)).toEqual(['const a = 1;', 'const ']);
		into.unmount();

		const upTo = renderFenced();
		selectBetween(upTo.container, [3, 6], [5, 0]);
		await deleteSelection(upTo.editor);
		expect(lineTexts(upTo.container)).toEqual([
			...fenced.slice(0, 3),
			'const ',
			'```',
			'below',
			'last'
		]);
	});

	it('removes the block when the selection takes all its code from outside', async () => {
		const fromAbove = renderFenced();
		selectBetween(fromAbove.container, [0, 2], [3, 12]);
		await deleteSelection(fromAbove.editor);
		expect(lineTexts(fromAbove.container)).toEqual(['ab', 'below', 'last']);
		fromAbove.unmount();

		const intoBelow = renderFenced();
		selectBetween(intoBelow.container, [2, 0], [5, 2]);
		await deleteSelection(intoBelow.editor);
		expect(lineTexts(intoBelow.container)).toEqual(['above', 'low', 'last']);
		intoBelow.unmount();

		const across = renderFenced();
		selectBetween(across.container, [0, 2], [5, 2]);
		await deleteSelection(across.editor);
		expect(lineTexts(across.container)).toEqual(['ablow', 'last']);
	});

	it('removes the block when the selection runs from the line above it to the line below', async () => {
		const { container, editor } = renderFenced();
		selectBetween(container, [0, 5], [5, 0]);

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(['above', 'below', 'last']);
	});

	it.each([
		['ends the note', 'above\n```js\ncode\n```', [2, 4], ['above']],
		['is not closed', 'above\n```js\ncode\nmore', [3, 4], ['above']],
		[
			'is followed by another',
			'above\n```\naa\n```\n```\nbb\n```',
			[5, 0],
			['above', '```', 'bb', '```']
		]
	] as const)(
		'removes a block that %s when the selection runs from the line above it past its code',
		async (_case, body, to, rows) => {
			const { container, editor } = renderFenced(body);
			selectBetween(container, [0, 5], [...to]);

			await deleteSelection(editor);

			expect(lineTexts(container)).toEqual(rows);
		}
	);

	it('removes the block again when its removal is undone and Backspace is pressed again', async () => {
		const { container, editor, component } = renderFenced();
		selectBetween(container, [0, 5], [5, 0]);
		await deleteSelection(editor);
		expect(lineTexts(container)).toEqual(['above', 'below', 'last']);

		expect(component.undo()).toBe(true);
		await vi.waitFor(() => expect(window.getSelection()?.isCollapsed).toBe(false));
		expect(lineTexts(container)).toEqual(fenced);
		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(['above', 'below', 'last']);
	});

	it('copies a block selected from the line above it to the line below with its fences', () => {
		const { container, editor } = renderFenced();
		selectBetween(container, [0, 5], [5, 0]);
		const { event, setData } = clipboardEvent('copy');

		editor.dispatchEvent(event);

		expect(setData).toHaveBeenCalledWith('text/plain', fenced.slice(1, 5).join('\n'));
	});

	it('types over a selection that crosses a fence at its start', async () => {
		const { container, editor } = renderFenced();
		selectBetween(container, [0, 2], [2, 2]);

		await typeText(editor, 'X');

		expect(lineTexts(container).slice(0, 3)).toEqual(['abX', '```js', 'nst a = 1;']);
		expect(caretPoint(container)).toBe('0:3');
	});

	it('breaks the line at the start of a selection that crosses a fence', async () => {
		const { container, editor } = renderFenced();
		selectBetween(container, [0, 2], [2, 2]);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();

		expect(lineTexts(container).slice(0, 4)).toEqual(['ab', '', '```js', 'nst a = 1;']);
		expect(codeTexts(container)).toEqual(['nst a = 1;', 'const b = 2;']);
	});

	it('keeps the block when Enter replaces all its code', async () => {
		const { container, editor } = renderFenced('```\naa\nbb\n```');
		selectBetween(container, [1, 0], [2, 2]);

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();

		expect(lineTexts(container)).toEqual(['```', '', '', '```']);
		expect(codeTexts(container)).toEqual(['', '']);
	});

	it('pastes at the start of a selection that crosses a fence', async () => {
		const lines = renderFenced();
		selectBetween(lines.container, [0, 0], [2, 2]);
		lines.editor.dispatchEvent(pasteEvent('one\ntwo'));
		await tick();
		expect(lineTexts(lines.container).slice(0, 4)).toEqual(['one', 'two', '```js', 'nst a = 1;']);
		lines.unmount();

		const task = renderFenced('above\n```\ncode\n```');
		selectBetween(task.container, [0, 0], [2, 2]);
		task.editor.dispatchEvent(pasteEvent('- [ ] todo'));
		await tick();
		expect(lineTexts(task.container)).toEqual(['todo', '```', 'de', '```']);
		expect(task.container.querySelector('[data-task-row]')).not.toBeNull();
	});

	it('cuts only the text it removes, and copies a whole block with its fences', async () => {
		const { container, editor } = renderFenced();
		selectBetween(container, [0, 2], [5, 2]);
		const copy = clipboardEvent('copy');
		editor.dispatchEvent(copy.event);
		expect(copy.setData).toHaveBeenCalledWith(
			'text/plain',
			'ove\n```js\nconst a = 1;\nconst b = 2;\n```\nbe'
		);

		selectBetween(container, [0, 2], [2, 2]);
		const cut = clipboardEvent('cut');
		editor.dispatchEvent(cut.event);
		await tick();

		expect(cut.setData).toHaveBeenCalledWith('text/plain', 'ove\nco');
		expect(lineTexts(container).slice(0, 3)).toEqual(['ab', '```js', 'nst a = 1;']);
	});

	it('undoes and redoes a delete across a fence in one step', async () => {
		const { container, editor, component } = renderFenced();
		const deleted = ['ab', '```js', 'nst a = 1;', ...fenced.slice(3)];
		selectBetween(container, [0, 2], [2, 2]);
		await deleteSelection(editor);
		expect(lineTexts(container)).toEqual(deleted);

		expect(component.undo()).toBe(true);
		await vi.waitFor(() => expect(lineTexts(container)).toEqual(fenced));
		expect(component.redo()).toBe(true);
		await vi.waitFor(() => expect(lineTexts(container)).toEqual(deleted));
	});

	it('leaves an empty one-row block alone when only the line break before its fence is selected', async () => {
		const rows = ['above', '```', '', '```', 'below'];
		const { container, editor } = renderFenced(rows.join('\n'));
		selectBetween(container, [0, 5], [1, 0]);

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(rows);
		expect(container.querySelector('[data-markdown-editor-code-block]')).not.toBeNull();
	});

	it('keeps an empty first code row when only the line break before the fence above it is selected', async () => {
		const rows = ['above', '```', '', 'x', '```'];
		const { container, editor } = renderFenced(rows.join('\n'));
		selectBetween(container, [0, 5], [1, 0]);

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(rows);
	});

	it.each([
		['an empty one-row block', ['above', '```', '', '```', 'below']],
		['a block with code', fenced]
	])(
		'changes nothing in %s on a Backspace key over only the line break before its fence',
		async (_case, rows) => {
			const { container, editor } = renderFenced(rows.join('\n'));
			selectBetween(container, [0, 5], [1, 0]);

			await pressBackspace(editor);

			expect(lineTexts(container)).toEqual(rows);
			expect(caretPoint(container)).toBe('1:0');
		}
	);

	it('deletes nothing forward when the selection holds only the line break before a fence', async () => {
		const { container, editor } = renderFenced();
		selectBetween(container, [0, 5], [1, 0]);

		input(editor, 'deleteContentForward');
		await tick();

		expect(lineTexts(container)).toEqual(fenced);
	});

	it.each(['copy', 'cut'] as const)(
		'leaves the clipboard alone on %s when the selection holds only the line break before a fence',
		async (type) => {
			const { container, editor } = renderFenced();
			selectBetween(container, [0, 5], [1, 0]);
			const { event, setData } = clipboardEvent(type);

			editor.dispatchEvent(event);
			await tick();

			expect(setData).not.toHaveBeenCalled();
			// Left to itself the browser would copy the selection's line breaks.
			expect(event.defaultPrevented).toBe(true);
			expect(lineTexts(container)).toEqual(fenced);
		}
	);

	it('leaves the caret on the opening fence when the row above the block is deleted', async () => {
		const { container, editor } = renderFenced('above\n```js\nconst a = 1;\n```\nbelow');
		// Chromium ends a triple click on the row above a block at the start of the opening fence.
		selectBetween(container, [0, 0], [1, 0]);

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(['```js', 'const a = 1;', '```', 'below']);
		expect(caretPoint(container)).toBe('0:0');
	});

	it('edits an opening fence when a selection lies wholly inside it and removes its closer', async () => {
		const { container, editor } = renderFenced();

		selectBetween(container, [1, 0], [1, 5]);
		await typeText(editor, 'Q');

		expect(lineTexts(container)).toEqual([
			'above',
			'Q',
			'const a = 1;',
			'const b = 2;',
			'below',
			'last'
		]);
		expect(codeTexts(container)).toEqual([]);
	});

	it('leaves the block on Enter after a closing fence typed by hand', async () => {
		const { container, editor } = renderFenced('```js\ncode\n');
		caretAt(container, 2, 0);

		await typeText(editor, '```');
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, 'x');

		expect(lineTexts(container)).toEqual(['```js', 'code', '```', 'x']);
		expect(codeTexts(container)).toEqual(['code']);
	});

	it('leaves the caret at the end of the closing fence after a block is pasted', async () => {
		const { container, editor } = renderFenced('above\n');
		caretAt(container, 1, 0);

		editor.dispatchEvent(pasteEvent('```js\ncode\n```'));
		await tick();
		expect(caretPoint(container)).toBe('3:3');

		await typeText(editor, 'X');
		expect(lineTexts(container)).toEqual(['above', '```js', 'code', '```X', '```']);
	});

	it('keeps the caret on the opening fence when a synced body puts a fence under it', async () => {
		const { container, component } = renderFenced('one\ntwo\nthree');
		caretAt(container, 1, 1);

		expect(component.adoptBody('one\n```\ncode\n```')).toBe(true);
		await tick();
		expect(caretPoint(container)).toBe('1:0');
		expect(lineTexts(container)).toEqual(['one', '```', 'code', '```']);
	});

	it('does not indent a fence', async () => {
		const { container, editor } = renderFenced();

		for (let press = 0; press < 2; press++) {
			selectBetween(container, [0, 2], [2, 3]);
			await fireEvent.keyDown(editor, { key: 'Tab' });
		}
		await tick();

		expect(lineTexts(container)[0]).toBe('    above');
		expect(lineTexts(container)[1]).toBe('```js');
		expect(codeTexts(container)).toEqual(['    const a = 1;', 'const b = 2;']);
	});

	it('deletes from one code block into the next without joining them', async () => {
		const withRow = renderFenced('```\naa\nbb\n```\nmid\n```\ncc\ndd\n```');
		selectBetween(withRow.container, [2, 1], [6, 1]);
		await deleteSelection(withRow.editor);
		expect(lineTexts(withRow.container)).toEqual([
			'```',
			'aa',
			'b',
			'```',
			'```',
			'c',
			'dd',
			'```'
		]);
		expect(withRow.container.querySelectorAll('[data-markdown-editor-code-block]')).toHaveLength(2);
		withRow.unmount();

		const emptyRow = renderFenced('```\naa\n```\n\n```\ncc\n```');
		selectBetween(emptyRow.container, [1, 1], [5, 1]);
		await deleteSelection(emptyRow.editor);
		expect(lineTexts(emptyRow.container)).toEqual(['```', 'a', '```', '```', 'c', '```']);
	});

	it('keeps the fence of a block that is not closed', async () => {
		const { container, editor } = renderFenced('above\n```js\ncode\nmore');
		selectBetween(container, [0, 2], [2, 2]);

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(['ab', '```js', 'de', 'more']);
		expect(codeTexts(container)).toEqual(['de', 'more']);
	});

	it('deletes from a task into code and keeps both', async () => {
		const { container, editor } = renderFenced('[ ] task\n```\ncode\n```');
		selectBetween(container, [0, 2], [2, 2]);

		await deleteSelection(editor);

		expect(lineTexts(container)).toEqual(['ta', '```', 'de', '```']);
		expect(container.querySelector('[data-task-row]')).not.toBeNull();
	});

	it('draws a new fence pair above an existing block, steps onto its closer, and deletes it without adding rows (F1-F4)', async () => {
		const initial = ['first', '', '```', 'dhdh', '```'];
		const view = renderFenced(initial.join('\n'));
		caretAt(view.container, 1, 0);

		// F1: type ``` -> drawn empty block above the untouched old block
		await typeText(view.editor, '```');
		expect(lineTexts(view.container)).toEqual(['first', '```', '```', '```', 'dhdh', '```']);
		expect(rowKinds(view.container)).toEqual(['text', 'fence', 'fence', 'fence', 'code', 'fence']);
		expect(view.container.querySelectorAll('[data-markdown-editor-code-block]')).toHaveLength(2);
		expect(caretPoint(view.container)).toBe('1:3');
		const fenceRow = view.container.querySelector('[data-editor-line="1"] [data-line-text]');
		expect(fenceRow?.getAttribute('spellcheck')).toBe('false');
		expect(
			fenceRow?.querySelector('.markdown-token-marker.markdown-token-marker-code')?.textContent
		).toBe('```');

		// F2: ArrowDown lands on the new closing fence without changing row count
		await fireEvent.keyDown(view.editor, { key: 'ArrowDown' });
		expect(lineTexts(view.container)).toEqual(['first', '```', '```', '```', 'dhdh', '```']);
		expect(selectionLine()).toBe(2);

		// F3: Backspace at end of new closing fence removes opener; two more Backspaces empty the row
		caretAt(view.container, 2, 3);
		await pressBackspace(view.editor);
		expect(lineTexts(view.container)).toEqual(['first', '``', '```', 'dhdh', '```']);
		expect(rowKinds(view.container)).toEqual(['text', 'text', 'fence', 'code', 'fence']);
		expect(view.container.querySelectorAll('[data-markdown-editor-code-block]')).toHaveLength(1);
		expect(caretPoint(view.container)).toBe('1:2');

		await pressBackspace(view.editor);
		expect(lineTexts(view.container)).toEqual(['first', '`', '```', 'dhdh', '```']);
		expect(caretPoint(view.container)).toBe('1:1');

		await pressBackspace(view.editor);
		expect(lineTexts(view.container)).toEqual(['first', '', '```', 'dhdh', '```']);
		expect(caretPoint(view.container)).toBe('1:0');
		view.unmount();

		// F4: from F1, Backspace right after the opening fence removes the closer
		const f4 = renderFenced(initial.join('\n'));
		caretAt(f4.container, 1, 0);
		await typeText(f4.editor, '```');
		expect(caretPoint(f4.container)).toBe('1:3');

		await pressBackspace(f4.editor);
		expect(lineTexts(f4.container)).toEqual(['first', '``', '```', 'dhdh', '```']);
		expect(rowKinds(f4.container)).toEqual(['text', 'text', 'fence', 'code', 'fence']);
		expect(f4.container.querySelectorAll('[data-markdown-editor-code-block]')).toHaveLength(1);
		expect(caretPoint(f4.container)).toBe('1:2');
	});

	it('seals a trailing opening fence with a language and splits cleanly on Enter (F5)', async () => {
		const { container, editor } = renderFenced('');
		caretAt(container, 0, 0);

		await typeText(editor, '```sh');
		expect(lineTexts(container)).toEqual(['```sh', '```']);
		expect(rowKinds(container)).toEqual(['fence', 'fence']);
		expect(container.querySelectorAll('[data-markdown-editor-code-block]')).toHaveLength(1);
		expect(caretPoint(container)).toBe('0:5');

		await fireEvent.keyDown(editor, { key: 'Enter' });
		await typeText(editor, 'ls # list');
		expect(lineTexts(container)).toEqual(['```sh', 'ls # list', '```']);
		expect(rowKinds(container)).toEqual(['fence', 'code', 'fence']);
		expect(container.querySelectorAll('[data-markdown-editor-code-block]')).toHaveLength(1);
		expect(container.querySelector('.markdown-code-fence-info')?.textContent).toBe('sh');
		expect(container.querySelector('.markdown-code-token-comment')?.textContent).toBe('# list');
	});

	it('removes the opening fence when backspacing the closing fence of a populated block and undoes in one step (F7)', async () => {
		const before = ['```js', 'a', 'b', '```'];
		const { container, editor, component } = renderFenced(before.join('\n'));
		caretAt(container, 3, 3);

		await pressBackspace(editor);
		expect(lineTexts(container)).toEqual(['a', 'b', '``']);
		expect(rowKinds(container)).toEqual(['text', 'text', 'text']);
		expect(container.querySelectorAll('[data-markdown-editor-code-block]')).toHaveLength(0);
		expect(caretPoint(container)).toBe('2:2');

		expect(component.undo()).toBe(true);
		await vi.waitFor(() => expect(lineTexts(container)).toEqual(before));
		expect(rowKinds(container)).toEqual(['fence', 'code', 'code', 'fence']);
	});

	it('turns a closing fence into a code row when typed onto and restores it on Backspace (F8)', async () => {
		const before = ['```js', 'a', 'b', '```'];
		const { container, editor } = renderFenced(before.join('\n'));
		caretAt(container, 3, 3);

		await typeText(editor, 'x');
		expect(lineTexts(container)).toEqual(['```js', 'a', 'b', '```x', '```']);
		expect(rowKinds(container)).toEqual(['fence', 'code', 'code', 'code', 'fence']);
		expect(container.querySelectorAll('[data-markdown-editor-code-block]')).toHaveLength(1);
		expect(caretPoint(container)).toBe('3:4');

		await pressBackspace(editor);
		expect(lineTexts(container)).toEqual(before);
		expect(rowKinds(container)).toEqual(['fence', 'code', 'code', 'fence']);
		expect(caretPoint(container)).toBe('3:3');
	});

	it('keeps the block when shortening an info string and removes the closer when breaking an opening fence (F9)', async () => {
		const withLang = renderFenced(['```js', 'a', 'b', '```'].join('\n'));
		caretAt(withLang.container, 0, 5);
		await pressBackspace(withLang.editor);
		expect(lineTexts(withLang.container)).toEqual(['```j', 'a', 'b', '```']);
		expect(rowKinds(withLang.container)).toEqual(['fence', 'code', 'code', 'fence']);
		withLang.unmount();

		const bare = renderFenced(['```', 'a', 'b', '```'].join('\n'));
		caretAt(bare.container, 0, 3);
		await pressBackspace(bare.editor);
		expect(lineTexts(bare.container)).toEqual(['``', 'a', 'b']);
		expect(rowKinds(bare.container)).toEqual(['text', 'text', 'text']);
		expect(caretPoint(bare.container)).toBe('0:2');
	});

	it('lengthens the closing fence marker while preserving its indent when the opening marker grows (F10)', async () => {
		const { container, editor } = renderFenced(['```', 'a', '  ```'].join('\n'));
		caretAt(container, 0, 3);

		await typeText(editor, '`');
		expect(lineTexts(container)).toEqual(['````', 'a', '  ````']);
		expect(rowKinds(container)).toEqual(['fence', 'code', 'fence']);
		expect(caretPoint(container)).toBe('0:4');
	});

	it('empties the closing fence and removes the opening fence when its whole text is selected and deleted (F13)', async () => {
		const before = ['above', '```js', 'a', 'b', '```', 'below'];
		const { container, editor, component } = renderFenced(before.join('\n'));
		selectBetween(container, [4, 0], [4, 3]);

		await deleteSelection(editor);
		expect(lineTexts(container)).toEqual(['above', 'a', 'b', '', 'below']);
		expect(rowKinds(container)).toEqual(['text', 'text', 'text', 'text', 'text']);
		expect(caretPoint(container)).toBe('3:0');

		expect(component.undo()).toBe(true);
		await vi.waitFor(() => expect(lineTexts(container)).toEqual(before));
		expect(rowKinds(container)).toEqual(['text', 'fence', 'code', 'code', 'fence', 'text']);
	});

	it('repairs F1 and F3 via composition without adding rows on deletion (F14)', async () => {
		const initial = ['first', '', '```', 'dhdh', '```'];
		const { container, editor } = renderFenced(initial.join('\n'));
		caretAt(container, 1, 0);

		await composeIntoRow(container, editor, 1, '```', '```');
		expect(lineTexts(container)).toEqual(['first', '```', '```', '```', 'dhdh', '```']);
		expect(rowKinds(container)).toEqual(['text', 'fence', 'fence', 'fence', 'code', 'fence']);
		expect(caretPoint(container)).toBe('1:3');

		caretAt(container, 2, 3);
		await composeIntoRow(container, editor, 2, '``', '');
		expect(lineTexts(container)).toEqual(['first', '``', '```', 'dhdh', '```']);
		expect(rowKinds(container)).toEqual(['text', 'text', 'fence', 'code', 'fence']);
		expect(caretPoint(container)).toBe('1:2');
	});
});

describe('BodyEditor taps under the last row', () => {
	function box(bottom: number): DOMRect {
		return {
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			right: 160,
			bottom,
			width: 160,
			height: Math.max(0, bottom),
			toJSON() {
				return {};
			}
		} as DOMRect;
	}

	function stubBottom(element: Element, bottom: number) {
		element.getBoundingClientRect = () => box(bottom);
	}

	/** Phone tap: the click often never arrives once the editor is already focused. */
	function tap(target: Element, clientY: number) {
		for (const type of ['pointerdown', 'pointerup'] as const) {
			const event = new MouseEvent(type, {
				bubbles: true,
				cancelable: true,
				clientX: 24,
				clientY
			});
			Object.defineProperty(event, 'pointerId', { value: 1 });
			Object.defineProperty(event, 'pointerType', { value: 'touch' });
			target.dispatchEvent(event);
		}
	}

	function stubRows(editor: HTMLElement, bottom: number) {
		for (const child of editor.children) stubBottom(child, bottom);
	}

	it('puts the caret at the end of the last line when the empty area is tapped', async () => {
		const { container } = render(BodyEditor, { props: { body: 'Hello\nworld' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		stubRows(editor, 48);

		tap(editor, 180);
		await fireEvent.click(editor, { clientY: 180 });
		await typeText(editor, '!');

		expect(lineTexts(container)).toEqual(['Hello', 'world!']);
	});

	it('cancels a below-row caret lock when typing takes ownership before its frame', async () => {
		const { container } = render(BodyEditor, { props: { body: 'Hello\nworld' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		stubRows(editor, 48);

		let nextFrame = 0;
		const pendingFrames = new Map<number, FrameRequestCallback>();
		const requestFrame = vi
			.spyOn(window, 'requestAnimationFrame')
			.mockImplementation((callback) => {
				const id = ++nextFrame;
				pendingFrames.set(id, callback);
				return id;
			});
		const cancelFrame = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
			pendingFrames.delete(id);
		});

		try {
			tap(editor, 180);
			await fireEvent.click(editor, { clientY: 180 });
			expect(pendingFrames.size).toBe(1);
			const lockFrame = [...pendingFrames.keys()][0];

			await typeText(editor, '!');

			expect(cancelFrame).toHaveBeenCalledWith(lockFrame);
			expect(pendingFrames.has(lockFrame)).toBe(false);

			// A browser frame only invokes callbacks that were not canceled.
			const frame = [...pendingFrames.values()];
			pendingFrames.clear();
			for (const callback of frame) callback(16);

			await typeText(editor, '?');
			expect(lineTexts(container)).toEqual(['Hello', 'world!?']);
		} finally {
			cancelFrame.mockRestore();
			requestFrame.mockRestore();
		}
	});

	it('opens a paragraph under a code block that ends the note', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\ncode\n```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		stubRows(editor, 80);

		tap(editor, 200);
		await fireEvent.click(editor, { clientY: 200 });
		await typeText(editor, 'after');

		expect(lineTexts(container)).toEqual(['```', 'code', '```', 'after']);
		expect(container.querySelector('[data-markdown-editor-code-block]')?.textContent).not.toContain(
			'after'
		);
	});

	it('opens a paragraph under a table that ends the note', async () => {
		const table = ['| Name | Qty |', '| ---- | --- |', '| tea  | 2   |'];
		const { container } = render(BodyEditor, { props: { body: table.join('\n') } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		stubRows(editor, 80);

		tap(editor, 200);
		await typeText(editor, 'after');

		expect(lineTexts(container)).toEqual([...table, 'after']);
		expect(
			container.querySelectorAll('[data-markdown-editor-table] [data-editor-line]')
		).toHaveLength(3);
	});

	it('focuses the paragraph that already follows a block', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\ncode\n```\nnext' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		stubRows(editor, 90);

		tap(editor, 200);
		await typeText(editor, '!');

		expect(lineTexts(container)).toEqual(['```', 'code', '```', 'next!']);
	});

	it('does not add another paragraph when the empty area is tapped twice', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\ncode\n```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		stubRows(editor, 80);
		tap(editor, 200);
		stubRows(editor, 100);
		tap(editor, 200);

		expect(lineTexts(container)).toEqual(['```', 'code', '```', '']);
	});

	it('keeps a tap on the block itself inside the block', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\ncode\n```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const shell = container.querySelector('.markdown-block-shell') as HTMLElement;
		stubRows(editor, 160);

		tap(shell, 40);
		await fireEvent.click(shell, { clientY: 40 });
		await typeText(editor, '!');

		expect(lineTexts(container)).toEqual(['```', '!code', '```']);
	});

	it('does not open a paragraph when the finger was scrolling', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\ncode\n```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		stubRows(editor, 80);
		const down = new MouseEvent('pointerdown', {
			bubbles: true,
			cancelable: true,
			clientX: 24,
			clientY: 200
		});
		const up = new MouseEvent('pointerup', {
			bubbles: true,
			cancelable: true,
			clientX: 24,
			clientY: 240
		});
		for (const event of [down, up]) {
			Object.defineProperty(event, 'pointerId', { value: 1 });
			Object.defineProperty(event, 'pointerType', { value: 'touch' });
		}
		editor.dispatchEvent(down);
		editor.dispatchEvent(up);

		expect(lineTexts(container)).toEqual(['```', 'code', '```']);
	});

	it('puts the caret on the last line when the sheet padding under the editor is tapped', async () => {
		const { container } = render(BodyEditor, { props: { body: 'Hello\nworld' } });
		container.classList.add('scrollable');
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		stubBottom(editor, 36);

		container.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 12, clientY: 8 }));
		expect(lineTexts(container)).toEqual(['Hello', 'world']);

		container.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 12, clientY: 120 }));
		await typeText(editor, '!');

		expect(lineTexts(container)).toEqual(['Hello', 'world!']);
	});
});

describe('BodyEditor markdown block boundaries', () => {
	const table = ['| Name | Qty |', '| ---- | --- |', '| tea  | 2   |'];

	it('enters a table from the paragraph above or below', async () => {
		const { container } = render(BodyEditor, {
			props: { body: ['before', ...table, 'after'].join('\n') }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 0);

		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		await typeText(editor, 'x');
		expect(lineTexts(container)[1]).toContain('x');
		expect(
			container.querySelector('[data-editor-line="1"]')?.closest('[data-markdown-editor-table]')
		).not.toBeNull();

		caretAt(container, 4, 0);
		await fireEvent.keyDown(editor, { key: 'ArrowUp' });
		await typeText(editor, 'z');
		expect(lineTexts(container)[3]).toContain('z');
	});

	it('opens a paragraph above a code block that starts the note', async () => {
		const { container } = render(BodyEditor, { props: { body: '```\ncode\n```' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 1, 0);

		await fireEvent.keyDown(editor, { key: 'ArrowUp' });
		expect(selectionLine()).toBe(0);
		await fireEvent.keyDown(editor, { key: 'ArrowUp' });
		await typeText(editor, 'above');

		expect(lineTexts(container)).toEqual(['above', '```', 'code', '```']);
	});
});

describe('BodyEditor text edits', () => {
	function mount(body: string) {
		const { container, component } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		const saved = () => component.syncBodyNow();
		const press = async (key: string, init: KeyboardEventInit = {}) => {
			await fireEvent.keyDown(editor, { key, ...init });
			await tick();
		};
		const undo = async () => {
			component.undo();
			await tick();
			await tick();
		};
		const redo = async () => {
			component.redo();
			await tick();
			await tick();
		};
		return { container, component, editor, saved, press, undo, redo };
	}

	/** An input whose range the browser names itself, as Ctrl+T and Ctrl+K do. */
	function rangedInput(
		{ container, editor }: { container: HTMLElement; editor: HTMLElement },
		inputType: string,
		[start, end]: [number, number],
		data?: string
	) {
		const node = textNode(container.querySelector('[data-line-text]')!);
		const event = new InputEvent('beforeinput', {
			bubbles: true,
			cancelable: true,
			inputType,
			data
		});
		const range = document.createRange();
		range.setStart(node, start);
		range.setEnd(node, end);
		event.getTargetRanges = () => [range];
		editor.dispatchEvent(event);
	}

	it('goes to the note’s first and last position, and extends to them with Shift', async () => {
		const list = mount('one\ntwo\nthree');
		caretAt(list.container, 1, 1);
		await list.press('End', { ctrlKey: true });
		expect(caretPoint(list.container)).toBe('2:5');
		await list.press('Home', { ctrlKey: true });
		expect(caretPoint(list.container)).toBe('0:0');
		await list.press('End', { ctrlKey: true, shiftKey: true });
		input(list.editor, 'deleteContentBackward');
		expect(list.saved()).toBe('');
	});

	it('keeps the caret between emoji when End or an arrow lands among them', async () => {
		layout.wrapAt = 6;
		const list = mount('ab😀😀😀😀');
		const modify = vi.fn(() => window.getSelection()!.collapse(textNode(lineNode(list)), 6));
		Selection.prototype.modify = modify;
		try {
			caretAt(list.container, 0, 0);
			await list.press('End');
			expect(modify).toHaveBeenCalledWith('move', 'forward', 'lineboundary');
			expect(caretPoint(list.container)).toBe('0:6');
			// The caret is still on the first line: Home goes to its start, and a second End to the row's end.
			await list.press('End');
			expect(caretPoint(list.container)).toBe('0:10');
			await list.press('Home');
			expect(caretPoint(list.container)).toBe('0:6');
			await list.press('ArrowUp');
			expect(caretPoint(list.container)).toBe('0:0');
		} finally {
			delete (Selection.prototype as Partial<Selection>).modify;
		}
	});

	it('does not stop an arrow inside a cluster of code points', async () => {
		const list = mount('aaaaaaaa\n👨‍👩‍👧🇸🇰e\u0301z');
		for (let column = 0; column <= 8; column++) {
			caretAt(list.container, 0, column);
			await list.press('ArrowDown');
			const offset = Number(caretPoint(list.container).split(':')[1]);
			expect([0, 8, 12, 14, 15]).toContain(offset);
		}
	});

	function lineNode({ container }: { container: HTMLElement }, line = 0): Element {
		return container.querySelector(`[data-editor-line="${line}"] [data-line-text]`)!;
	}

	it.each([
		['the last row', 'shopping\nmilk', [1, 0], [1, 4], 'shopping', '0:8'],
		['the last rows', 'shopping\nmilk\neggs', [1, 0], [2, 4], 'shopping', '0:8'],
		['a row with one below', 'a\nmilk\nb', [1, 0], [1, 4], 'a\nb', '1:0']
	] as const)(
		'leaves the caret by the gap after deleting %s',
		(_label, body, from, to, left, at) => {
			const list = mount(body);
			selectBetween(list.container, [...from], [...to]);
			input(list.editor, 'deleteContentBackward');
			expect(list.saved()).toBe(left);
			expect(caretPoint(list.container)).toBe(at);
		}
	);

	it('undoes an empty new task on its own, and redoes text with the caret behind it', async () => {
		const list = mount('[ ] bread\n[ ] ');
		showTask(list.container, 1);
		await typeText(list.editor, 'milk');
		await list.press('Enter');
		expect(lineTexts(list.container)).toEqual(['bread', 'milk', '']);

		await list.undo();
		expect(lineTexts(list.container)).toEqual(['bread', 'milk']);
		expect(caretPoint(list.container)).toBe('1:4');
		await list.undo();
		expect(lineTexts(list.container)).toEqual(['bread', '']);
		await list.redo();
		expect(lineTexts(list.container)).toEqual(['bread', 'milk']);
		expect(caretPoint(list.container)).toBe('1:4');
	});

	it.each([
		['from a line end', 'hello\nnext one', [0, 5], [1, 2], 'helloxt one', '\nne'],
		['to a line start', 'hello\nnext', [0, 3], [1, 0], 'helnext', 'lo\n'],
		['over an empty row', 'abc\n\ndef', [0, 3], [2, 0], 'abcdef', '\n\n'],
		['of empty rows', 'a\n\n\nb', [1, 0], [3, 0], 'a\nb', '\n\n'],
		['of tasks', '[ ] one\n[x] two', [0, 3], [1, 1], '[ ] onewo', '\nt'],
		['of a whole row, as a triple click makes it', 'one\n[x] two', [0, 0], [1, 0], '[x] two', 'one']
	] as const)('takes the line break with a selection %s', (_label, body, from, to, left, copy) => {
		const list = mount(body);
		selectBetween(list.container, [...from], [...to]);
		const setData = vi.fn();
		const event = new Event('copy', { bubbles: true, cancelable: true });
		Object.defineProperty(event, 'clipboardData', { value: { setData } });
		list.editor.dispatchEvent(event);
		expect(setData).toHaveBeenCalledWith('text/plain', copy);
		input(list.editor, 'deleteContentBackward');
		expect(list.saved()).toBe(left);
	});

	it.each([
		['cafe\u0301', 'one cafe\u0301', 'one '],
		['a contraction', 'we don’t', 'we '],
		['a Hindi word', 'नमस्ते दुनिया', 'नमस्ते '],
		['a run of punctuation', 'wait...', 'wait'],
		['an emoji with a selector', 'love ❤️', 'love ']
	])('deletes %s with one word delete', (_label, body, left) => {
		const list = mount(body);
		caretAt(list.container, 0, body.length);
		input(list.editor, 'deleteWordBackward');
		expect(list.saved()).toBe(left);
	});

	it('deletes a word with its marks forward', () => {
		const list = mount('e\u0301te\u0301s one');
		caretAt(list.container, 0, 0);
		input(list.editor, 'deleteWordForward');
		expect(list.saved()).toBe(' one');
	});

	it('swaps two letters where the browser says they are', () => {
		const list = mount('abcd');
		caretAt(list.container, 0, 2);
		rangedInput(list, 'insertTranspose', [1, 3], 'cb');
		expect(list.saved()).toBe('acbd');
	});

	it('deletes to the row’s end when a forward delete covers more than one character', () => {
		const list = mount('one two');
		caretAt(list.container, 0, 3);
		rangedInput(list, 'deleteContentForward', [3, 7]);
		expect(list.saved()).toBe('one');
		caretAt(list.container, 0, 2);
		rangedInput(list, 'deleteContentForward', [2, 3]);
		expect(list.saved()).toBe('on');
	});

	it('crosses an empty row with one arrow press', async () => {
		vi.useFakeTimers();
		const list = mount('ab\n\ncd');
		const holder = textNode(lineNode(list, 1));
		const modify = vi.fn(() => window.getSelection()!.collapse(textNode(lineNode(list, 2)), 0));
		Selection.prototype.modify = modify;
		try {
			caretAt(list.container, 0, 2);
			await fireEvent.keyDown(list.editor, { key: 'ArrowRight' });
			window.getSelection()!.collapse(holder, 0);
			vi.runAllTimers();
			expect(modify).not.toHaveBeenCalled();

			await fireEvent.keyDown(list.editor, { key: 'ArrowRight' });
			window.getSelection()!.collapse(holder, 1);
			vi.runAllTimers();
			expect(modify).toHaveBeenCalledExactlyOnceWith('move', 'right', 'character');
			expect(caretPoint(list.container)).toBe('2:0');
		} finally {
			vi.useRealTimers();
			delete (Selection.prototype as Partial<Selection>).modify;
		}
	});

	it('completes a parent although an empty new sub-task is open', async () => {
		const list = mount('[ ] p\n  [ ] a');
		showTask(list.container, 1, 1);
		await list.press('Enter');
		const boxes = list.container.querySelectorAll<HTMLElement>('[data-checklist-toggle]');
		await fireEvent.click(boxes[1]);
		expect(list.saved()).toBe('[x] p\n  [x] a');
	});

	it('makes a bullet of a row that a split or a join leaves as one', async () => {
		const split = mount('buy - milk');
		caretAt(split.container, 0, 4);
		await split.press('Enter');
		expect(split.container.querySelectorAll('[data-bullet-row]')).toHaveLength(1);
		expect(lineTexts(split.container)).toEqual(['buy ', 'milk']);
		expect(caretPoint(split.container)).toBe('1:0');

		const joined = mount('-\n foo');
		caretAt(joined.container, 1, 0);
		await pressBackspace(joined.editor);
		expect(lineTexts(joined.container)).toEqual(['foo']);
	});

	it.each([
		['Milk - 2 liters', 'Eggs - 2 liters'],
		['5 * 3', 'Eggs * 3'],
		['see [x] mark', 'Eggs [x] mark']
	])('keeps the rest of a row as text while its first word is replaced: %s', async (body, left) => {
		const word = body.indexOf(' ');
		const back = mount(body);
		caretAt(back.container, 0, word);
		for (let count = 0; count < word; count++) await pressBackspace(back.editor);
		await typeText(back.editor, 'Eggs');
		expect(back.saved()).toBe(left);

		const forward = mount(body);
		caretAt(forward.container, 0, 0);
		for (let count = 0; count < word; count++) input(forward.editor, 'deleteContentForward');
		await typeText(forward.editor, 'Eggs');
		expect(forward.saved()).toBe(left);

		const selected = mount(body);
		selectBetween(selected.container, [0, 0], [0, word]);
		input(selected.editor, 'deleteContentBackward');
		await typeText(selected.editor, 'Eggs');
		expect(selected.saved()).toBe(left);
		expect(lineTexts(selected.container)).toEqual([left]);

		// Undo stops where the word is gone, and another word goes in its place.
		await selected.undo();
		expect(lineTexts(selected.container)).toEqual([body.slice(word)]);
		await typeText(selected.editor, 'Tea');
		expect(selected.saved()).toBe(left.replace('Eggs', 'Tea'));
	});

	it('keeps an undone emoticon as text in its own row only', async () => {
		const list = mount('');
		caretAt(list.container, 0, 0);
		await typeText(list.editor, ':) ');
		expect(list.saved()).toBe('🙂 ');
		await list.undo();
		await typeText(list.editor, ' ');
		expect(list.saved()).toBe(':) ');
		await list.press('Enter');
		await typeText(list.editor, ':) ');
		expect(list.saved()).toBe(':) \n🙂 ');
	});

	it('types a capital letter and a colon as text, and keeps an undone emoji undone', async () => {
		const list = mount('');
		caretAt(list.container, 0, 0);
		await typeText(list.editor, 'Vitamin D: 2000 IU');
		expect(list.saved()).toBe('Vitamin D: 2000 IU');

		const code = mount('`c :)');
		caretAt(code.container, 0, 5);
		await typeText(code.editor, ' ');
		expect(code.saved()).toBe('`c :) ');

		const smile = mount('hi :)');
		caretAt(smile.container, 0, 5);
		await typeText(smile.editor, ' ');
		expect(smile.saved()).toBe('hi 🙂 ');
		await smile.undo();
		await typeText(smile.editor, ' x');
		expect(smile.saved()).toBe('hi :) x');
	});
});

describe('BodyEditor typing around a photo', () => {
	const chip = '![a.webp](photo:1)';

	function mount(body: string) {
		const { container, component } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		return { container, component, editor, saved: () => component.syncBodyNow() };
	}

	it('removes the chip whole with Backspace behind it and Delete before it', async () => {
		// Behind the name is where a tap or an arrow leaves the caret; the syntax after it is hidden.
		for (const offset of [2 + 'a.webp'.length, chip.length]) {
			const { container, editor, saved } = mount(`one\n${chip}\ntwo`);
			caretAt(container, 1, offset);
			await pressBackspace(editor);
			expect(saved()).toBe('one\n\ntwo');
			expect(caretPoint(container)).toBe('1:0');
		}
		const { container, editor, saved } = mount(`one\n${chip}\ntwo`);
		caretAt(container, 1, 2);
		input(editor, 'deleteContentForward');
		expect(saved()).toBe('one\n\ntwo');
	});

	it('gives the chip no checkbox, bullet or indent', async () => {
		const pasted = mount('[ ] milk');
		caretAt(pasted.container, 0, 4);
		pasted.component.insertTextAtCaret(` and\n${chip}\nmore`);
		expect(pasted.saved()).toBe(`[ ] milk and\n${chip}\n[ ] more`);

		const alone = mount('- milk\n- ');
		caretAt(alone.container, 1, 0);
		alone.component.insertTextAtCaret(chip);
		expect(alone.saved()).toBe(`- milk\n${chip}`);

		const before = mount('[x] milk');
		caretAt(before.container, 0, 0);
		before.component.insertTextAtCaret(chip);
		expect(before.saved()).toBe(`${chip}\n[x] milk`);

		const amid = mount('- milk');
		caretAt(amid.container, 0, 2);
		amid.component.insertTextAtCaret(`x\n${chip}`);
		expect(amid.saved()).toBe(`- mix\n${chip}\n- lk`);

		const entered = mount(`[ ] abc\n${chip}\nend`);
		selectBetween(entered.container, [0, 2], [1, 0]);
		await fireEvent.keyDown(entered.editor, { key: 'Enter' });
		expect(entered.saved()).toBe(`[ ] ab\n${chip}\nend`);

		const indented = mount(`one\n${chip}\nend`);
		selectBetween(indented.container, [0, 0], [2, 3]);
		await fireEvent.keyDown(indented.editor, { key: 'Tab' });
		expect(indented.saved()).toBe(`  one\n${chip}\n  end`);
		for (const { container } of [pasted, alone, before, amid, entered, indented])
			expect(container.querySelectorAll('[data-photo]')).toHaveLength(1);
	});

	it.each([
		['- x\n- y', '[data-bullet-row]'],
		['[ ] a\n[ ] b', '[data-task-row]']
	])('draws every row of a list pasted behind the chip as one: %j', async (list, rows) => {
		const { container, component, saved } = mount(`one\n${chip}\nend`);
		caretAt(container, 1, chip.length);
		component.insertTextAtCaret(list);
		await tick();
		expect(saved()).toBe(`one\n${chip}\n${list}\nend`);
		expect(container.querySelectorAll(rows)).toHaveLength(2);
		expect(caretPoint(container)).toBe('3:1');
	});

	it('puts the caret behind a single item pasted behind the chip', async () => {
		const { container, component, saved } = mount(`one\n${chip}`);
		caretAt(container, 1, chip.length);
		component.insertTextAtCaret('- milk');
		await tick();
		expect(saved()).toBe(`one\n${chip}\n- milk`);
		expect(caretPoint(container)).toBe('2:4');
	});

	it('never joins a row to the chip', async () => {
		const { container, editor, saved } = mount(`one\n${chip}\ntwo`);
		caretAt(container, 2, 0);
		await pressBackspace(editor);
		expect(saved()).toBe(`one\n${chip}\ntwo`);
		expect(selectionLine()).toBe(1);

		caretAt(container, 0, 3);
		input(editor, 'deleteContentForward');
		expect(saved()).toBe(`one\n${chip}\ntwo`);
		expect(selectionLine()).toBe(1);

		selectBetween(container, [0, 1], [1, 0]);
		input(editor, 'deleteContentBackward');
		expect(saved()).toBe(`o\n${chip}\ntwo`);
	});

	it('gives text typed or composed beside the chip a row of its own', async () => {
		const behind = mount(`one\n${chip}`);
		caretAt(behind.container, 1, 2 + 'a.webp'.length);
		await typeText(behind.editor, 'hi');
		expect(behind.saved()).toBe(`one\n${chip}\nhi`);

		const before = mount(`one\n${chip}`);
		caretAt(before.container, 1, 2);
		await typeText(before.editor, 'hi');
		expect(before.saved()).toBe(`one\nhi\n${chip}`);

		const composed = mount(chip);
		caretAt(composed.container, 0, 2 + 'a.webp'.length);
		await fireEvent.compositionStart(composed.editor);
		expect(selectionLine()).toBe(1);
		const node = window.getSelection()!.focusNode as Text;
		node.insertData(0, 'に');
		await fireEvent.compositionEnd(composed.editor);
		expect(composed.saved()).toBe(`${chip}\nに`);
	});

	it.each([
		['behind the name', 2 + 'a.webp'.length, `one\n${chip}\n😊`],
		['behind the hidden syntax', chip.length, `one\n${chip}\n😊`],
		['in the name', 4, `one\n${chip}\n😊`],
		['before the name', 2, `one\n😊\n${chip}`]
	])('gives an emoji the browser wrote %s a row of its own', async (_name, offset, body) => {
		const { container, editor, saved } = mount(`one\n${chip}`);
		caretAt(container, 1, offset);
		expect(input(editor, 'insertText').defaultPrevented).toBe(false);
		const { focusNode, focusOffset } = window.getSelection()!;
		(focusNode as Text).insertData(focusOffset, '😊');
		select(focusNode!, focusOffset + 2);
		await fireEvent.input(editor, { inputType: 'insertText' });
		await tick();
		expect(saved()).toBe(body);
		await typeText(editor, '!');
		expect(saved()).toBe(body.replace('😊', '😊!'));
		expect(container.querySelector('[data-photo]')?.textContent).toBe('a.webp');
		await fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
		await fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
		expect(saved()).toBe(`one\n${chip}`);
	});

	it.each([
		['rows', 'one\ntwo\nthree', [0, 1], [2, 2], 'o😊ree'],
		['a photo and the row below', `one\n${chip}\ntwo`, [1, 0], [2, 1], 'one\n😊wo'],
		['a photo', `one\n${chip}\ntwo`, [1, 0], [1, chip.length], 'one\n😊\ntwo'],
		['a row and its line break', 'one\ntwo\nthree', [1, 0], [2, 0], 'one\n😊\nthree'],
		[
			'cells',
			'| a | b |\n| --- | --- |\n| c | d |',
			[0, 2],
			[0, 7],
			'| 😊 |  |\n| --- | --- |\n| c | d |'
		]
	])('takes out %s an emoji without a payload replaces', async (_name, body, from, to, after) => {
		const { container, editor, saved } = mount(body);
		caretAt(container, from[0], from[1]);
		const { focusNode: start, focusOffset: startOffset } = window.getSelection()!;
		caretAt(container, to[0], to[1]);
		const { focusNode: end, focusOffset: endOffset } = window.getSelection()!;
		select(start!, startOffset, end!, endOffset);
		expect(input(editor, 'insertText').defaultPrevented).toBe(false);
		// As a browser does it: the rows go, and what is left of them ends up in one.
		const written = window.getSelection()!.getRangeAt(0);
		written.deleteContents();
		written.insertNode(new Text('😊'));
		for (const hidden of editor.querySelectorAll(
			'[data-photo] .markdown-token-marker-hidden, .markdown-token-marker-hidden:empty'
		))
			hidden.remove();
		await fireEvent.input(editor, { inputType: 'insertText' });
		await tick();
		expect(saved()).toBe(after);
		await fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
		expect(saved()).toBe(body);
	});

	it('pastes a chip into text on a row of its own', () => {
		const { container, component, saved } = mount('hello');
		caretAt(container, 0, 0);
		component.insertTextAtCaret(chip);
		expect(saved()).toBe(`${chip}\nhello`);

		const middle = mount('hello');
		caretAt(middle.container, 0, 2);
		middle.component.insertTextAtCaret(chip);
		expect(middle.saved()).toBe(`he\n${chip}\nllo`);
		expect(selectionLine()).toBe(1);
	});

	it('pastes rows at a caret inside the chip’s name beside the chip', () => {
		const { container, component, saved } = mount(chip);
		caretAt(container, 0, 5);
		component.insertTextAtCaret('Milk\nBread');
		expect(saved()).toBe(`${chip}\nMilk\nBread`);
	});

	it('takes the whole chip when a selection covers part of its name', () => {
		const { container, editor, saved } = mount(`one\n${chip}\ntwo`);
		selectBetween(container, [1, 2], [1, 5]);
		input(editor, 'deleteContentBackward');
		expect(saved()).toBe('one\ntwo');
	});
});

describe('BodyEditor text dragged inside the note', () => {
	afterEach(() => {
		delete (document as Partial<Document>).caretPositionFromPoint;
	});

	/** Drag what is selected and drop it at a row's offset. */
	function drag(container: HTMLElement, [line, offset]: RowOffset, init: MouseEventInit = {}) {
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const setData = vi.fn();
		const send = (type: string) => {
			const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
			Object.defineProperty(event, 'dataTransfer', { value: { setData, clearData: vi.fn() } });
			editor.dispatchEvent(event);
			return event;
		};
		send('dragstart');
		const text = container.querySelector(`[data-editor-line="${line}"] [data-line-text]`)!;
		const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
		let node = walker.nextNode()!;
		while (offset > node.textContent!.length) {
			offset -= node.textContent!.length;
			node = walker.nextNode()!;
		}
		document.caretPositionFromPoint = () =>
			({ offsetNode: node, offset }) as unknown as CaretPosition;
		expect(send('drop').defaultPrevented).toBe(true);
		return setData.mock.calls[0]?.[1];
	}

	function mount(body: string) {
		const { container, component } = render(BodyEditor, { props: { body } });
		(container.querySelector('[data-body-editor]') as HTMLElement).focus();
		return { container, component };
	}

	it.each([
		[
			'forward in its row',
			'one **two** three four',
			[0, 4],
			[0, 11],
			[0, 18],
			'one  three **two**four'
		],
		['back in its row', 'alpha beta gamma', [0, 11], [0, 16], [0, 6], 'alpha gammabeta '],
		['to a row below', 'milk\neggs\nbread', [0, 0], [0, 4], [2, 5], 'eggs\nbreadmilk'],
		['to a row above', 'one\ntwo three', [1, 0], [1, 4], [0, 0], 'two one\nthree'],
		['over a break', 'one\ntwo three', [0, 1], [1, 3], [1, 9], 'o threene\ntwo'],
		['onto itself', 'one two', [0, 0], [0, 3], [0, 2], 'one two'],
		['with their boxes', '[ ] a\n[x] b\ngamma', [0, 0], [1, 1], [2, 3], 'gamma\n[ ] a\n[x] b'],
		['above a row', 'gamma\n[ ] a\n[x] b', [1, 0], [2, 1], [0, 0], '[ ] a\n[x] b\ngamma']
	] as const)('moves text %s, undone in one step', async (_label, body, from, to, at, left) => {
		const { container, component } = mount(body);
		selectBetween(container, [...from], [...to]);
		drag(container, [...at]);
		expect(component.syncBodyNow()).toBe(left);
		if (left === body) return;
		component.undo();
		await vi.waitFor(() => expect(component.syncBodyNow()).toBe(body));
	});

	it('gives other apps the text a copy would, and copies with Ctrl', () => {
		const { container, component } = mount('[ ] a\n[x] b\nc');
		selectBetween(container, [0, 0], [1, 1]);
		expect(drag(container, [2, 1], { ctrlKey: true })).toBe('[ ] a\n[x] b');
		expect(component.syncBodyNow()).toBe('[ ] a\n[x] b\nc\n[ ] a\n[x] b');
	});
});

describe('BodyEditor vertical arrow keys', () => {
	function caretOffset(): number | null {
		const line = selectionLine();
		if (line === null) return null;
		const text = document.querySelector(`[data-editor-line="${line}"] [data-line-text]`)!;
		return rawCaretText(text).replaceAll('\u200b', '').length;
	}

	async function press(editor: HTMLElement, key: string, init: KeyboardEventInit = {}) {
		await fireEvent.keyDown(editor, { key, ...init });
		return [selectionLine(), caretOffset()];
	}

	function renderBody(body: string) {
		const { container } = render(BodyEditor, { props: { body } });
		return { container, editor: container.querySelector('[data-body-editor]') as HTMLElement };
	}

	it('keeps the caret column when moving between rows', async () => {
		const { container, editor } = renderBody('first\nsecond\nthird');
		caretAt(container, 1, 3);

		expect(await press(editor, 'ArrowUp')).toEqual([0, 3]);
		expect(await press(editor, 'ArrowDown')).toEqual([1, 3]);
		expect(await press(editor, 'ArrowDown')).toEqual([2, 3]);
	});

	it('remembers the column across a shorter row', async () => {
		const { container, editor } = renderBody('a long line\nab\nanother line');
		caretAt(container, 0, 8);

		expect(await press(editor, 'ArrowDown')).toEqual([1, 2]);
		expect(await press(editor, 'ArrowDown')).toEqual([2, 8]);
		expect(await press(editor, 'ArrowUp')).toEqual([1, 2]);
		expect(await press(editor, 'ArrowUp')).toEqual([0, 8]);
	});

	it('goes to the start of the first row and the end of the last, then back to the column', async () => {
		const { container, editor } = renderBody('first\nsecond');
		caretAt(container, 1, 3);

		expect(await press(editor, 'ArrowUp')).toEqual([0, 3]);
		expect(await press(editor, 'ArrowUp')).toEqual([0, 0]);
		expect(await press(editor, 'ArrowDown')).toEqual([1, 3]);
		expect(await press(editor, 'ArrowDown')).toEqual([1, 6]);
		expect(await press(editor, 'ArrowUp')).toEqual([0, 3]);
	});

	it('walks a wrapped row one visual line at a time', async () => {
		layout.wrapAt = 10;
		const { container, editor } = renderBody('aaaaaaaaa bbbbbbbbb ccccccccc\nnext');
		caretAt(container, 0, 25);

		expect(await press(editor, 'ArrowUp')).toEqual([0, 15]);
		expect(await press(editor, 'ArrowUp')).toEqual([0, 5]);
		expect(await press(editor, 'ArrowDown')).toEqual([0, 15]);
		expect(await press(editor, 'ArrowDown')).toEqual([0, 25]);
		expect(await press(editor, 'ArrowDown')).toEqual([1, 4]);
	});

	it('enters a wrapped row on its last visual line going up', async () => {
		layout.wrapAt = 10;
		const { container, editor } = renderBody('aaaaaaaaa bbbbbbbbb ccccccccc\nnext');
		caretAt(container, 1, 2);

		expect(await press(editor, 'ArrowUp')).toEqual([0, 22]);
	});

	it('moves Home and End to the visual line first, then the whole row', async () => {
		layout.wrapAt = 10;
		const { container, editor } = renderBody('aaaaaaaaa bbbbbbbbb ccccccccc');
		caretAt(container, 0, 15);

		expect(await press(editor, 'End')).toEqual([0, 19]);
		expect(await press(editor, 'End')).toEqual([0, 29]);
		caretAt(container, 0, 15);
		expect(await press(editor, 'Home')).toEqual([0, 10]);
		expect(await press(editor, 'Home')).toEqual([0, 0]);
	});

	it('toggles Home between the first character and the row start', async () => {
		const { container, editor } = renderBody('    indented');
		caretAt(container, 0, 8);

		expect(await press(editor, 'Home')).toEqual([0, 4]);
		expect(await press(editor, 'Home')).toEqual([0, 0]);
		expect(await press(editor, 'Home')).toEqual([0, 4]);
	});

	it('extends a selection with Shift+End from where it started', async () => {
		const { container, editor } = renderBody('hello world');
		const text = container.querySelector('[data-line-text]')!;
		select(text, 2, text, 5);

		await fireEvent.keyDown(editor, { key: 'End', shiftKey: true });

		expect(window.getSelection()?.toString()).toBe('llo world');
	});
});

/** A long note shaped like a pasted handbook: headings, prose, fenced code, and tables. */
function largeHandbook(): string {
	const lines: string[] = [];
	for (let section = 0; section < 60; section += 1) {
		lines.push(`## Section ${section}`, `Some *prose* about topic ${section}.`, '```python');
		for (let row = 0; row < 30; row += 1)
			lines.push(row % 5 === 0 ? `print("value ${row}")  # note` : `total = total + ${row}`);
		lines.push('```');
		if (section % 10 === 0) lines.push('| a | b |', '| --- | --- |', '| 1 | 2 |');
		lines.push('');
	}
	return lines.join('\n');
}

/** Svelte marks each block it mounts ({#if}, {#each}, {#key}, {@render}) with a comment. */
function commentAnchors(root: Node): number {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
	let count = 0;
	while (walker.nextNode()) count += 1;
	return count;
}

describe('BodyEditor markdown block stability', () => {
	it('preserves code block shell and child DOM nodes when inserting a newline above it', async () => {
		const source = ['First line', '```python', 'print("hello")', '```', 'Last line'].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;

		const codeShellBefore = container.querySelector('[data-markdown-editor-code-block]');
		const codeLineBefore = container.querySelector('[data-editor-line="2"]');
		expect(codeShellBefore).not.toBeNull();
		expect(codeLineBefore).not.toBeNull();

		// Insert newline at line 0
		caretAt(container, 0, 0);
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();

		const codeShellAfter = container.querySelector('[data-markdown-editor-code-block]');
		const codeLineAfter = container.querySelector('[data-editor-line="3"]');

		// The code shell and interior line elements should be the exact same DOM node instances (reused)
		expect(codeShellAfter).toBe(codeShellBefore);
		expect(codeLineAfter).toBe(codeLineBefore);
		expect(lineTexts(container)).toEqual([
			'',
			'First line',
			'```python',
			'print("hello")',
			'```',
			'Last line'
		]);
	});

	// Opening a note mounts every row, and each Svelte block in a row is a live
	// effect: the count per row, not the markdown parsing, is what a long note's
	// open and edit times scale with. Counted rather than timed, so the check holds
	// on any machine under any load.
	it('keeps each row of a long note to a handful of render blocks', () => {
		const { container } = render(BodyEditor, { props: { body: largeHandbook() } });
		const rows = container.querySelectorAll('[data-editor-line]').length;

		expect(rows).toBe(2118);
		expect(commentAnchors(container) / rows).toBeLessThan(7);
	});

	it('moves every row of a long note down on Enter instead of rebuilding it', async () => {
		const { container } = render(BodyEditor, { props: { body: largeHandbook() } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const before = new Map(
			[...container.querySelectorAll('[data-editor-line]')].map((row) => [
				row.getAttribute('data-line-id'),
				row
			])
		);

		caretAt(container, 0, 0);
		await fireEvent.keyDown(editor, { key: 'Enter' });
		await tick();

		const after = [...container.querySelectorAll('[data-editor-line]')];
		expect(after).toHaveLength(before.size + 1);
		const rebuilt = after.filter(
			(row) =>
				before.has(row.getAttribute('data-line-id')) &&
				before.get(row.getAttribute('data-line-id')) !== row
		);
		expect(rebuilt).toHaveLength(0);
	});
});

describe('BodyEditor task lists', () => {
	it('never offers task actions in a read-only preview', async () => {
		const { container } = render(BodyEditor, { props: { body: '[ ] Oat milk', readOnly: true } });
		showTask(container, 0, 2);
		await tick();

		expect(container.querySelector('[data-focus-group]')).toBeNull();
		expect(container.querySelector('[data-task-level]')).toBeNull();
	});

	function taskList(initial: string) {
		let body = initial;
		const { container, component } = render(BodyEditor, {
			props: {
				get body() {
					return body;
				},
				set body(next: string) {
					body = next;
				}
			}
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const saved = () => {
			component.syncBodyNow();
			return body;
		};
		const press = async (key: string, init: KeyboardEventInit = {}) => {
			await fireEvent.keyDown(editor, { key, ...init });
			await tick();
		};
		return { container, editor, saved, press };
	}

	it('opens an empty task above when Enter is pressed before a task', async () => {
		const list = taskList('[x] Done\n  [ ] Part\n[ ] Next');
		showTask(list.container, 0, 0);
		await list.press('Enter');

		expect(list.saved()).toBe('[ ] \n[x] Done\n  [ ] Part\n[ ] Next');
		expect(selectionLine()).toBe(1);
		expect(focusedRoot(list.container)).toBe('Done');
	});

	it("opens a parent's sub-list with Enter, so its sub-tasks keep their parent", async () => {
		const list = taskList('[ ] Oat milk\n  [ ] Oatly\n[ ] Bread');
		showTask(list.container, 0, 'Oat milk'.length);
		await list.press('Enter');
		await typeText(list.editor, 'Alpro');

		expect(list.saved()).toBe('[ ] Oat milk\n  [ ] Alpro\n  [ ] Oatly\n[ ] Bread');
		expect(focusedRoot(list.container)).toBe('Oat milk');
	});

	it('splits a task without sub-tasks into two tasks', async () => {
		const list = taskList('[ ] Oat milk\n[ ] Bread');
		showTask(list.container, 0, 'Oat'.length);
		await list.press('Enter');

		expect(list.saved()).toBe('[ ] Oat\n[ ]  milk\n[ ] Bread');
		expect(focusedRoot(list.container)).toBe(' milk');
	});

	it('leaves a sub-list below its remaining sub-tasks when Enter is pressed on an empty one', async () => {
		const list = taskList('[ ] Oat milk\n  [ ] Oatly\n  [ ] Alpro\n[ ] Bread');
		showTask(list.container, 1, 'Oatly'.length);
		await list.press('Enter');
		await list.press('Enter');
		await typeText(list.editor, 'Rice');

		expect(list.saved()).toBe('[ ] Oat milk\n  [ ] Oatly\n  [ ] Alpro\n[ ] Rice\n[ ] Bread');
		expect(focusedRoot(list.container)).toBe('Rice');
	});

	it('puts the caret on the row just above when an empty task is removed', async () => {
		const list = taskList('[ ] Oat milk\n  [ ] Oatly\n[ ] ');
		showTask(list.container, 2, 0);
		await list.press('Backspace');

		expect(list.saved()).toBe('[ ] Oat milk\n  [ ] Oatly');
		expect(selectionLine()).toBe(1);
		expect(focusedRoot(list.container)).toBe('Oat milk');
	});

	it('updates the active parent with the caret in the same step as an edit', async () => {
		const list = taskList('[ ] Oat milk\n[ ] Bread');
		showTask(list.container, 1, 'Bread'.length);
		await list.press('Tab');
		// No selectionchange has run yet: the edit itself regrouped the task.
		expect(focusedRoot(list.container)).toBe('Oat milk');

		await list.press('Tab', { shiftKey: true });
		expect(focusedRoot(list.container)).toBe('Bread');
	});

	it('saves text pasted into an empty draft task', async () => {
		const list = taskList('[ ] Parent\n[ ] Next');
		showTask(list.container, 0, 'Parent'.length);
		await list.press('Enter');
		const paste = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', {
			value: { getData: () => 'Pasted' }
		});
		list.editor.dispatchEvent(paste);
		await tick();

		expect(list.saved()).toBe('[ ] Parent\n[ ] Pasted\n[ ] Next');
	});

	it('never saves an empty draft task', async () => {
		const list = taskList('[ ] Parent');
		showTask(list.container, 0, 'Parent'.length);
		await list.press('Enter');

		expect(lineTexts(list.container)).toEqual(['Parent', '']);
		expect(list.saved()).toBe('[ ] Parent');
	});

	it.each(['deleteContentBackward', 'deleteContentForward', 'insertText'])(
		'keeps the completed task when %s replaces the blank line break above it',
		async (type) => {
			const list = taskList('\n[x] Paid');
			showTask(list.container, 1);
			selectBetween(list.container, [1, 0], [0, 0]);
			const text = type === 'insertText' ? 'X' : '';
			input(list.editor, type, text);
			await tick();
			expect(list.saved()).toBe('[x] ' + text + 'Paid');
			expect(caretPoint(list.container)).toBe('0:' + text.length);
		}
	);

	it('undoing the first typing in a draft task restores the caret before Enter', async () => {
		const list = taskList('[ ] a');
		showTask(list.container, 0, 1);
		await list.press('Enter');
		await typeText(list.editor, 'b');
		await list.press('z', { ctrlKey: true });
		expect(list.saved()).toBe('[ ] a');
		expect(caretPoint(list.container)).toBe('0:1');
	});

	it('still records a title edit after Enter opens a draft with the same saved text', async () => {
		const onRestoreTitle = vi.fn();
		const { container, component, rerender } = render(BodyEditor, {
			props: { body: '[ ] a', title: 'Old', onRestoreTitle }
		});
		showTask(container, 0, 1);
		await fireEvent.keyDown(container.querySelector('[data-body-editor]')!, { key: 'Enter' });
		component.noteTitleEdit('Old', { start: 1, end: 2 }, 'insertText');
		await rerender({ title: 'New' });
		expect(component.undo()).toBe(true);
		expect(onRestoreTitle).toHaveBeenCalledWith('Old', { start: 1, end: 2 });
	});

	function beginPress(init: MouseEventInit = {}) {
		const down = new MouseEvent('pointerdown', { bubbles: true, ...init });
		Object.defineProperties(down, { isPrimary: { value: true }, pointerId: { value: 1 } });
		window.dispatchEvent(down);
	}

	it.each([{ button: 2 }, { button: 0, ctrlKey: true }])(
		'does not wait for a pointer release after a context click %j',
		async (init) => {
			const list = taskList('[ ] Parent');
			showTask(list.container, 0, 6);
			await list.press('Enter');
			beginPress(init);
			list.editor.blur();
			await tick();
			expect(lineTexts(list.container)).toEqual(['Parent']);
		}
	);

	it.each(['contextmenu', 'dragend', 'blur'])(
		'settles an interrupted press on %s',
		async (type) => {
			const list = taskList('[ ] Parent');
			showTask(list.container, 0, 6);
			await list.press('Enter');
			beginPress();
			list.editor.blur();
			await tick();
			expect(lineTexts(list.container)).toEqual(['Parent', '']);
			window.dispatchEvent(new Event(type));
			await tick();
			expect(lineTexts(list.container)).toEqual(['Parent']);
		}
	);

	it('defers discarding an empty draft row during a pointer press until after release', async () => {
		const list = taskList('[ ] Parent');
		showTask(list.container, 0, 'Parent'.length);
		await list.press('Enter');
		expect(lineTexts(list.container)).toEqual(['Parent', '']);

		beginPress();
		list.editor.blur();
		await tick();

		// The row stays in flow while the pointer is down, but is omitted from saved text.
		expect(lineTexts(list.container)).toEqual(['Parent', '']);
		expect(list.saved()).toBe('[ ] Parent');

		const unrelated = new Event('pointerup', { bubbles: true });
		Object.defineProperty(unrelated, 'pointerId', { value: 2 });
		window.dispatchEvent(unrelated);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(lineTexts(list.container)).toEqual(['Parent', '']);

		const up = new Event('pointerup', { bubbles: true });
		Object.defineProperty(up, 'pointerId', { value: 1 });
		window.dispatchEvent(up);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await tick();

		expect(lineTexts(list.container)).toEqual(['Parent']);
	});
});

describe('BodyEditor shared undo', () => {
	it('redoes a break typed after a URL as it was typed, without joining across it', async () => {
		const { container } = render(BodyEditor, {
			props: { body: 'https://example.com/long-slug\nmore' }
		});
		const typed = ['https://example.com/long-', 'slug', 'more'];
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();

		caretAt(container, 0, 'https://example.com/long-'.length);
		editor.dispatchEvent(
			new InputEvent('beforeinput', {
				bubbles: true,
				cancelable: true,
				inputType: 'insertParagraph'
			})
		);
		await tick();
		expect(lineTexts(container)).toEqual(typed);

		await fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
		await tick();
		expect(lineTexts(container)).toEqual(['https://example.com/long-slug', 'more']);

		await fireEvent.keyDown(editor, { key: 'Z', ctrlKey: true, shiftKey: true });
		await tick();
		expect(lineTexts(container)).toEqual(typed);
	});

	it('restores the title from the same stack as the body', async () => {
		const restored: string[] = [];
		const { component, rerender } = render(BodyEditor, {
			props: {
				body: 'Hello',
				title: 'Old',
				onRestoreTitle: (title: string) => restored.push(title)
			}
		});
		component.noteTitleEdit('Old', { start: 3, end: 3 }, 'insertText');
		await rerender({ title: 'Older' });

		expect(component.undo()).toBe(true);
		expect(restored).toEqual(['Old']);
	});

	it('falls through to an action when the text stack is empty', () => {
		const undone = vi.fn();
		actionUndo.push({
			message: 'Note archived',
			noteIds: [],
			undo: undone,
			redo: () => {}
		});
		const { container } = render(BodyEditor, { props: { body: 'Hello' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const event = new KeyboardEvent('keydown', {
			key: 'z',
			ctrlKey: true,
			bubbles: true,
			cancelable: true
		});

		editor.dispatchEvent(event);

		expect(undone).toHaveBeenCalledOnce();
		expect(event.defaultPrevented).toBe(true);
	});

	it('undoes a newer action before older text, and redoes in reverse', async () => {
		const order: string[] = [];
		const { component, rerender } = render(BodyEditor, {
			props: {
				body: 'Hello',
				title: 'Old',
				onRestoreTitle: (title: string) => order.push(`title:${title}`)
			}
		});
		component.noteTitleEdit('Old', { start: 3, end: 3 }, 'insertText');
		await rerender({ title: 'New' });
		actionUndo.push({
			message: 'Attachment removed',
			noteIds: [],
			undo: () => order.push('restore attachment'),
			redo: () => order.push('remove attachment')
		});

		component.undo();
		expect(order).toEqual(['restore attachment']);
		component.undo();
		expect(order).toEqual(['restore attachment', 'title:Old']);
		await rerender({ title: 'Old' });

		component.redo();
		expect(order.at(-1)).toBe('title:New');
		await rerender({ title: 'New' });
		component.redo();
		expect(order.at(-1)).toBe('remove attachment');
	});

	it('ends text redo when an action happens after the undo', async () => {
		const restored: string[] = [];
		const { component, rerender } = render(BodyEditor, {
			props: {
				body: 'Hello',
				title: 'Old',
				onRestoreTitle: (title: string) => restored.push(title)
			}
		});
		component.noteTitleEdit('Old', { start: 3, end: 3 }, 'insertText');
		await rerender({ title: 'New' });
		component.undo();
		await rerender({ title: 'Old' });
		actionUndo.push({ message: 'Note archived', noteIds: [], undo() {}, redo() {} });

		expect(component.redo()).toBe(false);
		expect(restored).toEqual(['Old']);
	});

	it('keeps native undo out of the editor when there is nothing to undo', () => {
		const { container } = render(BodyEditor, { props: { body: 'Hello' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const key = new KeyboardEvent('keydown', {
			key: 'z',
			ctrlKey: true,
			bubbles: true,
			cancelable: true
		});
		const input = new InputEvent('beforeinput', {
			bubbles: true,
			cancelable: true,
			inputType: 'historyUndo'
		});

		editor.dispatchEvent(key);
		editor.dispatchEvent(input);

		expect(key.defaultPrevented).toBe(true);
		expect(input.defaultPrevented).toBe(true);
	});

	it('cancels historyUndo when it undoes text', async () => {
		const restored: string[] = [];
		const { component, container, rerender } = render(BodyEditor, {
			props: {
				body: 'Hello',
				title: 'Old',
				onRestoreTitle: (title: string) => restored.push(title)
			}
		});
		component.noteTitleEdit('Old', { start: 0, end: 0 }, 'insertText');
		await rerender({ title: 'New' });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const event = new InputEvent('beforeinput', {
			bubbles: true,
			cancelable: true,
			inputType: 'historyUndo'
		});

		editor.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(true);
		expect(restored).toEqual(['Old']);
	});

	it('leaves a synced or later title untouched when undoing and redoing a body-only edit', async () => {
		const restored: string[] = [];
		const { component, container, rerender } = render(BodyEditor, {
			props: {
				body: 'Milk',
				title: 'Trip',
				onRestoreTitle: (title: string) => restored.push(title)
			}
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 0, 4);
		editor.dispatchEvent(
			new InputEvent('beforeinput', {
				bubbles: true,
				cancelable: true,
				inputType: 'insertText',
				data: '!'
			})
		);
		await tick();
		expect(component.syncBodyNow()).toBe('Milk!');

		// A newer title arrives from sync without changing the body.
		await rerender({ title: 'Summer trip' });

		expect(component.undo()).toBe(true);
		await tick();
		expect(component.syncBodyNow()).toBe('Milk');
		expect(restored).toEqual([]);

		expect(component.redo()).toBe(true);
		await tick();
		expect(component.syncBodyNow()).toBe('Milk!');
		expect(restored).toEqual([]);
	});

	it('restores both title and body for a pasted heading, including without a resolved caret', async () => {
		for (const withCaret of [true, false]) {
			const restored: string[] = [];
			let currentTitle = '';
			const { component, container, rerender, unmount } = render(BodyEditor, {
				props: {
					body: '',
					title: currentTitle,
					transformPaste: (text: string) => {
						if (!text.startsWith('# ')) return null;
						const [heading, ...rest] = text.split('\n');
						currentTitle = heading.slice(2);
						return rest.join('\n');
					},
					onRestoreTitle: (title: string) => {
						currentTitle = title;
						restored.push(title);
					}
				}
			});
			const editor = container.querySelector('[data-body-editor]') as HTMLElement;
			if (withCaret) {
				editor.focus();
				caretAt(container, 0, 0);
			} else {
				window.getSelection()?.removeAllRanges();
			}
			const paste = new Event('paste', { bubbles: true, cancelable: true });
			Object.defineProperty(paste, 'clipboardData', {
				value: { getData: () => '# Trip\nPacking list' }
			});
			editor.dispatchEvent(paste);
			await rerender({ title: currentTitle });
			await tick();
			expect(currentTitle).toBe('Trip');
			expect(component.syncBodyNow()).toBe('Packing list');

			expect(component.undo()).toBe(true);
			await rerender({ title: currentTitle });
			await tick();
			expect(restored).toEqual(['']);
			expect(component.syncBodyNow()).toBe('');

			expect(component.redo()).toBe(true);
			await rerender({ title: currentTitle });
			await tick();
			expect(restored).toEqual(['', 'Trip']);
			expect(component.syncBodyNow()).toBe('Packing list');
			unmount();
		}
	});

	it('keeps title origin on redo of a title-only edit even when undone from the body', async () => {
		const calls: { title: string; selection: { start: number; end: number } | null }[] = [];
		const { component, container, rerender } = render(BodyEditor, {
			props: {
				body: 'Hello',
				title: 'Old',
				onRestoreTitle: (title: string, selection: { start: number; end: number } | null) =>
					calls.push({ title, selection })
			}
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		component.noteTitleEdit('Old', { start: 0, end: 0 }, 'insertText');
		await rerender({ title: 'New' });
		editor.focus();

		expect(component.undo()).toBe(true);
		await rerender({ title: 'Old' });
		await tick();
		expect(component.redo()).toBe(true);
		await tick();

		expect(calls).toEqual([
			{ title: 'Old', selection: { start: 0, end: 0 } },
			{ title: 'New', selection: { start: 3, end: 3 } }
		]);
	});

	it('keeps a reversed selection on the same text across a synced insertion above', () => {
		const { component, container } = render(BodyEditor, {
			props: { body: 'Shopping\nMilk\nTea' }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		selectBetween(container, [1, 4], [1, 0]);

		expect(component.adoptBody('Saturday\nShopping\nMilk\nTea')).toBe(true);

		const selection = window.getSelection()!;
		expect(selection.toString()).toBe('Milk');
		expect(selectionLine()).toBe(2);
		expect(selection.anchorOffset).toBe(4);
		expect(selection.focusOffset).toBe(0);
	});

	it('holds the text in view still when a synced change adds rows above it', async () => {
		const rows = Array.from({ length: 200 }, (_, index) => `row ${index}`);
		const scroller = document.createElement('div');
		scroller.className = 'scrollable';
		document.body.append(scroller);
		const { component, container } = render(BodyEditor, {
			target: scroller,
			props: { body: rows.join('\n') }
		});
		// Rows of 20px in a 400px window onto the note, and what a chunk above them took up late.
		let late = 0;
		vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
			this: Element
		) {
			if (this === scroller) return new DOMRect(0, 0, 300, 400);
			const drawn = [...this.querySelectorAll('[data-editor-line]')];
			const index = (row?: Element) => Number(row?.getAttribute('data-editor-line') ?? 0);
			const first = this.closest('[data-editor-line]') ?? drawn[0];
			const last = this.closest('[data-editor-line]') ?? drawn.at(-1);
			const top = index(first) * 20 + late - scroller.scrollTop;
			return new DOMRect(0, top, 300, (index(last) - index(first) + 1) * 20);
		});
		Object.defineProperties(scroller, {
			clientHeight: { get: () => 400 },
			scrollHeight: { get: () => scroller.querySelectorAll('[data-editor-line]').length * 20 }
		});
		const added = (count: number) => Array.from({ length: count }, (_, index) => `new ${index}`);
		try {
			// Reading, with nothing focused: the first row in view stays the first.
			scroller.scrollTop = 1000;
			expect(component.adoptBody([...added(10), ...rows].join('\n'))).toBe(true);
			expect(scroller.scrollTop).toBe(1200);
			// The browser gives an offscreen chunk its height only once it draws it: the note
			// keeps room to scroll until then, and the row is put back after it.
			const body = container.querySelector('[data-body-editor]') as HTMLElement;
			expect(body.style.minHeight).toBe('1600px');
			late = 60;
			for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
			expect(scroller.scrollTop).toBe(1260);
			expect(body.style.minHeight).toBe('');
			late = 0;

			// At the top of the note, what is added there is to be seen.
			scroller.scrollTop = 0;
			component.adoptBody(rows.join('\n'));
			component.adoptBody([...added(10), ...rows].join('\n'));
			expect(scroller.scrollTop).toBe(0);

			// Typing: the caret's row stays where it is.
			component.adoptBody(rows.join('\n'));
			(container.querySelector('[data-body-editor]') as HTMLElement).focus();
			caretAt(container, 60, 2);
			scroller.scrollTop = 1000;
			component.adoptBody(['row 0', ...added(25), ...rows.slice(1), 'end'].join('\n'));
			expect(selectionLine()).toBe(85);
			expect(scroller.scrollTop).toBe(1500);
			for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);

			// A note that does not scroll gets no room to: its title would scroll away and back.
			scroller.scrollTop = 0;
			component.adoptBody('one\ntwo\nthree');
			for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
			caretAt(container, 2, 0);
			component.adoptBody('zero\none\ntwo\nthree');
			expect(selectionLine()).toBe(3);
			expect(body.style.minHeight).toBe('');
		} finally {
			vi.mocked(Element.prototype.getBoundingClientRect).mockRestore();
			scroller.remove();
		}
	});

	it('closes an unclosed fence when leaving below it with ArrowDown', async () => {
		const { component, container } = render(BodyEditor, { props: { body: '```js\ncode' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 1, 4);
		await fireEvent.keyDown(editor, { key: 'ArrowDown' });
		await tick();

		expect(component.syncBodyNow()).toBe('```js\ncode\n```\n');
	});
});

describe('BodyEditor find and replace', () => {
	function findCount(container: HTMLElement): string | null | undefined {
		return container.querySelector('[data-editor-find-count]')?.textContent;
	}

	async function openFind(editor: HTMLElement, init: KeyboardEventInit = {}) {
		await fireEvent.keyDown(editor, { key: 'f', code: 'KeyF', ctrlKey: true, ...init });
		await tick();
	}

	it('opens with Ctrl+F, seeded from the selection, and counts the matches', async () => {
		const { container } = render(BodyEditor, { props: { body: 'Tea and tea\nmore TEA' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const first = container.querySelector('[data-line-text]')!;
		select(first, 0, first, 3);

		await openFind(editor);

		const query = container.querySelector('[data-editor-find-query]') as HTMLInputElement;
		expect(query.value).toBe('Tea');
		expect(document.activeElement).toBe(query);
		expect(findCount(container)).toBe('1 of 3');
	});

	it('steps through matches with Enter and Shift+Enter, wrapping at the ends', async () => {
		const { container } = render(BodyEditor, { props: { body: 'a x\nx b x' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 0);
		await openFind(editor);
		const query = container.querySelector('[data-editor-find-query]') as HTMLInputElement;
		await fireEvent.input(query, { target: { value: 'x' } });
		expect(findCount(container)).toBe('1 of 3');

		await fireEvent.keyDown(query, { key: 'Enter' });
		expect(findCount(container)).toBe('2 of 3');
		await fireEvent.keyDown(query, { key: 'Enter' });
		await fireEvent.keyDown(query, { key: 'Enter' });
		expect(findCount(container)).toBe('1 of 3');
		await fireEvent.keyDown(query, { key: 'Enter', shiftKey: true });
		expect(findCount(container)).toBe('3 of 3');
	});

	it('closes on Escape without closing the note, selecting the current match', async () => {
		const { container } = render(BodyEditor, { props: { body: 'one two two' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 5);
		await openFind(editor);
		const query = container.querySelector('[data-editor-find-query]') as HTMLInputElement;
		await fireEvent.input(query, { target: { value: 'two' } });
		const outside = vi.fn();
		document.addEventListener('keydown', outside);

		await fireEvent.keyDown(query, { key: 'Escape' });
		await tick();
		document.removeEventListener('keydown', outside);

		expect(outside).not.toHaveBeenCalled();
		expect(container.querySelector('[data-editor-find]')).toBeNull();
		expect(document.activeElement).toBe(editor);
		expect(window.getSelection()?.toString()).toBe('two');
		expect(rawCaretText(container.querySelector('[data-line-text]')!)).toBe('one two ');
	});

	it('keeps focus in the bar when a click replaces the last match', async () => {
		const { container } = render(BodyEditor, { props: { body: 'cat cat' } });
		await openFind(container.querySelector('[data-body-editor]') as HTMLElement, {
			code: 'KeyH',
			key: 'h'
		});
		await fireEvent.input(container.querySelector('[data-editor-find-query]')!, {
			target: { value: 'cat' }
		});
		const button = container.querySelector<HTMLButtonElement>('button[aria-label="Replace all"]')!;
		button.focus();
		await fireEvent.click(button);
		await tick();
		expect(button.disabled).toBe(true);
		expect(document.activeElement).toBe(container.querySelector('[data-editor-find-replacement]'));
	});

	it('leaves focus in the Find field when a tap that takes none replaces the last match', async () => {
		const { container } = render(BodyEditor, { props: { body: 'cat' } });
		await openFind(container.querySelector('[data-body-editor]') as HTMLElement, {
			code: 'KeyH',
			key: 'h'
		});
		const query = container.querySelector<HTMLInputElement>('[data-editor-find-query]')!;
		await fireEvent.input(query, { target: { value: 'cat' } });
		query.focus();
		await fireEvent.click(container.querySelector('button[aria-label="Replace all"]')!);
		await tick();
		expect(document.activeElement).toBe(query);
	});

	it('steps through matches without drawing them all again', async () => {
		class FakeHighlight extends Set<Range> {
			constructor(...ranges: Range[]) {
				super(ranges);
			}
		}
		const highlights = new Map<string, FakeHighlight>();
		vi.stubGlobal('Highlight', FakeHighlight);
		vi.stubGlobal('CSS', { highlights });
		const { container, unmount } = render(BodyEditor, { props: { body: 'a b a b a' } });
		await openFind(container.querySelector('[data-body-editor]') as HTMLElement);
		const query = container.querySelector('[data-editor-find-query]') as HTMLInputElement;
		await fireEvent.input(query, { target: { value: 'a' } });
		const matches = highlights.get('note-find-match')!;
		const starts = (name: string) =>
			[...highlights.get(name)!].map((range) => range.startOffset).sort();
		expect(starts('note-find-current')).toEqual([0]);
		expect(starts('note-find-match')).toEqual([4, 8]);

		await fireEvent.keyDown(query, { key: 'Enter' });
		expect(highlights.get('note-find-match')).toBe(matches);
		expect(starts('note-find-current')).toEqual([4]);
		expect(starts('note-find-match')).toEqual([0, 8]);

		await fireEvent.input(query, { target: { value: 'b' } });
		expect(starts('note-find-current')).toEqual([6]);
		expect(starts('note-find-match')).toEqual([2]);
		unmount();
		expect(highlights.size).toBe(0);
	});

	it('does not replace a photo name even when it also occurs in the body', async () => {
		const marker = '![beach.jpg](photo:photo)';
		const { container, component } = render(BodyEditor, { props: { body: marker + '\nbeach' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		await openFind(editor, { code: 'KeyH', key: 'h' });
		await fireEvent.input(container.querySelector('[data-editor-find-query]')!, {
			target: { value: 'beach' }
		});
		expect(findCount(container)).toBe('1 of 1');
		const replacement = container.querySelector('[data-editor-find-replacement]')!;
		await fireEvent.input(replacement, { target: { value: ']' } });
		await fireEvent.keyDown(replacement, { key: 'Enter', ctrlKey: true, altKey: true });
		expect(component.syncBodyNow()).toBe(marker + '\n]');
	});

	it('matches case when toggled', async () => {
		const { container } = render(BodyEditor, { props: { body: 'Tea tea' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		await openFind(editor);
		const query = container.querySelector('[data-editor-find-query]') as HTMLInputElement;
		await fireEvent.input(query, { target: { value: 'tea' } });
		expect(findCount(container)).toBe('1 of 2');

		await fireEvent.click(container.querySelector('[aria-label="Match case"]')!);
		expect(findCount(container)).toBe('1 of 1');
	});

	it('replaces one match at a time and then every match, each as one undo step', async () => {
		const { container } = render(BodyEditor, { props: { body: 'tea, tea\n[ ] buy tea' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 0);
		await openFind(editor, { code: 'KeyH', key: 'h' });
		const query = container.querySelector('[data-editor-find-query]') as HTMLInputElement;
		await fireEvent.input(query, { target: { value: 'tea' } });
		const replacement = container.querySelector(
			'[data-editor-find-replacement]'
		) as HTMLInputElement;
		await fireEvent.input(replacement, { target: { value: 'coffee' } });

		await fireEvent.keyDown(replacement, { key: 'Enter' });
		expect(lineTexts(container)).toEqual(['coffee, tea', 'buy tea']);
		expect(findCount(container)).toBe('1 of 2');

		await fireEvent.keyDown(replacement, { key: 'Enter', ctrlKey: true, altKey: true });
		expect(lineTexts(container)).toEqual(['coffee, coffee', 'buy coffee']);
		expect(findCount(container)).toBe('No results');

		await fireEvent.keyDown(editor, { key: 'z', ctrlKey: true });
		await tick();
		expect(lineTexts(container)).toEqual(['coffee, tea', 'buy tea']);
	});

	it('leaves the browser its own find when the editor is not focused', async () => {
		const { container } = render(BodyEditor, { props: { body: 'text' } });
		const event = new KeyboardEvent('keydown', {
			key: 'f',
			code: 'KeyF',
			ctrlKey: true,
			bubbles: true,
			cancelable: true
		});
		document.body.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(false);
		expect(container.querySelector('[data-editor-find]')).toBeNull();
	});

	it('counts drawn fence text and skips hidden table pipes and delimiter', async () => {
		const body = ['js - a', '```js', 'let js;', '```', '| a | b |', '| - | - |'].join('\n');
		const { container } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		caretAt(container, 0, 0);
		await openFind(editor);
		const query = container.querySelector('[data-editor-find-query]') as HTMLInputElement;

		await fireEvent.input(query, { target: { value: 'js' } });
		expect(findCount(container)).toBe('1 of 3');
		await fireEvent.input(query, { target: { value: '-' } });
		expect(findCount(container)).toBe('1 of 1');
		await fireEvent.input(query, { target: { value: 'a' } });
		expect(findCount(container)).toBe('1 of 2');
		await fireEvent.input(query, { target: { value: '|' } });
		expect(findCount(container)).toBe('No results');
	});
});

describe('BodyEditor multiple cursors', () => {
	function renderBody(body: string) {
		const { container } = render(BodyEditor, { props: { body } });
		return { container, editor: container.querySelector('[data-body-editor]') as HTMLElement };
	}

	async function press(editor: HTMLElement, init: KeyboardEventInit) {
		const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
		editor.dispatchEvent(event);
		await tick();
		return event;
	}

	const addNext = { key: 'd', code: 'KeyD', ctrlKey: true };
	const selectAll = { key: 'L', code: 'KeyL', ctrlKey: true, shiftKey: true };

	it('selects the word at the caret, then adds each next whole-word match', async () => {
		const { container, editor } = renderBody('cat and cat\ncategory cat');
		caretAt(container, 0, 1);

		expect((await press(editor, addNext)).defaultPrevented).toBe(true);
		expect(window.getSelection()?.toString()).toBe('cat');
		await press(editor, addNext);
		await press(editor, addNext);
		await press(editor, addNext);
		await typeText(editor, 'dog');

		expect(lineTexts(container)).toEqual(['dog and dog', 'category dog']);
	});

	it('deletes backward at every cursor', async () => {
		const { container, editor } = renderBody('ab ab\nab');
		caretAt(container, 0, 0);
		await press(editor, selectAll);
		await typeText(editor, 'xy');
		expect(lineTexts(container)).toEqual(['xy xy', 'xy']);

		input(editor, 'deleteContentBackward');
		await tick();
		expect(lineTexts(container)).toEqual(['x x', 'x']);
	});

	it('deletes forward at every cursor, first the selections and then a character', async () => {
		const { container, editor } = renderBody('xab xab\nxab');
		const first = container.querySelector('[data-line-text]')!;
		select(first, 0, first, 1);
		await press(editor, selectAll);

		input(editor, 'deleteContentForward');
		await tick();
		expect(lineTexts(container)).toEqual(['ab ab', 'ab']);

		input(editor, 'deleteContentForward');
		await tick();
		expect(lineTexts(container)).toEqual(['b b', 'b']);
	});

	it('pastes a single line at every cursor', async () => {
		const { container, editor } = renderBody('a b a');
		caretAt(container, 0, 0);
		await press(editor, selectAll);
		const paste = new Event('paste', { bubbles: true, cancelable: true });
		Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'zz' } });
		editor.dispatchEvent(paste);
		await tick();

		expect(lineTexts(container)).toEqual(['zz b zz']);
	});

	it('ends the extra cursors on Escape without closing the note', async () => {
		const { container, editor } = renderBody('one one');
		caretAt(container, 0, 0);
		await press(editor, selectAll);
		const outside = vi.fn();
		document.addEventListener('keydown', outside);

		await press(editor, { key: 'Escape' });
		document.removeEventListener('keydown', outside);
		await typeText(editor, 'two');

		expect(outside).not.toHaveBeenCalled();
		expect(lineTexts(container)).toEqual(['two one']);
	});

	it('redraws the extra carets when the cursors change, and only moves them on a scroll', async () => {
		const { container, editor } = renderBody('cat cat cat');
		caretAt(container, 0, 0);
		await press(editor, addNext);
		await press(editor, addNext);
		const carets = () => [...container.querySelectorAll('[data-extra-cursors] > span')];
		const before = carets();
		expect(before).toHaveLength(1);
		expect(before[0].className).toBe(multiCursorStyles.caret);

		// A scroll repaints the geometry but keeps the caret, so its blink keeps phase.
		document.dispatchEvent(new Event('scroll', { bubbles: true }));
		await tick();
		expect(carets()[0]).toBe(before[0]);

		await typeText(editor, 's');

		const after = carets();
		expect(after).toHaveLength(1);
		expect(after[0]).not.toBe(before[0]);
		// The container carries the shared look: caret colour and the one selection fill.
		expect(editor.className.split(' ')).toEqual(
			expect.arrayContaining(multiCursorStyles.look.split(' '))
		);
	});

	it('ends the extra cursors on Enter and edits only at the caret', async () => {
		const { container, editor } = renderBody('one one');
		caretAt(container, 0, 0);
		await press(editor, selectAll);
		await typeText(editor, '1');

		await press(editor, { key: 'Enter' });
		await typeText(editor, 'x');

		expect(lineTexts(container)).toEqual(['1', 'x 1']);
	});

	it('undoes a typed run at every cursor in one step and keeps one cursor', async () => {
		const { container, editor } = renderBody('cat cat');
		caretAt(container, 0, 0);
		await press(editor, selectAll);
		await typeText(editor, 'dog');

		await press(editor, { key: 'z', ctrlKey: true });
		expect(lineTexts(container)).toEqual(['cat cat']);
		await typeText(editor, 'x');
		expect(lineTexts(container)).toHaveLength(1);
		expect(lineTexts(container)[0].match(/x/g)).toHaveLength(1);
	});

	it('places no cursor in a hidden table delimiter', async () => {
		const { container, editor } = renderBody('a - b\n| a | b |\n| - | - |\n| c | d |');
		selectBetween(container, [0, 2], [0, 3]);

		await press(editor, selectAll);
		input(editor, 'deleteContentBackward');
		await tick();

		expect(lineTexts(container)).toEqual(['a  b', '| a | b |', '| - | - |', '| c | d |']);
	});

	it('includes drawn code fence language text when adding the next match', async () => {
		const { container, editor } = renderBody('js\n```js\nlet js;\n```');
		selectBetween(container, [0, 0], [0, 2]);

		await press(editor, addNext);
		await press(editor, addNext);
		await typeText(editor, 'ts');

		expect(lineTexts(container)).toEqual(['ts', '```ts', 'let ts;', '```']);
	});
});

describe('BodyEditor placeholder', () => {
	const hint = 'Take a note';
	const hints = (container: HTMLElement) =>
		[...container.querySelectorAll('[data-line-text]')].map((line) =>
			line.getAttribute('data-placeholder')
		);

	it('hints on the only line of an empty body and names it for assistive technology', () => {
		const { container } = render(BodyEditor, { props: { body: '', placeholder: hint } });

		expect(hints(container)).toEqual([hint]);
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		expect(editor.getAttribute('aria-placeholder')).toBe(hint);
	});

	it('keeps empty tasks and blank lines free of placeholder text', () => {
		const { container } = render(BodyEditor, {
			props: { body: 'Groceries\n\n[ ] ', placeholder: hint }
		});

		expect(hints(container)).toEqual([null, null, null]);
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		expect(editor.hasAttribute('aria-placeholder')).toBe(false);
	});

	it.each(['- ', '[ ] '])('keeps the body hint off a lone %j row', (body) => {
		const { container } = render(BodyEditor, { props: { body, placeholder: hint } });

		expect(hints(container)).not.toContain(hint);
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		expect(editor.hasAttribute('aria-placeholder')).toBe(false);
	});

	it('marks only the row an IME composes in', async () => {
		const { container } = render(BodyEditor, {
			props: { body: '[ ] milk\n[ ] \n[ ] eggs', placeholder: hint }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const rows = () => [...container.querySelectorAll('[data-line-text]')];
		caretAt(container, 0, 4);

		await fireEvent.compositionStart(editor);
		expect(rows().map((row) => row.hasAttribute('data-composing'))).toEqual([true, false, false]);
		expect(rows()[1].getAttribute('data-placeholder')).toBeNull();

		await fireEvent.compositionEnd(editor);
		expect(rows().some((row) => row.hasAttribute('data-composing'))).toBe(false);
	});
});

describe('BodyEditor photo markers', () => {
	function mount(body: string, extra: Record<string, unknown> = {}) {
		const view = render(BodyEditor, { props: { body, ...extra } });
		(view.container.querySelector('[data-body-editor]') as HTMLElement).focus();
		return view;
	}

	it('inserts markers after the caret row and leaves the caret on a blank row below', async () => {
		const { container, component } = mount('Sunscreen\nThe cove:\nParking');
		caretAt(container, 1, 4);

		await component.insertLines(['![a](photo:1)', '![b](photo:2)'], component.caretPoint());

		expect(lineTexts(container)).toEqual([
			'Sunscreen',
			'The cove:',
			'![a](photo:1)',
			'![b](photo:2)',
			'',
			'Parking'
		]);
		expect(selectionLine()).toBe(4);
	});

	it('takes over a blank caret row and reuses a blank row that follows', async () => {
		const { container, component } = mount('Sunscreen\n\nParking');
		caretAt(container, 1, 0);

		await component.insertLines(['![a](photo:1)'], component.caretPoint());

		expect(lineTexts(container)).toEqual(['Sunscreen', '![a](photo:1)', '', 'Parking']);
		expect(selectionLine()).toBe(2);
	});

	it('inserts before a row when the caret is at its start', async () => {
		const { container, component } = mount('Sunscreen\nParking');
		caretAt(container, 1, 0);

		await component.insertLines(['![a](photo:1)'], component.caretPoint());

		expect(lineTexts(container)).toEqual(['Sunscreen', '![a](photo:1)', '', 'Parking']);
	});

	it('appends after the last row without a point, and undo takes it back', async () => {
		const { container, component } = mount('Sunscreen');

		await component.insertLines(['![a](photo:1)'], null);
		expect(lineTexts(container)).toEqual(['Sunscreen', '![a](photo:1)', '']);

		expect(component.undo()).toBe(true);
		await vi.waitFor(() => expect(lineTexts(container)).toEqual(['Sunscreen']));
	});

	it('keeps a marker out of a code block the caret is in', async () => {
		const { container, component } = mount('```\ncode\n```\nAfter');
		caretAt(container, 1, 2);

		await component.insertLines(['![a](photo:1)'], component.caretPoint());

		expect(lineTexts(container)).toEqual(['```', 'code', '```', '![a](photo:1)', '', 'After']);
	});

	describe('a paste that comes late', () => {
		const text = 'Sand\n![a](photo:1)\n[ ] Towel';

		it('goes in as any paste while nothing was written or selected since', () => {
			const { container, component } = mount('Milk\nBread');
			caretAt(container, 0, 4);
			component.holdPaste()(text);
			expect(lineTexts(container)).toEqual(['MilkSand', '![a](photo:1)', 'Towel', 'Bread']);
			expect(selectionLine()).toBe(2);
		});

		it('gets rows of its own below what was typed on in its row, with the caret left there', async () => {
			const { container, component } = mount('Milk\nBread');
			caretAt(container, 0, 4);
			const land = component.holdPaste();
			component.insertTextAtCaret(' and eggs');
			expect(land(text)).toBe(true);
			expect(component.syncBodyNow()).toBe('Milk and eggs\nSand\n![a](photo:1)\n[ ] Towel\nBread');
			expect(component.caretPoint()).toEqual({ line: 0, offset: 'Milk and eggs'.length });

			// One step of its own: what was typed meanwhile stays.
			expect(component.undo()).toBe(true);
			await vi.waitFor(() => expect(lineTexts(container)).toEqual(['Milk and eggs', 'Bread']));
		});

		it('keeps its place, and the caret, when rows came and went above it', () => {
			const { container, component } = mount('Milk\n\nBread');
			caretAt(container, 1, 0);
			const land = component.holdPaste();
			caretAt(container, 0, 0);
			component.insertTextAtCaret('Eggs\n');
			caretAt(container, 3, 2);
			expect(land(text)).toBe(true);
			expect(lineTexts(container)).toEqual([
				'Eggs',
				'Milk',
				'Sand',
				'![a](photo:1)',
				'Towel',
				'Bread'
			]);
			expect(component.caretPoint()).toEqual({ line: 5, offset: 2 });
		});

		it('keeps the caret in a long note, where the rows it adds redraw that row', () => {
			const rows = Array.from({ length: 80 }, (_, index) => `Row ${index}`);
			const { container, component } = mount(rows.join('\n'));
			caretAt(container, 0, 5);
			const land = component.holdPaste();
			caretAt(container, 63, 3);
			expect(land(text)).toBe(true);
			expect(lineTexts(container)[66]).toBe('Row 63');
			expect(component.caretPoint()).toEqual({ line: 66, offset: 3 });
		});

		it('goes back to where it was pasted when undone from another field', async () => {
			const { container, component } = mount('Milk\nBread\nEggs');
			caretAt(container, 0, 4);
			const land = component.holdPaste();
			const title = document.body.appendChild(document.createElement('textarea'));
			title.focus();
			window.getSelection()!.removeAllRanges();
			expect(land(text)).toBe(true);
			expect(document.activeElement).toBe(title);

			component.undo();
			await vi.waitFor(() => expect(component.caretPoint()).toEqual({ line: 0, offset: 4 }));
			expect(lineTexts(container)).toEqual(['Milk', 'Bread', 'Eggs']);
			title.remove();
		});

		it('is refused by an editor that is gone', () => {
			const { component, unmount } = mount('Milk');
			const land = component.holdPaste();
			unmount();
			expect(land(text)).toBe(false);
		});
	});

	it('opens the photo from its chip, unless the photo is gone', async () => {
		const opened: string[] = [];
		const { container } = mount('![a](photo:1)\n![b](photo:2)', {
			onOpenPhoto: (id: string) => opened.push(id),
			hasPhoto: (id: string) => id === '1'
		});

		const chips = container.querySelectorAll<HTMLElement>('[data-photo]');
		expect([...chips].map((chip) => chip.textContent)).toEqual(['a', 'b']);
		expect(chips[1].className).toContain('markdown-token-photo-missing');
		await fireEvent.click(chips[0]);
		await fireEvent.click(chips[1]);

		expect(opened).toEqual(['1']);
	});
});

describe('BodyEditor syntax highlighting', () => {
	it('highlights python blocks after the grammar loads and keeps unlabelled blocks on fallback', async () => {
		const source = [
			'```python',
			'def pls():',
			'    return 1',
			'```',
			'',
			'```',
			'def plain():',
			'    return 1',
			'```'
		].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		const blocks = container.querySelectorAll('[data-markdown-editor-code-block]');
		expect(blocks).toHaveLength(2);
		const [pyBlock, plainBlock] = blocks;

		await vi.waitFor(() => {
			expect(
				[...pyBlock.querySelectorAll('.markdown-code-token-keyword')].map((el) => el.textContent)
			).toEqual(['def', 'return']);
		});

		expect(pyBlock.querySelector('.markdown-code-token-title')?.textContent).toBe('pls');
		expect(pyBlock.querySelector('.markdown-code-token-number')?.textContent).toBe('1');
		expect(plainBlock.querySelector('.markdown-code-token-keyword')).toBeNull();
		expect(plainBlock.querySelector('.markdown-code-token-number')).toBeNull();
		expect(lineTexts(container)).toEqual(source.split('\n'));
	});

	it('highlights unclosed fenced code blocks across multiple rows', async () => {
		const source = ['```python', '"""doc', 'line"""', 'def open_fn():', '    return 7'].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });

		await vi.waitFor(() => {
			expect(
				[...container.querySelectorAll('.markdown-code-token-keyword')].map((el) => el.textContent)
			).toEqual(['def', 'return']);
		});
		expect(
			[...container.querySelectorAll('.markdown-code-token-string')].map((el) => el.textContent)
		).toEqual(['"""doc', 'line"""']);
	});

	it('keeps the caret in place when a grammar finishes loading asynchronously', async () => {
		const source = ['```swift', 'func greet() -> Int {', '    return 42', '}', '```'].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 2, 13);
		expect(caretPoint(container)).toBe('2:13');

		await vi.waitFor(() => {
			expect(container.querySelector('.markdown-code-token-keyword')?.textContent).toBe('func');
		});

		expect(caretPoint(container)).toBe('2:13');
		expect(lineTexts(container)).toEqual(source.split('\n'));
	});

	it('defers syntax re-rendering while an IME composition is active', async () => {
		const source = ['```lua', 'local x = 1', '```'].join('\n');
		const { container } = render(BodyEditor, { props: { body: source } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 1, 11);

		await fireEvent.compositionStart(editor);
		// Let the async lua grammar import settle while composing.
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(container.querySelector('.markdown-code-token-keyword')).toBeNull();

		await fireEvent.compositionEnd(editor);
		await vi.waitFor(() => {
			expect(container.querySelector('.markdown-code-token-keyword')?.textContent).toBe('local');
		});
		expect(container.querySelector('.markdown-code-token-number')?.textContent).toBe('1');
	});
});

describe('BodyEditor click between two rows', () => {
	afterEach(() => {
		delete (document as Partial<Document>).caretPositionFromPoint;
	});

	// A row is 24px high here, with 2px above and below its 20px of text.
	it.each([
		['above the letters, where the browser goes to the start', 0, 199, 5],
		['below the letters, where the browser goes to the end', 11, 221, 5],
		['beside the letters', 11, 210, 11]
	])('%s', async (_, placed, clientY, expected) => {
		const { container } = render(BodyEditor, { props: { body: 'first line\nsecond line' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		const row = container.querySelector('[data-editor-line="1"]') as HTMLElement;
		row.getBoundingClientRect = () => new DOMRect(0, 198, 300, 24);
		editor.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
		const letters = row.querySelector('[data-line-text]')!.firstChild!;
		// Only a point at the height of the text finds the letter under it.
		document.caretPositionFromPoint = (x, y) =>
			({
				offsetNode: document.createTreeWalker(letters, NodeFilter.SHOW_TEXT).nextNode() ?? letters,
				offset: y >= 200 && y <= 220 ? Math.round(x / 8) : 0
			}) as unknown as CaretPosition;
		editor.focus();
		caretAt(container, 1, placed);

		await fireEvent.click(row, { clientX: expected * 8, clientY, detail: 1 });

		expect(caretPoint(container)).toBe(`1:${expected}`);
	});
});

describe('BodyEditor caret after a popup', () => {
	/** A popup whose search field takes the focus and the selection, then hands focus back. */
	async function throughPopup(editor: HTMLElement) {
		const search = document.createElement('input');
		document.body.append(search);
		search.focus();
		window.getSelection()?.removeAllRanges();
		await tick();
		search.remove();
		editor.focus();
	}

	it('goes back to where the writer left it', async () => {
		const { container } = render(BodyEditor, { props: { body: 'first row\nhello world' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 1, 5);
		document.dispatchEvent(new Event('selectionchange'));

		await throughPopup(editor);

		expect(caretPoint(container)).toBe('1:5');
	});

	it('goes back there while a press beside the popup is still held', async () => {
		const { container } = render(BodyEditor, { props: { body: 'first row\nhello world' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 1, 5);
		document.dispatchEvent(new Event('selectionchange'));

		await fireEvent.pointerDown(document.body, { pointerId: 1, isPrimary: true, button: 0 });
		await throughPopup(editor);

		expect(caretPoint(container)).toBe('1:5');
	});

	/** A body with the caret at `line:offset`, left for a popup. `change` runs while it is open. */
	async function backAfter(body: string, at: RowOffset, change: (view: Mounted) => unknown) {
		const { container, component } = render(BodyEditor, { props: { body } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, ...at);
		document.dispatchEvent(new Event('selectionchange'));
		await change({ container, component, editor });
		return { container, component, editor };
	}
	type Mounted = {
		container: HTMLElement;
		editor: HTMLElement;
		component: { adoptBody(text: string): boolean; syncBodyNow(): string };
	};

	it('goes back to the row above an empty new task that went away', async () => {
		const { container, component, editor } = await backAfter(
			'[ ] milk\n[ ] x\nend',
			[1, 1],
			async ({ editor }) => {
				await fireEvent.keyDown(editor, { key: 'Enter' });
				document.dispatchEvent(new Event('selectionchange'));
				await throughPopup(editor);
			}
		);
		expect(lineTexts(container)).toEqual(['milk', 'x', 'end']);
		expect(caretPoint(container)).toBe('1:1');
		await typeText(editor, 'X');
		expect(component.syncBodyNow()).toBe('[ ] milk\n[ ] xX\nend');
	});

	it('goes back to its table cell once the table is formatted', async () => {
		const { component, editor } = await backAfter(
			'| a | b |\n| --- | --- |\n| long text | c |',
			[0, 6],
			async ({ editor }) => {
				await typeText(editor, 'Q');
				document.dispatchEvent(new Event('selectionchange'));
				await throughPopup(editor);
			}
		);
		expect(component.syncBodyNow().split('\n')[0]).toBe('| a         | Qb |');
		await typeText(editor, 'Z');
		expect(component.syncBodyNow().split('\n')[0]).toBe('| a         | QZb |');
	});

	it('goes back to its own text after a sync added rows above it', async () => {
		const { container } = await backAfter('one\ntwo\nthree', [1, 3], async (view) => {
			view.editor.blur();
			expect(view.component.adoptBody('new first\nadded\none\ntwo\nthree')).toBe(true);
			await throughPopup(view.editor);
		});
		expect(caretPoint(container)).toBe('3:3');
	});

	it('goes below photos that were added meanwhile', async () => {
		const { container, component } = render(BodyEditor, { props: { body: 'one\n' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 1, 0);
		document.dispatchEvent(new Event('selectionchange'));
		editor.blur();
		await component.insertLines(['![p](photo:1)'], { line: 1, offset: 0 }, { focus: false });
		await throughPopup(editor);
		expect(caretPoint(container)).toBe('2:0');
	});

	it('puts a selection back in a note that is only read', async () => {
		const { container } = render(BodyEditor, {
			props: { body: 'first row\nhello world', readOnly: true }
		});
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		selectBetween(container, [1, 0], [1, 5]);
		document.dispatchEvent(new Event('selectionchange'));
		await throughPopup(editor);
		expect(window.getSelection()!.toString()).toBe('hello');
	});

	it('is left to a press that focuses the body', async () => {
		const { container } = render(BodyEditor, { props: { body: 'first row\nhello world' } });
		const editor = container.querySelector('[data-body-editor]') as HTMLElement;
		editor.focus();
		caretAt(container, 1, 5);
		document.dispatchEvent(new Event('selectionchange'));
		editor.blur();

		await fireEvent.pointerDown(editor, { pointerId: 1, isPrimary: true, button: 0 });
		editor.focus();

		expect(caretPoint(container)).not.toBe('1:5');
	});
});
