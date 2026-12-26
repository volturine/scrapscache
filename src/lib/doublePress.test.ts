import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachDoublePressGuard } from './doublePress';

let detach: () => void;
let now = 0;

beforeEach(() => {
	now = 1000;
	detach = attachDoublePressGuard();
});

afterEach(() => {
	detach();
	document.body.innerHTML = '';
});

const BOX = { left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 } as DOMRect;

function button(name: string, onclick: () => void, box = BOX): HTMLButtonElement {
	const el = document.createElement('button');
	el.textContent = name;
	el.addEventListener('click', onclick);
	el.getBoundingClientRect = () => box;
	return document.body.appendChild(el);
}

function send(target: Element, type: string, x: number, more: object = {}): Event {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, clientX: x });
	Object.defineProperty(event, 'timeStamp', { value: now });
	Object.assign(event, { pointerId: 1, isPrimary: true, pointerType: 'touch', ...more });
	target.dispatchEvent(event);
	return event;
}

/** A tap that starts `gap` ms after the one before it ended. */
function tap(target: () => Element, gap = 1000, x = 50) {
	now += gap;
	send(target(), 'pointerdown', x);
	now += 40;
	send(target(), 'pointerup', x);
	send(target(), 'mousedown', x);
	send(target(), 'click', x);
}

describe('the second press of a double press', () => {
	it('does nothing to what took the place of the button the first one pressed', () => {
		const yes = vi.fn();
		const empty = button('Empty trash', () => {
			empty.remove();
			button('Yes', yes);
		});
		const there = () => document.body.lastElementChild!;
		tap(there);
		tap(there, 120);
		expect(yes).not.toHaveBeenCalled();
		// Nor does a third in the same row.
		tap(there, 120);
		expect(yes).not.toHaveBeenCalled();

		// Pressed on purpose, once it has been read.
		tap(there, 400);
		expect(yes).toHaveBeenCalledOnce();
	});

	it('does nothing to what came to lie over the pressed one', () => {
		const inNote = vi.fn();
		let over: Element | null = null;
		const card = button('Card', () => (over ??= button('Note', inNote)));
		tap(() => card);
		tap(() => over!, 200);
		expect(inNote).not.toHaveBeenCalled();
	});

	it('is stopped when the first one only changed the page during it', () => {
		const reopen = vi.fn();
		const close = button('Close', () => undefined);
		tap(() => close);
		now += 100;
		send(close, 'pointerdown', 50);
		// The note was saved first, and leaves only now.
		close.remove();
		const card = button('Card', reopen);
		send(card, 'pointerup', 50);
		send(card, 'click', 50);
		expect(reopen).not.toHaveBeenCalled();
	});

	it('still presses the same button again, and another one beside it', () => {
		const next = vi.fn();
		const other = vi.fn();
		const same = button('Next', next);
		tap(() => same);
		tap(() => same, 80);
		expect(next).toHaveBeenCalledTimes(2);

		const beside = button('Beside', other, { ...BOX, left: 100, right: 200 });
		tap(() => beside, 80, 150);
		expect(other).toHaveBeenCalledOnce();
	});

	it('still presses the next row of a list that moved along under the finger', () => {
		let box = BOX;
		const first = button('Row 1', () => (box = { ...BOX, top: -40, bottom: -1 }));
		first.getBoundingClientRect = () => box;
		const pressed = vi.fn();
		const second = button('Row 2', pressed);
		tap(() => first);
		tap(() => second, 100);
		expect(pressed).toHaveBeenCalledOnce();
	});

	it('leaves a key press on the new button alone', () => {
		const keep = vi.fn();
		const ask = button('Delete', () => {
			ask.remove();
			button('Keep', keep);
		});
		tap(() => ask);
		// Enter arrives as a click with no pointer behind it.
		document.querySelector('button')!.click();
		expect(keep).toHaveBeenCalledOnce();
	});

	it('presses an entry of the menu a button opened over itself', () => {
		const picked = vi.fn();
		const more = button('Actions', () => {
			const menu = document.createElement('div');
			menu.id = 'menu:c1:content';
			menu.append(button('Select', picked));
			document.body.append(menu);
		});
		more.setAttribute('aria-controls', 'menu:c1:content');
		tap(() => more);
		tap(() => document.querySelector('div button')!, 100);
		expect(picked).toHaveBeenCalledOnce();
	});

	it('takes a press after typing for a new one, in the same place or not', () => {
		const created = vi.fn();
		const create = () =>
			button('Create label', () => {
				created();
				document.querySelector('button')!.remove();
			});
		create();
		const field = document.body.appendChild(document.createElement('input'));
		tap(() => document.querySelector('button')!);
		field.dispatchEvent(new KeyboardEvent('keydown', { key: 'D', bubbles: true }));
		create();
		tap(() => document.querySelector('button')!, 100);
		expect(created).toHaveBeenCalledTimes(2);
	});
});
