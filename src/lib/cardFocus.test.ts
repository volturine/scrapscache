import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusFirstCard, holdCardFocus } from './cardFocus';

const card = (id: string) => document.querySelector<HTMLElement>(`main [data-note-open="${id}"]`)!;

describe('holdCardFocus', () => {
	beforeEach(() => {
		document.body.innerHTML = `
			<div hidden><button data-note-open="hidden"></button></div>
			<main>${['a', 'b', 'c'].map((id) => `<button data-note-open="${id}"></button>`).join('')}
			<button id="other"></button></main>`;
	});

	afterEach(() => {
		document.body.innerHTML = '';
	});

	it('goes to the next card when the card went, and to the one before from the last', async () => {
		card('b').focus();
		let refocus = holdCardFocus(['b']);
		card('b').remove();
		refocus();
		await vi.waitFor(() => expect(document.activeElement).toBe(card('c')));

		refocus = holdCardFocus(['c']);
		card('c').remove();
		refocus();
		await vi.waitFor(() => expect(document.activeElement).toBe(card('a')));
	});

	it('goes to what an empty list offers when no card is left', async () => {
		card('a').focus();
		const refocus = holdCardFocus(['a', 'b', 'c']);
		for (const id of ['a', 'b', 'c']) card(id).remove();
		refocus();
		await vi.waitFor(() => expect(document.activeElement).toBe(document.getElementById('other')));
	});

	it('leaves focus alone after a tap, even where the menu it opened looks focused by key', async () => {
		card('b').focus();
		card('b').dispatchEvent(new Event('pointerdown', { bubbles: true }));
		let refocus = holdCardFocus(['b']);
		card('b').remove();
		refocus();
		await new Promise((done) => setTimeout(done));
		expect(document.activeElement).toBe(document.body);

		card('a').focus();
		card('a').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		refocus = holdCardFocus(['a']);
		card('a').remove();
		refocus();
		await vi.waitFor(() => expect(document.activeElement).toBe(card('c')));
	});

	it('leaves focus that found a place of its own', async () => {
		card('b').focus();
		const refocus = holdCardFocus(['b']);
		document.getElementById('other')!.focus();
		card('b').remove();
		refocus();
		await new Promise((done) => setTimeout(done));
		expect(document.activeElement).toBe(document.getElementById('other'));
	});

	it('gives the note open over the cards the keyboard, as they cannot take it', async () => {
		document.querySelector('main')!.setAttribute('inert', '');
		document.body.insertAdjacentHTML(
			'beforeend',
			'<div role="dialog" aria-modal="true" tabindex="-1"></div>'
		);
		await focusFirstCard(['b']);
		expect(document.activeElement).toBe(document.querySelector('[role="dialog"]'));
	});

	it('goes to the first card of a note that is in two columns of a board', async () => {
		const main = document.querySelector('main')!;
		main.insertAdjacentHTML('beforeend', '<button data-note-open="b"></button>');
		await focusFirstCard(['b']);
		expect(document.activeElement).toBe(card('b'));
	});
});
