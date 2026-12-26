/**
 * One pointer-driven drag path for Kanban cards, shared by mouse, pen and touch.
 *
 * Native HTML drag-and-drop is deliberately unused. Its drag image is a browser
 * snapshot — opaque square corners, black embedded images in Safari — and iOS
 * never starts one from touch at all. Here the press is tracked with pointer
 * events, the card hides in its column, and a ghost element follows the pointer,
 * so every device gets the same picked-up card and the same drop preview.
 */

import { prefersReducedMotion } from 'svelte/motion';

export type KanbanDropTarget = { columnId: string; index: number };

/** Touch and pen pick a card up by holding still; a plain swipe still scrolls. */
const HOLD_MS = 220;
/** Moving further than this before the hold fires means the user meant to scroll. */
const HOLD_CANCEL_PX = 10;
/** A mouse has no hold delay, just a threshold that separates a drag from a click. */
const MOUSE_START_PX = 5;
/** Peak auto-scroll speed, in pixels per frame. */
const EDGE_SPEED = 12;
/** How near a scroller's top or bottom the finger runs the list along. */
const EDGE_BAND_PX = 64;
/** How far towards an edge a card picked up near it must go before the list runs. */
const EDGE_INTENT_PX = 8;
/** How far the carried card must hang past a side before the board turns a page. */
const PAGE_TRIGGER_PX = 16;
/** Quiet time after a page, so holding the card at a side steps column by column. */
const PAGE_COOLDOWN_MS = 500;
/** A finger lifts the card clear of itself so the drop preview stays visible. */
const TOUCH_LIFT_PX = 12;
/** Room left between the phone's column tabs and a card carried up beneath them. */
const KEEP_CLEAR_GAP_PX = 12;
/** How far a swipe on a card carries the board before it settles on the next column. */
const SWIPE_PAGE_PX = 48;
/** Longest wait for a settling board before its snapping comes back regardless. */
const SETTLE_MS = 800;
/** The click that follows a drag release must not open the note. */
const CLICK_SUPPRESS_MS = 350;

export type KanbanCardPress = {
	noteId: string;
	columnId: string;
	card: HTMLElement;
	index: number;
	/**
	 * Called once the card is released, with everything it needs as arguments.
	 * The card is hidden by then — it shows as the ghost — so the handler must
	 * belong to the board, not to the card's own list item.
	 */
	onDrop: (noteId: string, columnId: string, target: KanbanDropTarget | null) => void;
};

/**
 * Which slot the carried card's top edge is over, from a column's laid-out
 * card geometry.
 *
 * The card's edge, not the finger: the note is what the eye follows, so the
 * gap belongs where the note has reached. Taking it from the finger instead
 * made the same drag land differently depending on where the note happened to
 * be held, with the gap opening a card away from the note on screen.
 *
 * `slotIndex` / `slotSpan` describe the gap the drop preview already opened in
 * this column: the cards below it sit that much lower, so the gap is subtracted
 * back out and the answer stays a function of the card's edge alone. Without
 * that, every opened gap would move the card it was measured from and the
 * preview would flip between two slots.
 */
export function dropIndexAt(
	cardTop: number,
	tops: number[],
	heights: number[],
	slotIndex: number,
	slotSpan: number
): number {
	for (let index = 0; index < tops.length; index += 1) {
		const shift = slotIndex >= 0 && index >= slotIndex ? slotSpan : 0;
		if (cardTop < tops[index] - shift + heights[index] / 2) return index;
	}
	return tops.length;
}

/**
 * The column at a point, or the one above or below it on the board. A column is only as
 * tall as its cards, so a card over the room under a short one belongs to that column,
 * and so does a tall card whose middle hangs off the screen while its list runs.
 */
