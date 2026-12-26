// Controls pressed while the software keyboard is up, over a note being typed.
//
// iOS answers a tap outside the editing host with synthetic mouse events that
// blur the body and drop the keyboard; the sheet then grows and whatever sat
// at its bottom slides away under the finger before the click arrives, so it
// lands on nothing. Preventing the pointer default is enough on Android but
// not on iOS: only a cancelled touchend stops those events, and the click
// with them, so the control is pressed here on the release instead.

import { fieldWithKeyboard, isKeyboardField } from './appViewport';

const TOUCH_TAP_SLOP = 8;

/** What a release presses: buttons, and the labels that carry a checkbox. */
const PRESSABLE = 'button, label, [data-scope="checkbox"]';

function pressableFrom(target: EventTarget | null): HTMLElement | null {
	const element = target instanceof Element ? target.closest(PRESSABLE) : null;
	return element instanceof HTMLElement ? element : null;
}

/**
 * `{@attach pressOnTouchRelease}` on a container: a touch on one of its
 * controls keeps the field focused and presses the control on release. A
 * release that slid off the control, or a touch that scrolled, presses nothing.
 */
export function pressOnTouchRelease(node: HTMLElement): () => void {
	const keepFocus = (event: PointerEvent) => {
		if (event.pointerType !== 'touch' || !pressableFrom(event.target)) return;
		event.preventDefault();
	};
	const press = (event: TouchEvent) => {
		// A container inside this one has pressed it already.
		if (event.defaultPrevented) return;
		if (!event.cancelable || event.changedTouches.length !== 1) return;
		const control = pressableFrom(event.target);
		if (!control) return;
		const touch = event.changedTouches[0];
		const box = control.getBoundingClientRect();
		if (
			touch.clientX < box.left - TOUCH_TAP_SLOP ||
			touch.clientX > box.right + TOUCH_TAP_SLOP ||
			touch.clientY < box.top - TOUCH_TAP_SLOP ||
			touch.clientY > box.bottom + TOUCH_TAP_SLOP
		) {
			return;
		}
		event.preventDefault();
		const field = document.activeElement;
		control.click();
		// A control that takes focus for itself (Safari toggles do) would drop the
		// keyboard; still inside the touch, the field can take it back and keep it.
		if (
			field instanceof HTMLElement &&
			field.isConnected &&
			isKeyboardField(field) &&
			document.activeElement !== field &&
			!isKeyboardField(document.activeElement)
		) {
			field.focus({ preventScroll: true });
		}
	};
	node.addEventListener('pointerdown', keepFocus);
	node.addEventListener('touchend', press);
	return () => {
		node.removeEventListener('pointerdown', keepFocus);
		node.removeEventListener('touchend', press);
	};
}

/** What the pressed element does with a touch itself: a field places its caret. */
const FIELD = 'input, textarea, select, [contenteditable]';

/**
 * `{@attach keepFieldUnderPopup(close)}` on the full-screen positioner of a popup over
 * a note being typed: its controls press as above, and a touch anywhere else lets go
 * of nothing either. Left to iOS, a tap between two swatches or beside the panel blurs
 * the note, and the panel slides away with the keyboard instead of closing.
 */
export function keepFieldUnderPopup(close: () => void): (node: HTMLElement) => () => void {
	return (node) => {
		const releasePresses = pressOnTouchRelease(node);
		const keepFocus = (event: PointerEvent) => {
			if (event.pointerType === 'touch' && !isKeyboardField(event.target)) event.preventDefault();
		};
		let start: Touch | null = null;
		const onStart = (event: TouchEvent) => {
			start = event.touches.length === 1 ? event.touches[0] : null;
		};
		const onEnd = (event: TouchEvent) => {
			const from = start;
			start = null;
			// Pressed above, or a scroll, which cannot be cancelled.
			if (event.defaultPrevented || !event.cancelable) return;
			if (!(event.target instanceof Element) || event.target.closest(FIELD)) return;
			event.preventDefault();
			const touch = event.changedTouches[0];
			if (event.target !== node || !from || !touch) return;
			const moved = Math.hypot(touch.clientX - from.clientX, touch.clientY - from.clientY);
			if (moved <= TOUCH_TAP_SLOP) close();
		};
		node.addEventListener('pointerdown', keepFocus);
		node.addEventListener('touchstart', onStart, { passive: true });
		node.addEventListener('touchend', onEnd);
		return () => {
			releasePresses();
			node.removeEventListener('pointerdown', keepFocus);
			node.removeEventListener('touchstart', onStart);
			node.removeEventListener('touchend', onEnd);
		};
	};
}

export type PopupFocus = {
	trapFocus?: boolean;
	restoreFocus?: boolean;
	initialFocusEl?: () => HTMLElement | null;
	finalFocusEl?: () => HTMLElement | null;
};

/**
 * Focus around a popup over a note being typed. With the software keyboard up it stays in
 * the field, so the keyboard does too and the sheet does not jump. With a mouse it goes back
 * to the field being written in (`pressedFrom`), not to the button; a key that opened the
 * popup goes back to its button.
 */
export function popupFocusOver(
	container: HTMLElement | null,
	pressedFrom: HTMLElement | null,
	keepKeyboard: boolean
): PopupFocus {
	const field = keepKeyboard ? fieldWithKeyboard() : null;
	if (field && container?.contains(field)) {
		return { trapFocus: false, restoreFocus: false, initialFocusEl: () => field };
	}
	return pressedFrom ? { finalFocusEl: () => pressedFrom } : {};
}
