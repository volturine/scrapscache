// Keyboard focus after an action takes a card out of the list, or to another place in it.
// The element that held focus goes with the card, and the page was left with none: the
// next Tab then started from the top.
import { tick } from 'svelte';

/** The last thing pressed was a mouse button or the screen, not a key. */
let pointerLast = false;
if (typeof window !== 'undefined') {
	window.addEventListener('pointerdown', () => (pointerLast = true), true);
	window.addEventListener('keydown', () => (pointerLast = false), true);
}

/**
 * Whether the keyboard is in use: what a click or a tap leaves behind is not moved.
 * `:focus-visible` cannot tell: it also matches a menu that a tap opened, and in
 * Firefox not one that a key opened after a click.
 */
export function keyboardFocused(): boolean {
	return !pointerLast && document.activeElement !== document.body;
}

/** The views that were opened before stay in the page, hidden. */
function shown<T extends Element>(selector: string): T[] {
	return [...document.querySelectorAll<T>(selector)].filter((el) => !el.closest('[hidden]'));
}

/** By note: one in two columns of a board has its first card stand for it. */
function shownCards(): Map<string, HTMLElement> {
	const cards = new Map<string, HTMLElement>();
	for (const el of shown<HTMLElement>('[data-note-open]')) {
		const id = el.dataset.noteOpen!;
		if (!cards.has(id)) cards.set(id, el);
	}
	return cards;
}

/**
 * Once the page has settled, focus the first of these cards that is shown, or any card,
 * or what an empty list offers instead. Under an open note none of them can take focus,
 * so the note gets it. Focus that has found a place already stays.
 */
export async function focusFirstCard(ids: readonly string[]): Promise<void> {
	await tick();
	if (document.activeElement && document.activeElement !== document.body) return;
	const cards = shownCards();
	const id = ids.find((candidate) => cards.has(candidate));
	const target = [
		id !== undefined ? cards.get(id) : cards.values().next().value,
		...shown<HTMLElement>('main :is(button, a[href]), [role="dialog"][aria-modal="true"]')
	].find((el) => el && !el.closest('[inert]'));
	target?.focus({ preventScroll: true });
}

/**
 * Call before an action on these cards, and the function it returns after it: focus goes
 * to the card itself where it is still shown, else to the next one, else the one before.
 */
export function holdCardFocus(ids: readonly string[]): () => void {
	const order = [...shownCards().keys()];
	const at = order.findIndex((id) => ids.includes(id));
	if (at === -1 || !keyboardFocused()) return () => {};
	const nearest = [...order.slice(at), ...order.slice(0, at).reverse()];
	return () => void focusFirstCard(nearest);
}
