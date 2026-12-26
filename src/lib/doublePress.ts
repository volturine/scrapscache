// The second press of a double press belongs to what the first one was on.
//
// Many presses put something else under the finger at once: a card opens as a note, a
// note closes over the feed, "Empty trash" turns into its question. A double click or
// a nervous second tap then acted on whatever had just appeared there.

/** A press this soon after the last one ended may be the same one repeated, */
const REPEAT_MS = 300;
/** if it is this close to it, in px: a finger lands less exactly than a mouse, which hardly moves. */
const repeatSlop = (event: PointerEvent) => (event.pointerType === 'mouse' ? 6 : 24);
/** A press that lasted longer, or moved further, was a hold or a drag. */
const TAP_MS = 500;
const TAP_SLOP = 10;
/** How long after it ends a press may still deliver its click. */
const CLICK_AFTER_UP_MS = 500;

/** Text being written and a drawing are each one thing, whatever they redraw as they are pressed. */
const SURFACE = '[data-body-editor], .canvas-editor-shell';
const CONTROL =
	'button, a, input, textarea, select, label, [role^="menuitem"], [role="option"], [role="gridcell"]';

type Press = {
	/** What the first press of the row was on. */
	control: Element;
	/** Where, and by which pointer, the last one was. */
	x: number;
	y: number;
	id: number;
	downAt: number;
	/** When it ended as a plain tap; until then nothing can repeat it. */
	upAt: number | null;
	repeats: boolean;
};

/** Whether what was pressed left, or something else came to lie over it, at this point. */
function replacedAt(control: Element, event: MouseEvent): boolean {
	if (event.target instanceof Node && control.contains(event.target)) return false;
	// The menu a button opens over itself is what the press asked for.
	const menu = control.getAttribute('aria-controls');
	if (menu && event.target instanceof Element && event.target.closest(`#${CSS.escape(menu)}`))
		return false;
	const box = control.getBoundingClientRect();
	if (!control.isConnected || (box.width === 0 && box.height === 0)) return true;
	// One that only moved along, as the rows of a wheel do, leaves the next to be pressed.
	return (
		event.clientX >= box.left &&
		event.clientX <= box.right &&
		event.clientY >= box.top &&
		event.clientY <= box.bottom
	);
}

const FOLLOWS = ['pointerup', 'touchend', 'mousedown', 'mouseup', 'click', 'dblclick'] as const;
const TYPED = ['keydown', 'input'] as const;

/** Ignore every press that only repeats the one before it on something new. */
export function attachDoublePressGuard(): () => void {
	let press: Press | null = null;
	let swallowing = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	function letThrough() {
		clearTimeout(timer);
		swallowing = false;
	}

	function drop(event: Event) {
		if (event.cancelable) event.preventDefault();
		event.stopImmediatePropagation();
	}

	function onDown(event: PointerEvent) {
		letThrough();
		const last = press;
		press = null;
		if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
		const repeats =
			last !== null &&
			last.upAt !== null &&
			event.timeStamp - last.upAt <= REPEAT_MS &&
			Math.hypot(event.clientX - last.x, event.clientY - last.y) <= repeatSlop(event);
		swallowing = repeats && replacedAt(last.control, event);
		press = {
			control:
				repeats && (swallowing || last.control.contains(event.target))
					? last.control
					: (event.target.closest(SURFACE) ?? event.target.closest(CONTROL) ?? event.target),
			x: event.clientX,
			y: event.clientY,
			id: event.pointerId,
			downAt: event.timeStamp,
			upAt: null,
			repeats
		};
		if (swallowing) drop(event);
	}

	function onEnd(event: PointerEvent) {
		if (!press || event.pointerId !== press.id) return;
		const tapped =
			event.type === 'pointerup' &&
			event.timeStamp - press.downAt <= TAP_MS &&
			Math.hypot(event.clientX - press.x, event.clientY - press.y) <= TAP_SLOP;
		if (tapped) press.upAt = event.timeStamp;
		else press = null;
		// A press that turned into a scroll sends no click; any other still may.
		if (event.type === 'pointercancel') letThrough();
		else if (swallowing) timer = setTimeout(letThrough, CLICK_AFTER_UP_MS);
	}

	function onFollow(event: Event) {
		if (event instanceof MouseEvent && event.type !== 'pointerup') {
			// A key, or a script, clicks with no pointer behind it.
			if (event.detail === 0) return;
			// The first press may take until now to put something else here.
			if (!swallowing && press?.repeats) swallowing = replacedAt(press.control, event);
		}
		if (swallowing) drop(event);
	}

	/** Something was typed since: the next press is a new one, wherever it lands. */
	function onTyped(event: Event) {
		// A press that ticks a box says "input" too.
		if (event.target instanceof HTMLInputElement && /checkbox|radio/.test(event.target.type))
			return;
		if (!swallowing) press = null;
	}

	const capture = { capture: true, passive: false };
	window.addEventListener('pointerdown', onDown, capture);
	window.addEventListener('pointerup', onEnd, capture);
	window.addEventListener('pointercancel', onEnd, capture);
	for (const type of FOLLOWS) window.addEventListener(type, onFollow, capture);
	for (const type of TYPED) window.addEventListener(type, onTyped, true);
	return () => {
		letThrough();
		window.removeEventListener('pointerdown', onDown, capture);
		window.removeEventListener('pointerup', onEnd, capture);
		window.removeEventListener('pointercancel', onEnd, capture);
		for (const type of FOLLOWS) window.removeEventListener(type, onFollow, capture);
		for (const type of TYPED) window.removeEventListener(type, onTyped, true);
	};
}
