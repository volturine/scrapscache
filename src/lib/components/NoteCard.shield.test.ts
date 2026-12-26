import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { selectionStore } from '#lib/stores/selection.svelte.js';
import NoteCard from './NoteCard.svelte';
import { slotRecipes } from '../../../panda/recipes';

const PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function note(partial: Partial<Note> = {}): Note {
	return {
		id: 'note-1',
		title: 'Trip',
		// The body carries a link, so the card renders a link preview over it.
		body: 'https://webassembly.org/',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: [],
		images: [{ id: 'photo-1', mime: 'image/png', dataUrl: PNG, name: 'map.png', createdAt: 1 }],
		...partial
	};
}

/** The element a finger lands on anywhere over a card's content. */
function shield(): HTMLElement {
	const found = document.querySelector('[data-card-shield]');
	if (!found) throw new Error('card has no shield');
	return found as HTMLElement;
}

async function pointer(target: Element, type: string, x: number, y: number) {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.assign(event, { pointerType: 'touch', pointerId: 1, clientX: x, clientY: y });
	await fireEvent(target, event);
}

describe('NoteCard content shield', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		notesStore.notes = [note()];
		notesStore.labels = [];
	});

	afterEach(() => {
		vi.runOnlyPendingTimers();
		vi.useRealTimers();
		selectionStore.clear();
		notesStore.notes = [];
		vi.restoreAllMocks();
	});

	it('covers links and photos so a press over them still swipes the card', async () => {
		const archive = vi.spyOn(notesStore, 'toggleArchive').mockImplementation(() => {});
		render(NoteCard, { props: { note: note(), onOpen: vi.fn() } });
		// The link preview and photo are behind the shield, never pressed directly.
		expect(screen.getByText('webassembly.org')).toBeTruthy();

		const surface = shield();
		await pointer(surface, 'pointerdown', 300, 100);
		await pointer(surface, 'pointermove', 200, 104);
		await pointer(surface, 'pointerup', 200, 104);

		// Committed immediately on gesture completion (no timer delay).
		expect(archive).toHaveBeenCalledWith('note-1');
	});

	it('never deletes forever on a right swipe in Trash, while left swipe restores', async () => {
		const del = vi.spyOn(notesStore, 'deleteNoteForever').mockResolvedValue();
		const restore = vi.spyOn(notesStore, 'restoreNote').mockImplementation(() => {});
		const trashed = note({ trashed: true, trashedAt: 1 });
		notesStore.notes = [trashed];
		render(NoteCard, { props: { note: trashed, onOpen: vi.fn() } });

		const surface = shield();
		await pointer(surface, 'pointerdown', 100, 100);
		await pointer(surface, 'pointermove', 220, 102);
		await pointer(surface, 'pointerup', 220, 102);
		vi.advanceTimersByTime(300);
		expect(del).not.toHaveBeenCalled();

		await pointer(surface, 'pointerdown', 300, 100);
		await pointer(surface, 'pointermove', 180, 102);
		await pointer(surface, 'pointerup', 180, 102);
		expect(restore).toHaveBeenCalledWith('note-1');
	});

	it('disables card swipes while select mode is active', async () => {
		const archive = vi.spyOn(notesStore, 'toggleArchive').mockImplementation(() => {});
		const trash = vi.spyOn(notesStore, 'trashNote').mockImplementation(() => {});
		selectionStore.toggle('other');
		render(NoteCard, { props: { note: note(), onOpen: vi.fn() } });

		const surface = shield();
		await pointer(surface, 'pointerdown', 300, 100);
		await pointer(surface, 'pointermove', 180, 102);
		await pointer(surface, 'pointerup', 180, 102);
		await pointer(surface, 'pointerdown', 100, 100);
		await pointer(surface, 'pointermove', 220, 102);
		await pointer(surface, 'pointerup', 220, 102);
		vi.advanceTimersByTime(300);

		expect(archive).not.toHaveBeenCalled();
		expect(trash).not.toHaveBeenCalled();
	});

	it('opens the note when the click lands on the shield rather than dragging', async () => {
		const onOpen = vi.fn();
		render(NoteCard, { props: { note: note(), onOpen } });

		await fireEvent.click(shield());

		expect(onOpen).toHaveBeenCalledWith('note-1');
	});

	it('leaves nothing inside the preview to click, focus or drag', () => {
		render(NoteCard, { props: { note: note(), onOpen: vi.fn() } });

		const content = document.querySelector('[data-card-shield]')
			?.previousElementSibling as HTMLElement;
		expect(content.querySelector('button')).toBeNull();
		expect(content.querySelector('a')).toBeNull();
		// The card body still reads as text for assistive technology.
		expect(content.textContent).toContain('webassembly.org');
	});
});

describe('NoteCard gallery scrolling', () => {
	afterEach(() => {
		notesStore.notes = [];
	});

	it('clips long previews without an inner vertical scroller so vertical pans scroll the gallery', () => {
		render(NoteCard, { props: { note: note({ images: [] }), onOpen: vi.fn() } });
		const clip = document.querySelector('[data-card-body-clip]') as HTMLElement;

		expect(clip).toBeTruthy();
		expect(clip.className).toMatch(/ov-y_hidden/);
		expect(clip.className).not.toMatch(/ov-y_auto/);
		expect(clip.className).toMatch(/tch-a_pan-y/);
		expect(clip.classList.contains('scrollable')).toBe(false);
	});

	it('lets a vertical swipe on the tag row scroll the gallery', () => {
		expect(slotRecipes.noteCard.base?.labelsRow?.touchAction).toBe('pan-x pan-y pinch-zoom');
	});
});
