// Cards rise in when they come to a view. A search only sorts out the ones that were
// already on screen, so its results are there at once.
import { getContext, setContext } from 'svelte';

const KEY = Symbol('cardEntrance');

export function skipCardEntrance(): void {
	setContext(KEY, true);
}

export function cardsRiseIn(): boolean {
	return getContext(KEY) !== true;
}
