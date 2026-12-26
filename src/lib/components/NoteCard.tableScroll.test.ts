import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import NoteCard from './NoteCard.svelte';
import { testNote } from '../../tests/notes';

function note(): Note {
	return testNote({
		id: 'note-1',
		title: 'Wide table',
		body: [
			'| one | two | three | four | five |',
			'| --- | --- | --- | --- | --- |',
			'| a | b | c | d | e |'
		].join('\n'),
		images: []
	});
}

function pointer(type: string, x: number, y: number, pointerType = 'touch') {
	return new PointerEvent(type, {
		bubbles: true,
		cancelable: true,
		pointerId: 1,
		pointerType,
		clientX: x,
		clientY: y
	});
}

describe('NoteCard gallery table scroll', () => {
	beforeEach(() => {
		notesStore.notes = [note()];
		notesStore.labels = [];
	});

	afterEach(() => {
		notesStore.notes = [];
	});

	it('scrolls a wide table sideways and does not open the note', () => {
		const onOpen = vi.fn();
		render(NoteCard, { props: { note: note(), onOpen } });
		const scroll = document.querySelector('[data-markdown-table-container]') as HTMLElement;
		Object.defineProperty(scroll, 'scrollWidth', { configurable: true, get: () => 400 });
		Object.defineProperty(scroll, 'clientWidth', { configurable: true, get: () => 120 });
		document.elementsFromPoint = () => [scroll];

		const card = screen.getByRole('button', { name: 'Open Wide table' });
		card.dispatchEvent(pointer('pointerdown', 80, 40));
		card.dispatchEvent(pointer('pointermove', 40, 42));
		card.dispatchEvent(pointer('pointerup', 40, 42));
		fireEvent.click(card);

		expect(scroll.scrollLeft).toBe(40);
		expect(onOpen).not.toHaveBeenCalled();
	});

	it('scrolls the table with a horizontal wheel', () => {
		render(NoteCard, { props: { note: note(), onOpen: vi.fn() } });
		const scroll = document.querySelector('[data-markdown-table-container]') as HTMLElement;
		Object.defineProperty(scroll, 'scrollWidth', { configurable: true, get: () => 400 });
		Object.defineProperty(scroll, 'clientWidth', { configurable: true, get: () => 120 });
		document.elementsFromPoint = () => [scroll];

		const card = screen.getByRole('button', { name: 'Open Wide table' });
		const wheel = new WheelEvent('wheel', {
			bubbles: true,
			cancelable: true,
			deltaX: 30,
			deltaY: 0,
			clientX: 80,
			clientY: 40
		});
		card.dispatchEvent(wheel);

		expect(scroll.scrollLeft).toBe(30);
		expect(wheel.defaultPrevented).toBe(true);
	});

	it('drags the visible table scrollbar without opening or swiping the card', () => {
		const onOpen = vi.fn();
		const trash = vi.spyOn(notesStore, 'trashNote').mockImplementation(() => {});
		render(NoteCard, { props: { note: note(), onOpen } });
		const scroll = document.querySelector('[data-markdown-table-container]') as HTMLElement;
		const bar = document.querySelector('.markdown-table-hscroll') as HTMLElement;
		expect(bar).toBeTruthy();
		Object.defineProperty(scroll, 'scrollWidth', { configurable: true, get: () => 400 });
		Object.defineProperty(scroll, 'clientWidth', { configurable: true, get: () => 100 });
		Object.defineProperty(bar, 'clientWidth', { configurable: true, get: () => 128 });
		vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({
			left: 0,
			right: 128,
			top: 0,
			bottom: 6,
			width: 128,
			height: 6,
			x: 0,
			y: 0,
			toJSON: () => ({})
		});
		document.elementsFromPoint = () => [bar];

		const card = screen.getByRole('button', { name: 'Open Wide table' });
		card.dispatchEvent(pointer('pointerdown', 14, 3));
		card.dispatchEvent(pointer('pointermove', 64, 3));
		card.dispatchEvent(pointer('pointerup', 64, 3));
		fireEvent.click(card);

		expect(scroll.scrollLeft).toBeGreaterThan(0);
		expect(onOpen).not.toHaveBeenCalled();
		expect(trash).not.toHaveBeenCalled();
	});

	it('pans a wide code block sideways without opening the note', () => {
		const onOpen = vi.fn();
		const codeNote: Note = {
			...note(),
			title: 'Wide code',
			body: '```ts\nconst veryLongLine = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";\n```'
		};
		notesStore.notes = [codeNote];
		render(NoteCard, { props: { note: codeNote, onOpen } });
		const code = document.querySelector('[data-markdown-code-block]') as HTMLElement;
		Object.defineProperty(code, 'scrollWidth', { configurable: true, get: () => 500 });
		Object.defineProperty(code, 'clientWidth', { configurable: true, get: () => 150 });
		document.elementsFromPoint = () => [code];

		const card = screen.getByRole('button', { name: 'Open Wide code' });
		card.dispatchEvent(pointer('pointerdown', 120, 40));
		card.dispatchEvent(pointer('pointermove', 60, 41));
		card.dispatchEvent(pointer('pointerup', 60, 41));
		fireEvent.click(card);

		expect(code.scrollLeft).toBe(60);
		expect(onOpen).not.toHaveBeenCalled();
	});

	it('leaves the swipe of a hidden preview to the card, whatever table is under it', () => {
		const hidden = { ...note(), secret: true };
		notesStore.notes = [hidden];
		render(NoteCard, { props: { note: hidden, onOpen: vi.fn() } });
		const scroll = document.querySelector('[data-markdown-table-container]') as HTMLElement;
		Object.defineProperty(scroll, 'scrollWidth', { configurable: true, get: () => 400 });
		Object.defineProperty(scroll, 'clientWidth', { configurable: true, get: () => 120 });
		document.elementsFromPoint = () => [scroll];

		const card = screen.getByRole('button', { name: 'Open Wide table' });
		card.dispatchEvent(pointer('pointerdown', 80, 40));
		card.dispatchEvent(pointer('pointermove', 40, 42));
		card.dispatchEvent(pointer('pointerup', 40, 42));

		expect(scroll.scrollLeft).toBe(0);
	});

	it.each([
		{ pointerType: 'mouse', panned: 40, opened: 0 },
		// The browser pans the row itself, and takes the click with it.
		{ pointerType: 'touch', panned: 0, opened: 1 }
	])(
		'keeps a $pointerType drag on a wide tag row off the card',
		({ pointerType, panned, opened }) => {
			const onOpen = vi.fn();
			const archive = vi.spyOn(notesStore, 'toggleArchive').mockImplementation(() => {});
			notesStore.labels = [{ id: 'work', name: 'Work' }] as typeof notesStore.labels;
			render(NoteCard, { props: { note: { ...note(), secret: true, labels: ['work'] }, onOpen } });
			const tag = screen.getByText('Work');
			const row = tag.closest('[data-card-hscroll]') as HTMLElement;
			Object.defineProperty(row, 'scrollWidth', { configurable: true, get: () => 400 });
			Object.defineProperty(row, 'clientWidth', { configurable: true, get: () => 120 });

			tag.dispatchEvent(pointer('pointerdown', 180, 40, pointerType));
			tag.dispatchEvent(pointer('pointermove', 140, 42, pointerType));
			tag.dispatchEvent(pointer('pointerup', 40, 42, pointerType));
			fireEvent.click(tag);

			expect(row.scrollLeft).toBe(panned);
			expect(onOpen).toHaveBeenCalledTimes(opened);
			expect(archive).not.toHaveBeenCalled();
		}
	);
});
