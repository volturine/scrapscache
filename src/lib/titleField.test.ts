import { afterEach, describe, expect, it, vi } from 'vitest';
import { growWithText, keepOnOneLine, singleLineTitle } from './titleField';

function field(scrollHeight: number): HTMLTextAreaElement {
	const node = document.createElement('textarea');
	lines(node, scrollHeight);
	document.body.append(node);
	return node;
}

function lines(node: HTMLTextAreaElement, scrollHeight: number) {
	Object.defineProperty(node, 'scrollHeight', { configurable: true, value: scrollHeight });
}

afterEach(() => {
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

describe('singleLineTitle', () => {
	it('turns every line break into one space', () => {
		expect(singleLineTitle('Line One\nLine Two\r\nLine Three')).toBe(
			'Line One Line Two Line Three'
		);
	});

	it('leaves a title without a line break alone', () => {
		expect(singleLineTitle('Groceries for the week')).toBe('Groceries for the week');
	});
});

describe('keepOnOneLine', () => {
	function holding(value: string, start: number, end = start): HTMLTextAreaElement {
		const node = document.createElement('textarea');
		document.body.append(node);
		node.value = value;
		node.setSelectionRange(start, end);
		return node;
	}

	it('leaves the caret right after text pasted with a blank line in it', () => {
		const pasted = 'socks\n\nmaps';
		const node = holding(`Trip: ${pasted} today`, 'Trip: '.length + pasted.length);

		expect(keepOnOneLine(node)).toBe('Trip: socks maps today');
		expect(node.value).toBe('Trip: socks maps today');
		expect(node.selectionStart).toBe('Trip: socks maps'.length);
		expect(node.selectionEnd).toBe('Trip: socks maps'.length);
	});

	it('keeps a selection on the text it covered', () => {
		const node = holding('a\n\nb\nc d', 'a\n\nb'.length, 'a\n\nb\nc'.length);

		expect(keepOnOneLine(node)).toBe('a b c d');
		expect(node.value.slice(node.selectionStart, node.selectionEnd)).toBe(' c');
	});

	it('does not touch a field that holds no line break', () => {
		const node = holding('Groceries for the week', 4, 9);
		const write = vi.spyOn(node, 'value', 'set');
		const select = vi.spyOn(node, 'setSelectionRange');

		expect(keepOnOneLine(node)).toBe('Groceries for the week');
		expect(write).not.toHaveBeenCalled();
		expect(select).not.toHaveBeenCalled();
		expect([node.selectionStart, node.selectionEnd]).toEqual([4, 9]);
	});
});

describe('growWithText', () => {
	it('is as tall as its text from the start', () => {
		const node = field(72);
		growWithText(node);
		expect(node.style.height).toBe('72px');
	});

	it('follows the text as it is typed', () => {
		const node = field(72);
		growWithText(node);
		lines(node, 96);
		node.dispatchEvent(new Event('input'));
		expect(node.style.height).toBe('96px');
	});

	it('follows a title set from code', () => {
		const node = field(72);
		const action = growWithText(node, 'Short');
		lines(node, 48);
		action.update();
		expect(node.style.height).toBe('48px');
	});

	it('follows the window, whose width decides where the text wraps', () => {
		const node = field(72);
		growWithText(node);
		lines(node, 120);
		window.dispatchEvent(new Event('resize'));
		expect(node.style.height).toBe('120px');
	});

	it('measures again on the next frame, once the field is laid out', () => {
		const frames: FrameRequestCallback[] = [];
		vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
			frames.push(callback);
			return frames.length;
		});
		const node = field(0);
		growWithText(node);
		lines(node, 72);
		for (const frame of frames) frame(0);
		expect(node.style.height).toBe('72px');
	});

	it('stops following once the field is gone', () => {
		const node = field(72);
		const action = growWithText(node);
		action.destroy();
		lines(node, 96);
		node.dispatchEvent(new Event('input'));
		window.dispatchEvent(new Event('resize'));
		expect(node.style.height).toBe('72px');
	});

	it('leaves the height to the browser while the field has no layout', () => {
		const node = field(0);
		growWithText(node);
		expect(node.style.height).toBe('auto');
	});

	it('re-measures when the field width changes without a window resize (expand/shrink)', () => {
		let onResize: ((entries: Array<{ contentRect: { width: number } }>) => void) | null = null;
		const disconnect = vi.fn();
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(callback: (entries: Array<{ contentRect: { width: number } }>) => void) {
					onResize = callback;
				}
				observe() {}
				disconnect = disconnect;
			}
		);
		const node = field(72);
		const action = growWithText(node);
		expect(node.style.height).toBe('72px');

		// Initial observer report at expanded width.
		onResize!([{ contentRect: { width: 736 } }]);
		expect(node.style.height).toBe('72px');

		// Shrinking the sheet wraps the title onto more lines without firing window.resize.
		lines(node, 120);
		onResize!([{ contentRect: { width: 624 } }]);
		expect(node.style.height).toBe('120px');

		// Same-width height change does not trigger a redundant re-measure.
		lines(node, 144);
		onResize!([{ contentRect: { width: 624 } }]);
		expect(node.style.height).toBe('120px');

		// Expanding again collapses the height back down.
		lines(node, 72);
		onResize!([{ contentRect: { width: 736 } }]);
		expect(node.style.height).toBe('72px');

		action.destroy();
		expect(disconnect).toHaveBeenCalledTimes(1);
		vi.unstubAllGlobals();
	});
});