function columnAt(x: number, y: number): HTMLElement | null {
	const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-kanban-column]');
	if (hit) return hit;
	// Only within the board's own box: columns scrolled out of it lie under the sidebar.
	const board = document.querySelector<HTMLElement>('.kanban-columns');
	const holds = (el: HTMLElement) => {
		const rect = el.getBoundingClientRect();
		return x >= rect.left && x <= rect.right;
	};
	if (!board || !holds(board)) return null;
	return [...board.querySelectorAll<HTMLElement>('[data-kanban-column]')].find(holds) ?? null;
}

/**
 * The phone's column tab under the finger, if any. A tab is aimed with the
 * finger, not the card: the card is kept below the tab row so the tabs stay in
 * sight, and a card that covered them would hide which one it was going to.
 */
function tabAt(x: number, y: number): HTMLElement | null {
	const hit = document.elementFromPoint(x, y);
	return hit instanceof Element ? hit.closest<HTMLElement>('[data-kanban-tab]') : null;
}

/** The lowest edge of what a carried card must never cover, or -Infinity. */
function keepClearBottom(): number {
	let bottom = -Infinity;
	for (const el of document.querySelectorAll<HTMLElement>('[data-kanban-keep-clear]'))
		bottom = Math.max(bottom, el.getBoundingClientRect().bottom);
	return bottom;
}

function tabScroller(): HTMLElement | null {
	return document.querySelector<HTMLElement>('[data-kanban-tabs]');
}

function scrollerFor(start: HTMLElement | null, axis: 'x' | 'y'): HTMLElement | null {
	for (let node = start; node; node = node.parentElement) {
		const style = getComputedStyle(node);
		const overflow = axis === 'x' ? style.overflowX : style.overflowY;
		if (overflow !== 'auto' && overflow !== 'scroll') continue;
		const room =
			axis === 'x' ? node.scrollWidth - node.clientWidth : node.scrollHeight - node.clientHeight;
		if (room > 1) return node;
	}
	return null;
}

/**
 * How fast a list should run along under a carried card, from how near the
 * finger is to its top or bottom edge. Negative scrolls towards the top.
 *
 * The finger drives this, not the card. A note is tall next to a phone screen,
 * so measuring the card would make scrolling depend on where the note was
 * picked up: hold a tall one near its top and its bottom edge already hangs
 * past the screen, so the list runs away the moment it is carried, dragging
 * fresh cards under a finger that never moved. Where a note is held must not
 * change how it drags.
 */
export function edgeSpeed(pointer: number, viewStart: number, viewEnd: number): number {
	const band = Math.min(EDGE_BAND_PX, (viewEnd - viewStart) / 4);
	if (band <= 0) return 0;
	const intoStart = band - (pointer - viewStart);
	const intoEnd = band - (viewEnd - pointer);
	if (intoStart > 0) return -EDGE_SPEED * Math.min(intoStart / band, 1);
	if (intoEnd > 0) return EDGE_SPEED * Math.min(intoEnd / band, 1);
	return 0;
}

/**
 * Which way the board should turn a page, from how far the carried card hangs
 * past a side — or 0 to stay put.
 *
 * Sideways this is the card's business, not the finger's: a column fills a
 * phone screen, so a finger is nearly always near a side, while the card only
 * clears an edge when it is deliberately shoved there. It stays even-handed
 * about where the card was picked up, because a card starts the drag exactly
 * where it sat, so the push needed to clear a side is the same either way.
 */
export function pageDirection(
	cardStart: number,
	cardEnd: number,
	viewStart: number,
	viewEnd: number
): -1 | 0 | 1 {
	const pastStart = viewStart - cardStart;
	const pastEnd = cardEnd - viewEnd;
	if (pastEnd > PAGE_TRIGGER_PX && pastEnd >= pastStart) return 1;
	if (pastStart > PAGE_TRIGGER_PX) return -1;
	return 0;
}

/**
 * Where the board should scroll to put the next column into view, or null when
 * there is nothing further that way.
 *
 * Columns are page-sized on a phone, so the board turns pages instead of
 * sliding continuously: a carried card that hangs past a side steps the board
 * exactly one column and then waits. Continuous scrolling at a speed that
 * feels responsive on a desktop board flies through three phone columns a
 * second, which reads as the board fighting the finger.
 */
