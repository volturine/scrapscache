/** Shared pointer swipe for note cards (touch + trackpad + mouse). */

export type CardSwipeHandlers = {
	onPointerDown: (e: PointerEvent) => void;
	onPointerMove: (e: PointerEvent) => void;
	onPointerUp: (e: PointerEvent) => void;
	onPointerCancel: (e: PointerEvent) => void;
	/** Lets go of the press in hand, which became something else; the card goes back. */
	cancel: () => void;
	/** True briefly after a drag so click does not open the note. */
	wasDrag: () => boolean;
	getOffsetX: () => number;
	isDragging: () => boolean;
	/** Cancels pending swipe/click timers; call on component teardown. */
	dispose: () => void;
};

export function createCardSwipe(opts: {
	onSwipeLeft: () => void;
	onSwipeRight: () => void;
	/** Whether a left swipe is allowed (defaults to true). */
	canSwipeLeft?: () => boolean;
	/** Whether a right swipe is allowed (defaults to true). */
	canSwipeRight?: () => boolean;
	threshold?: number;
	/** Reactive sink so Svelte re-renders while dragging. */
	setVisual: (state: { offsetX: number; dragging: boolean }) => void;
}): CardSwipeHandlers {
	const threshold = opts.threshold ?? 80;
	const canLeft = () => opts.canSwipeLeft?.() ?? true;
	const canRight = () => opts.canSwipeRight?.() ?? true;
	let offsetX = 0;
	let dragging = false;
	let tracking = false;
	let startX = 0;
	let startY = 0;
	let decidedHorizontal = false;
	let pointerId: number | null = null;
	let justDragged = false;
	let dragResetTimer: ReturnType<typeof setTimeout> | null = null;

	function publish() {
		opts.setVisual({ offsetX, dragging });
	}

	function finishTracking() {
		tracking = false;
		pointerId = null;
		decidedHorizontal = false;
	}

	function onPointerDown(e: PointerEvent) {
		// A swipe is a finger's gesture; a mouse has the "…" menu, and a drag with it
		// would fight text selection and the card's own click.
		if (e.pointerType === 'mouse') return;
		if (tracking) return;
		if (!canLeft() && !canRight()) return;
		justDragged = false;
		// Keep the pointer until we can identify its direction, but do not promote
		// the card to a transformed layer yet. On iOS, transforming a card before
		// a vertical pan is classified interrupts its nested native scroll.
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		pointerId = e.pointerId;
		startX = e.clientX;
		startY = e.clientY;
		tracking = true;
		dragging = false;
		decidedHorizontal = false;
	}

	function onPointerMove(e: PointerEvent) {
		if (!tracking || e.pointerId !== pointerId) return;
		const dx = e.clientX - startX;
		const dy = e.clientY - startY;
		if (!decidedHorizontal) {
			if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
			const isHorizontal = Math.abs(dx) > Math.abs(dy);
			const directionAllowed = dx < 0 ? canLeft() : canRight();
			if (!isHorizontal || !directionAllowed) {
				(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
				finishTracking();
				return;
			}

			decidedHorizontal = true;
			// Only horizontal swipes opt into visual transform/compositing.
			dragging = true;
		}

		e.preventDefault();
		const minX = canLeft() ? -120 : 0;
		const maxX = canRight() ? 120 : 0;
		offsetX = Math.max(minX, Math.min(maxX, dx));
		publish();
	}

	function onPointerUp(e: PointerEvent) {
		if (!tracking || e.pointerId !== pointerId) return;
		finishTracking();
		if (!dragging) return;

		const wasDrag = Math.abs(offsetX) >= threshold;
		const moved = Math.abs(offsetX) > 5;
		dragging = false;

		if (wasDrag) {
			if (offsetX < 0 && canLeft()) {
				offsetX = -300;
				publish();
				opts.onSwipeLeft();
			} else if (offsetX > 0 && canRight()) {
				offsetX = 300;
				publish();
				opts.onSwipeRight();
			} else {
				offsetX = 0;
				publish();
			}
		} else {
			offsetX = 0;
			publish();
		}

		if (moved) {
			e.stopPropagation();
			justDragged = true;
			dragResetTimer = setTimeout(() => {
				justDragged = false;
			}, 50);
		}
	}

	function onPointerCancel(e: PointerEvent) {
		if (e.pointerId === pointerId) cancel();
	}

	function cancel() {
		finishTracking();
		if (!dragging) return;
		dragging = false;
		offsetX = 0;
		publish();
	}

	return {
		onPointerDown,
		onPointerMove,
		onPointerUp,
		onPointerCancel,
		cancel,
		wasDrag: () => justDragged,
		getOffsetX: () => offsetX,
		isDragging: () => dragging,
		dispose: () => {
			if (dragResetTimer !== null) clearTimeout(dragResetTimer);
			dragResetTimer = null;
		}
	};
}

/** Inline transform style for a swiping card. */
export function cardSwipeStyle(offsetX: number, dragging: boolean): string {
	const transform =
		offsetX !== 0 || dragging ? `transform: translate3d(${offsetX}px, 0, 0);` : 'transform: none;';
	const willChange = offsetX !== 0 || dragging ? 'will-change: transform;' : '';
	const reducedMotion =
		typeof window !== 'undefined' &&
		window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
	const transition =
		dragging || reducedMotion
			? 'transition: none;'
			: 'transition: transform 0.25s cubic-bezier(0.2, 0.9, 0.3, 1), box-shadow 0.2s;';
	return `${transform} ${willChange} ${transition}`;
}
