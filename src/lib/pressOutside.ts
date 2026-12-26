/** How long after its pointerup a press may still deliver its click. */
const CLICK_AFTER_UP_MS = 500;

/**
 * Swallow the click that ends the press `pointerId`, wherever it lands. The swallow
 * gives way to the next press or key, to the press being cancelled (it turned into
 * a scroll), and shortly after the press ends without a click.
 */
function swallowNextClick(pointerId: number) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	function swallow(e: MouseEvent) {
		e.preventDefault();
		e.stopImmediatePropagation();
		stop();
	}
	function ended(e: PointerEvent) {
		if (e.pointerId !== pointerId) return;
		if (e.type === 'pointercancel') stop();
		else timer = setTimeout(stop, CLICK_AFTER_UP_MS);
	}
	function stop() {
		clearTimeout(timer);
		window.removeEventListener('click', swallow, true);
		window.removeEventListener('pointerdown', stop, true);
		window.removeEventListener('keydown', stop, true);
		window.removeEventListener('pointerup', ended, true);
		window.removeEventListener('pointercancel', ended, true);
	}
	window.addEventListener('click', swallow, true);
	window.addEventListener('pointerdown', stop, true);
	window.addEventListener('keydown', stop, true);
	window.addEventListener('pointerup', ended, true);
	window.addEventListener('pointercancel', ended, true);
}

/**
 * Call `onPress` for a press outside an open menu, whose parts `inside` names. The tap
 * that closes a menu must not also open the note under the finger, nor start a hold,
 * swipe or drag on it; a mouse click elsewhere goes through, as it does outside any menu.
 */
export function onPressOutside(
	inside: () => (Element | null)[],
	onPress: (event: PointerEvent) => void
): () => void {
	function onPointerDown(e: PointerEvent) {
		const target = e.target as Node | null;
		if (inside().some((part) => part?.contains(target))) return;
		onPress(e);
		if (e.pointerType !== 'mouse') {
			e.stopPropagation();
			swallowNextClick(e.pointerId);
		}
	}
	window.addEventListener('pointerdown', onPointerDown, true);
	return () => window.removeEventListener('pointerdown', onPointerDown, true);
}