export function pagedScrollLeft(
	scrollLeft: number,
	maxScrollLeft: number,
	columnStarts: number[],
	direction: 1 | -1
): number | null {
	const settled = 4;
	const starts = columnStarts.toSorted((a, b) => a - b);
	const next =
		direction === 1
			? starts.find((start) => start > scrollLeft + settled)
			: starts.findLast((start) => start < scrollLeft - settled);
	// Past the last column start there is still the board's own tail — the
	// "add label column" affordance — so run to the end rather than stopping.
	const goal = next ?? (direction === 1 ? maxScrollLeft : 0);
	const clamped = Math.min(Math.max(goal, 0), maxScrollLeft);
	return Math.abs(clamped - scrollLeft) <= settled ? null : clamped;
}

/**
 * Where a phone board comes to rest after a swipe that started on a card.
 *
 * The board snaps to its columns, but that swipe is carried by script with the
 * snapping off, so it settles here instead: on the next column the way it went
 * once it went far enough, otherwise back on the nearest. `swiped` is how far
 * the board moved, positive towards its end.
 */
export function settledScrollLeft(
	scrollLeft: number,
	maxScrollLeft: number,
	columnStarts: number[],
	swiped: number
): number {
	// The last columns cannot reach the start of the board; they rest at its end.
	const stops = [
		...new Set(columnStarts.map((start) => Math.min(Math.max(start, 0), maxScrollLeft)))
	].sort((a, b) => a - b);
	if (stops.length === 0) return scrollLeft;
	if (swiped >= SWIPE_PAGE_PX) return stops.find((stop) => stop >= scrollLeft) ?? stops.at(-1)!;
	if (swiped <= -SWIPE_PAGE_PX) return stops.findLast((stop) => stop <= scrollLeft) ?? stops[0];
	return stops.reduce((best, stop) =>
		Math.abs(stop - scrollLeft) < Math.abs(best - scrollLeft) ? stop : best
	);
}

/** The scrollLeft that brings each of a board's columns to its padding edge, in board order. */
export function boardColumnStarts(board: HTMLElement): number[] {
	const rect = board.getBoundingClientRect();
	const padding = Number.parseFloat(getComputedStyle(board).paddingLeft) || 0;
	return [...board.querySelectorAll<HTMLElement>('[data-kanban-column]')].map(
		(column) => board.scrollLeft + column.getBoundingClientRect().left - rect.left - padding
	);
}

/** Whether a board snaps to its columns, as the phone board does. */
function snaps(board: HTMLElement): boolean {
	const type = getComputedStyle(board).scrollSnapType;
	return type !== '' && type !== 'none';
}

type Press = KanbanCardPress & {
	pointerId: number;
	pointerType: string;
	startX: number;
	startY: number;
	grabX: number;
	grabY: number;
	/** Last seen pointer x, so a board pan can follow the finger one to one. */
	lastX: number;
	scrollX: HTMLElement | null;
	scrollY: HTMLElement | null;
	hold: ReturnType<typeof setTimeout> | null;
	dragging: boolean;
	/** Swiping the board sideways from this card instead of carrying it. */
	panning: boolean;
	/** The board snaps to its columns, so a swipe has to settle on one. */
	snapping: boolean;
};

class KanbanDragController {
	/** The card being carried, or null when nothing is picked up. */
	noteId = $state<string | null>(null);
	sourceColumnId = $state<string | null>(null);
	/** Where the card lands if the pointer is released now. */
	target = $state<KanbanDropTarget | null>(null);
	/** Ghost geometry: the card's own size, and its top-left in viewport space. */
	width = $state(0);
	height = $state(0);
	x = $state(0);
	y = $state(0);
	lifted = $state(false);

