import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepFieldUnderPopup } from './touchPress';

function touch(target: Element, type: 'touchstart' | 'touchend', x = 10, y = 10): Event {
	const event = new Event(type, { bubbles: true, cancelable: true });
	const point = { clientX: x, clientY: y };
	Object.assign(event, {
		touches: type === 'touchstart' ? [point] : [],
		changedTouches: [point]
	});
	target.dispatchEvent(event);
	return event;
}

function popup() {
	const positioner = document.createElement('div');
	const panel = document.createElement('div');
	const control = document.createElement('button');
	const field = document.createElement('input');
	panel.append(control, field);
	positioner.append(panel);
	document.body.append(positioner);
	const close = vi.fn();
	const detach = keepFieldUnderPopup(close)(positioner);
	return { positioner, panel, control, field, close, detach };
}

/** A touch iOS may still answer with mouse events, which blur the note under the popup. */
const leftToIos = (event: Event) => !event.defaultPrevented;

describe('keepFieldUnderPopup', () => {
	afterEach(() => document.body.replaceChildren());

	it('presses a control and keeps the popup open', () => {
		const { control, close, detach } = popup();
		const pressed = vi.fn();
		control.addEventListener('click', pressed);
		touch(control, 'touchstart', 0, 0);
		expect(leftToIos(touch(control, 'touchend', 0, 0))).toBe(false);
		expect(pressed).toHaveBeenCalledTimes(1);
		expect(close).not.toHaveBeenCalled();
		detach();
	});

	it('holds the field through a touch between the controls', () => {
		const { panel, close, detach } = popup();
		touch(panel, 'touchstart');
		expect(leftToIos(touch(panel, 'touchend'))).toBe(false);
		expect(close).not.toHaveBeenCalled();
		detach();
	});

	it('closes on a tap beside the panel, and not on a drag that ends there', () => {
		const { positioner, close, detach } = popup();
		touch(positioner, 'touchstart', 10, 10);
		touch(positioner, 'touchend', 10, 90);
		expect(close).not.toHaveBeenCalled();
		touch(positioner, 'touchstart', 10, 10);
		expect(leftToIos(touch(positioner, 'touchend', 12, 11))).toBe(false);
		expect(close).toHaveBeenCalledTimes(1);
		detach();
	});

	it("leaves a field's own touches alone", () => {
		const { field, detach } = popup();
		touch(field, 'touchstart');
		expect(leftToIos(touch(field, 'touchend'))).toBe(true);
		detach();
	});
});
