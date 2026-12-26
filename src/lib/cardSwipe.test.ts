import { afterEach, describe, expect, it, vi } from 'vitest';
import { cardSwipeStyle, createCardSwipe } from './cardSwipe';

const originalMatchMedia = window.matchMedia;

afterEach(() => {
	window.matchMedia = originalMatchMedia;
});

function makePointer(type: string, x: number, y: number, target: HTMLElement): PointerEvent {
	const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
	Object.assign(event, {
		pointerType: 'touch',
		pointerId: 1,
		clientX: x,
		clientY: y
	});
	Object.defineProperty(event, 'currentTarget', { value: target, configurable: true });
	return event;
}

describe('cardSwipeStyle', () => {
	it('returns to rest without animation when reduced motion is requested', () => {
		window.matchMedia = vi.fn().mockReturnValue({ matches: true });

		expect(cardSwipeStyle(0, false)).toContain('transition: none;');
	});

	it('keeps the return animation when reduced motion is not requested', () => {
		window.matchMedia = vi.fn().mockReturnValue({ matches: false });

		expect(cardSwipeStyle(0, false)).toContain('transition: transform 0.25s');
	});
});

describe('createCardSwipe', () => {
	function makeEl(): HTMLElement {
		const el = document.createElement('div');
		el.setPointerCapture = vi.fn();
		el.releasePointerCapture = vi.fn();
		return el;
	}

	it('commits a swipe immediately on pointerup without waiting on a timer', () => {
		const onSwipeLeft = vi.fn();
		const onSwipeRight = vi.fn();
		const swipe = createCardSwipe({
			onSwipeLeft,
			onSwipeRight,
			setVisual: () => {}
		});
		const el = makeEl();

		swipe.onPointerDown(makePointer('pointerdown', 200, 40, el));
		swipe.onPointerMove(makePointer('pointermove', 100, 42, el));
		swipe.onPointerUp(makePointer('pointerup', 100, 42, el));
		// Even immediate teardown after pointerup cannot drop a committed swipe.
		swipe.dispose();

		expect(onSwipeLeft).toHaveBeenCalledTimes(1);
		expect(onSwipeRight).not.toHaveBeenCalled();
	});

	it('blocks a disabled swipe direction while keeping the other direction active', () => {
		const onSwipeLeft = vi.fn();
		const onSwipeRight = vi.fn();
		const visuals: Array<{ offsetX: number; dragging: boolean }> = [];
		const swipe = createCardSwipe({
			onSwipeLeft,
			onSwipeRight,
			canSwipeRight: () => false,
			setVisual: (s) => visuals.push(s)
		});
		const el = makeEl();

		swipe.onPointerDown(makePointer('pointerdown', 100, 40, el));
		swipe.onPointerMove(makePointer('pointermove', 220, 42, el));
		swipe.onPointerUp(makePointer('pointerup', 220, 42, el));

		expect(onSwipeRight).not.toHaveBeenCalled();
		expect(visuals).toEqual([]);

		// Leftward swipe still commits immediately.
		swipe.onPointerDown(makePointer('pointerdown', 200, 40, el));
		swipe.onPointerMove(makePointer('pointermove', 90, 42, el));
		swipe.onPointerUp(makePointer('pointerup', 90, 42, el));

		expect(onSwipeLeft).toHaveBeenCalledTimes(1);
		swipe.dispose();
	});

	it('does not track or fire swipes when both directions are disabled', () => {
		const onSwipeLeft = vi.fn();
		const onSwipeRight = vi.fn();
		const swipe = createCardSwipe({
			onSwipeLeft,
			onSwipeRight,
			canSwipeLeft: () => false,
			canSwipeRight: () => false,
			setVisual: () => {}
		});
		const el = makeEl();

		swipe.onPointerDown(makePointer('pointerdown', 200, 40, el));
		swipe.onPointerMove(makePointer('pointermove', 80, 40, el));
		swipe.onPointerUp(makePointer('pointerup', 80, 40, el));

		expect(el.setPointerCapture).not.toHaveBeenCalled();
		expect(onSwipeLeft).not.toHaveBeenCalled();
		expect(onSwipeRight).not.toHaveBeenCalled();
		swipe.dispose();
	});

	it('goes back and ignores the rest of a press that became a hold', () => {
		const onSwipeLeft = vi.fn();
		const setVisual = vi.fn();
		const swipe = createCardSwipe({ onSwipeLeft, onSwipeRight: vi.fn(), setVisual });
		const el = makeEl();

		swipe.onPointerDown(makePointer('pointerdown', 200, 40, el));
		swipe.onPointerMove(makePointer('pointermove', 180, 40, el));
		swipe.cancel();
		expect(swipe.getOffsetX()).toBe(0);
		expect(setVisual).toHaveBeenLastCalledWith({ offsetX: 0, dragging: false });
		swipe.onPointerMove(makePointer('pointermove', 60, 40, el));
		swipe.onPointerUp(makePointer('pointerup', 60, 40, el));

		expect(onSwipeLeft).not.toHaveBeenCalled();
		swipe.dispose();
	});
});