	#press: Press | null = null;
	#pointerX = 0;
	#pointerY = 0;
	#frame = 0;
	/** Where the pointer was at pick-up, until it has been clear of the list's edges. */
	#liftedAtY: number | null = null;
	#clickSuppressedUntil = 0;
	#pagedAt = 0;
	#scrolledX = 0;
	#scrolledY = 0;
	#scrolledTabs = 0;
	#settleFrame = 0;

	get active(): boolean {
		return this.noteId !== null;
	}

	/** True right after a drop, while the release still wants to fire a click. */
	get suppressedClick(): boolean {
		return performance.now() < this.#clickSuppressedUntil;
	}

	/** Start tracking a press on a card. Nothing is picked up until it qualifies. */
	press(event: PointerEvent, card: KanbanCardPress): void {
		if (this.#press || !event.isPrimary) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		// The click that belonged to the last drop came before this press, if at all.
		this.#clickSuppressedUntil = 0;

		const rect = card.card.getBoundingClientRect();
		const column = card.card.closest<HTMLElement>('[data-kanban-column]');
		this.#press = {
			...card,
			pointerId: event.pointerId,
			pointerType: event.pointerType,
			startX: event.clientX,
			startY: event.clientY,
			lastX: event.clientX,
			grabX: event.clientX - rect.left,
			grabY: event.clientY - rect.top,
			// Resolved from the column, never from the card: a card's own overflow
			// would otherwise capture the scrolling meant for the board.
			scrollX: scrollerFor(column, 'x'),
			scrollY: scrollerFor(column, 'y'),
			hold: null,
			dragging: false,
			panning: false,
			snapping: false
		};
		this.width = rect.width;
		this.height = rect.height;
		this.#pointerX = event.clientX;
		this.#pointerY = event.clientY;

		window.addEventListener('pointermove', this.#onPointerMove);
		window.addEventListener('pointerup', this.#onPointerUp);
		window.addEventListener('pointercancel', this.#onPointerCancel);
		if (event.pointerType !== 'mouse') {
			this.#press.hold = setTimeout(() => this.#lift(), HOLD_MS);
		}
	}

	/** Abandon the gesture with no drop, e.g. when the board leaves the screen. */
	cancel(): void {
		this.#finish(false);
		// Nothing was dropped, so no click needs swallowing either.
		this.#clickSuppressedUntil = 0;
	}

	#lift(): void {
		const press = this.#press;
		if (!press || press.dragging) return;
		press.dragging = true;

		// The board often rests part way between two columns, so a card can be
		// picked up already hanging over a side. Start the page cooldown here:
		// the board holds still until the card is deliberately pushed somewhere.
		this.#pagedAt = performance.now();
		this.#liftedAtY = this.#pointerY;
		this.#scrolledX = press.scrollX?.scrollLeft ?? 0;
		this.#scrolledY = press.scrollY?.scrollTop ?? 0;
		this.#scrolledTabs = tabScroller()?.scrollLeft ?? 0;
		this.noteId = press.noteId;
		this.sourceColumnId = press.columnId;
		this.target = { columnId: press.columnId, index: press.index };
		this.lifted = false;
		this.#move(this.#pointerX, this.#pointerY);

		document.documentElement.classList.add('kanban-dragging');
		// Touch drags also close the scrollers' overflow, because a browser that
		// already latched a pan keeps running it through a cancelled touchmove.
		if (press.pointerType !== 'mouse')
			document.documentElement.classList.add('kanban-dragging-touch');
		// Capturing and non-passive: a carried card owns the gesture outright, so
		// nothing can scroll under it while it is being carried. The card itself
		// listens too, because every touch event of this gesture is dispatched at
		// the element the finger first landed on, whatever it is over now.
		document.addEventListener('touchmove', preventDefault, { passive: false, capture: true });
		press.card.addEventListener('touchmove', preventDefault, { passive: false });
		window.addEventListener('contextmenu', preventDefault);
		window.addEventListener('keydown', this.#onKeyDown, { capture: true });
		navigator.vibrate?.(8);
		// One frame later the ghost has its start transform and can animate in.
		requestAnimationFrame(() => {
			if (this.active) this.lifted = true;
		});
		this.#frame = requestAnimationFrame(this.#tick);
	}

	#move(x: number, y: number): void {
		const press = this.#press;
		if (!press) return;
		this.#pointerX = x;
		this.#pointerY = y;
		this.x = x - press.grabX;
		// Carried up to the phone's column tabs, the card stops short of them: the
		// finger goes on into the row, and the tab it is on lights up in plain sight.
		this.y = Math.max(
			y - press.grabY - (press.pointerType === 'mouse' ? 0 : TOUCH_LIFT_PX),
			keepClearBottom() + KEEP_CLEAR_GAP_PX
		);
	}

	#retarget(): void {
		const press = this.#press;
		if (!press?.dragging) return;
		// The card decides where it lands, so aim from its middle and its top edge
		// rather than from the finger holding it — except over a column tab. A card
		// a finger hangs past a side to turn the phone board has its middle off the
		// screen; it aims at the column showing at that edge, the one the board is
		// turning to. A mouse keeps the last preview there, as off the board below.
		const board =
			press.pointerType === 'mouse' ? undefined : press.scrollX?.getBoundingClientRect();
		const middle = this.x + this.width / 2;
		const column =
			tabAt(this.#pointerX, this.#pointerY) ??
			columnAt(
				board ? Math.min(Math.max(middle, board.left + 1), board.right - 1) : middle,
				this.y + this.height / 2
			);
		// Off the board entirely: keep the last preview so the drop is never a
		// surprise — what the user last saw is where the card goes.
		if (!column?.dataset.kanbanColumn) return;
		const list = column.querySelector<HTMLElement>('[data-kanban-list]');
		if (!list) return;

		const gap = Number.parseFloat(getComputedStyle(list).rowGap) || 0;
		// Walked in one pass so the slot is counted in cards on show. The carried
		// card is still in the list, hidden: it holds no space and is nothing to
		// aim above or below, so counting it would place the slot a card too far
		// down and the gap would be read out of the wrong cards.
		const tops: number[] = [];
		const heights: number[] = [];
		let slotIndex = -1;
		let slotSpan = 0;
		for (const child of list.children as HTMLCollectionOf<HTMLElement>) {
			if (child.hasAttribute('data-kanban-slot')) {
				slotIndex = tops.length;
				slotSpan = child.offsetHeight + gap;
			} else if (
				child.hasAttribute('data-kanban-card') &&
				!child.hasAttribute('data-kanban-carried')
			) {
				// offsetTop, not a client rect: cards slide into place with a
				// transform while the preview moves, and only the settled layout is
				// a stable ruler.
				tops.push(child.offsetTop);
				heights.push(child.offsetHeight);
			}
		}
		const index = dropIndexAt(
			this.y - list.getBoundingClientRect().top,
			tops,
			heights,
			slotIndex,
			slotSpan
		);

		const columnId = column.dataset.kanbanColumn;
		if (this.target?.columnId === columnId && this.target.index === index) return;
		this.target = { columnId, index };
	}

	/** Run the list along under the card, a column being a list rather than a page. */
	#followFinger(el: HTMLElement | null): void {
		if (!el) return;
		const rect = el.getBoundingClientRect();
		if (this.#pointerX < rect.left || this.#pointerX > rect.right) return;
		const speed = edgeSpeed(this.#pointerY, rect.top, rect.bottom);
		if (speed === 0) {
			this.#liftedAtY = null;
			return;
		}
		// Picked up near an edge, the card has gone nowhere yet: a still finger must not
		// run the list, only one that goes on towards that edge.
		if (
			this.#liftedAtY !== null &&
			(this.#pointerY - this.#liftedAtY) * Math.sign(speed) < EDGE_INTENT_PX
		)
			return;
		el.scrollTop += speed;
	}

	/** Run the phone's tab row along when the finger nears either end of it. */
	#followTabs(el: HTMLElement | null): void {
		if (!el) return;
		const rect = el.getBoundingClientRect();
		if (this.#pointerY < rect.top || this.#pointerY > rect.bottom) return;
		const speed = edgeSpeed(this.#pointerX, rect.left, rect.right);
		if (speed !== 0) el.scrollLeft += speed;
	}

	/** Turn one board page when the carried card hangs past a side. */
	#pageBoard(el: HTMLElement | null): void {
		if (!el) return;
		const rect = el.getBoundingClientRect();
		const direction = pageDirection(this.x, this.x + this.width, rect.left, rect.right);
		if (direction === 0) return;

		const now = performance.now();
		if (now - this.#pagedAt < PAGE_COOLDOWN_MS) return;

		const goal = pagedScrollLeft(
			el.scrollLeft,
			el.scrollWidth - el.clientWidth,
			boardColumnStarts(el),
			direction
		);
		if (goal === null) return;

		this.#pagedAt = now;
		el.scrollTo({ left: goal, behavior: prefersReducedMotion.current ? 'auto' : 'smooth' });
	}

	#tick = (): void => {
		const press = this.#press;
		if (!press?.dragging) return;
		this.#frame = requestAnimationFrame(this.#tick);
		const tabs = tabScroller();
		this.#pageBoard(press.scrollX);
		this.#followFinger(press.scrollY);
		this.#followTabs(tabs);

		// Any board movement — this frame's or the tail of a page still gliding —
		// puts different cards or tabs under a still finger, so re-aim whenever it
		// moved. The tab row follows the feed too, so the card is re-placed under it.
		const scrollX = press.scrollX?.scrollLeft ?? 0;
		const scrollY = press.scrollY?.scrollTop ?? 0;
		const scrollTabs = tabs?.scrollLeft ?? 0;
		if (
			scrollX === this.#scrolledX &&
			scrollY === this.#scrolledY &&
			scrollTabs === this.#scrolledTabs
		)
			return;
		this.#scrolledX = scrollX;
		this.#scrolledY = scrollY;
		this.#scrolledTabs = scrollTabs;
		this.#move(this.#pointerX, this.#pointerY);
		this.#retarget();
	};

	#onPointerMove = (event: PointerEvent): void => {
		const press = this.#press;
		if (!press || event.pointerId !== press.pointerId) return;

		if (!press.dragging) {
			this.#pointerX = event.clientX;
			this.#pointerY = event.clientY;
			if (press.pointerType === 'mouse') {
				const moved = Math.hypot(event.clientX - press.startX, event.clientY - press.startY);
				if (moved < MOUSE_START_PX) return;
				this.#lift();
			} else {
				this.#panBoard(event);
				return;
			}
		}

		event.preventDefault();
		this.#move(event.clientX, event.clientY);
		this.#retarget();
	};

	/**
	 * A swipe that starts on a card, before any card is picked up.
	 *
	 * Cards only allow the browser to pan the page, so a sideways swipe arrives
	 * here instead: carry the board with the finger one to one. A swipe that is
	 * mostly vertical is the page's, and the press is dropped so the browser can
	 * scroll it with its own momentum.
	 */
	#panBoard(event: PointerEvent): void {
		const press = this.#press;
		if (!press) return;
		const dx = event.clientX - press.startX;
		const dy = event.clientY - press.startY;

		if (!press.panning) {
			if (Math.hypot(dx, dy) <= HOLD_CANCEL_PX) return;
			if (press.hold) clearTimeout(press.hold);
			press.hold = null;
			if (Math.abs(dx) <= Math.abs(dy) || !press.scrollX) {
				this.#finish(false);
				return;
			}
			press.panning = true;
			// The board's snapping would pull every step of the swipe back onto a
			// column, so it is off until the swipe has settled on one.
			if (press.scrollX && snaps(press.scrollX)) {
				cancelAnimationFrame(this.#settleFrame);
				press.snapping = true;
				press.scrollX.dataset.kanbanPanning = '';
			}
		}

		if (press.scrollX) press.scrollX.scrollLeft -= event.clientX - press.lastX;
		press.lastX = event.clientX;
	}

	#onPointerUp = (event: PointerEvent): void => {
		const press = this.#press;
		if (!press || event.pointerId !== press.pointerId) return;
		const target = press.dragging ? this.target : null;
		const dropped = press.dragging;
		// A pan ends on the card it started on, and must not open that note.
		this.#finish(dropped || press.panning);
		if (dropped) press.onDrop(press.noteId, press.columnId, target);
	};

	/** Escape puts the carried card back where it was. */
	#onKeyDown = (event: KeyboardEvent): void => {
		if (event.key !== 'Escape') return;
		event.preventDefault();
		event.stopImmediatePropagation();
		this.#finish(false);
		// The button is still down, and the click its release raises must not open the note.
		this.#clickSuppressedUntil = Infinity;
		window.addEventListener('pointerup', this.#onReleaseAfterEscape);
		window.addEventListener('pointercancel', this.#onReleaseAfterEscape);
	};

	#onReleaseAfterEscape = (): void => {
		window.removeEventListener('pointerup', this.#onReleaseAfterEscape);
		window.removeEventListener('pointercancel', this.#onReleaseAfterEscape);
		// A new press has already ended the wait when the release itself went unseen.
		if (this.#clickSuppressedUntil !== Infinity) return;
		this.#clickSuppressedUntil = performance.now() + CLICK_SUPPRESS_MS;
	};

	#onPointerCancel = (event: PointerEvent): void => {
		if (event.pointerId !== this.#press?.pointerId) return;
		this.#finish(false);
	};

	/** Bring a swiped board to rest on a column, then hand it back to its snapping. */
	#settle(el: HTMLElement, swiped: number): void {
		const goal = settledScrollLeft(
			el.scrollLeft,
			el.scrollWidth - el.clientWidth,
			boardColumnStarts(el),
			swiped
		);
		el.scrollTo({ left: goal, behavior: prefersReducedMotion.current ? 'auto' : 'smooth' });
		// Switched back on mid-glide, the snapping would jump the board to a column.
		const until = performance.now() + SETTLE_MS;
		const arrive = (): void => {
			if (Math.abs(el.scrollLeft - goal) > 1 && performance.now() < until) {
				this.#settleFrame = requestAnimationFrame(arrive);
				return;
			}
			this.#settleFrame = 0;
			delete el.dataset.kanbanPanning;
		};
		this.#settleFrame = requestAnimationFrame(arrive);
	}

	/** Tear the gesture down. `swallowClick` covers a drop and a board pan alike. */
	#finish(swallowClick: boolean): void {
		const press = this.#press;
		this.#press = null;
		if (press?.hold) clearTimeout(press.hold);
		if (press?.snapping && press.scrollX) this.#settle(press.scrollX, press.startX - press.lastX);
		window.removeEventListener('pointermove', this.#onPointerMove);
		window.removeEventListener('pointerup', this.#onPointerUp);
		window.removeEventListener('pointercancel', this.#onPointerCancel);
		document.removeEventListener('touchmove', preventDefault, { capture: true });
		press?.card.removeEventListener('touchmove', preventDefault);
		window.removeEventListener('contextmenu', preventDefault);
		window.removeEventListener('keydown', this.#onKeyDown, { capture: true });
		if (this.#frame) cancelAnimationFrame(this.#frame);
		this.#frame = 0;
		document.documentElement.classList.remove('kanban-dragging', 'kanban-dragging-touch');
		if (swallowClick) this.#clickSuppressedUntil = performance.now() + CLICK_SUPPRESS_MS;
		this.noteId = null;
		this.sourceColumnId = null;
		this.target = null;
		this.lifted = false;
	}
}

function preventDefault(event: Event): void {
	event.preventDefault();
}

export const kanbanDrag = new KanbanDragController();
