import { render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { uiStore } from '#lib/stores/ui.svelte.js';
import MasonryGrid from './MasonryGrid.svelte';

function note(id: string, updatedAt = 1): Note {
	return {
		id,
		title: id,
		body: 'Body',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt,
		reminder: null,
		labels: []
	};
}

const notes = [note('a'), note('b'), note('c')];

/** The grid's width, the font in use, and the card heights the browser would report. */
let gridWidth = 1200;
let fontLoaded = false;
function cardHeight(id: string): number {
	return (gridWidth > 1000 ? 100 : 180) + (fontLoaded ? 20 : 0) + id.charCodeAt(0) - 96;
}

class FontsStub extends EventTarget {
	status: FontFaceSetLoadStatus = 'loaded';
	ready = Promise.resolve(this as unknown as FontFaceSet);
}
let fonts: FontsStub;

const observers: Array<(entries: ResizeObserverEntry[]) => void> = [];

function wrappers(): HTMLElement[] {
	return Array.from(document.querySelectorAll<HTMLElement>('[data-note-height]'));
}

async function nextFrame() {
	await new Promise((resolve) => requestAnimationFrame(resolve));
	await tick();
}

function resize() {
	for (const callback of observers) callback([]);
}

beforeEach(() => {
	gridWidth = 1200;
	fontLoaded = false;
	observers.length = 0;
	fonts = new FontsStub();
	Object.defineProperty(document, 'fonts', { value: fonts, configurable: true });
	vi.stubGlobal(
		'ResizeObserver',
		class {
			constructor(callback: (entries: ResizeObserverEntry[]) => void) {
				observers.push(callback);
			}
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => gridWidth);
	vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
		this: HTMLElement
	) {
		const id = this.dataset.noteHeight;
		const height = id ? cardHeight(id) : 0;
		return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height } as DOMRect;
	});
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	delete (document as { fonts?: unknown }).fonts;
	notesStore.notes = [];
});

describe('MasonryGrid offscreen cards', () => {
	it('skips a card only after measuring it, at its measured height', async () => {
		render(MasonryGrid, { props: { notes, onOpen: () => {} } });

		// Nothing is skipped before the first measurement, so every card lays out.
		expect(wrappers().map((el) => el.style.contentVisibility)).toEqual(['', '', '']);

		await nextFrame();

		for (const el of wrappers()) {
			expect(el.style.contentVisibility).toBe('auto');
			expect(el.style.containIntrinsicSize).toBe(`auto ${cardHeight(el.dataset.noteHeight!)}px`);
		}
	});

	it("leaves the slot's room for the select check out of the height a skipped card stands at", async () => {
		// In the browser each slot has top padding for the check that hangs over a card's corner.
		const computed = window.getComputedStyle;
		vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
			const style = computed(element, pseudo);
			if (!(element instanceof HTMLElement) || !element.dataset.noteHeight) return style;
			return new Proxy(style, {
				get: (target, key) => (key === 'paddingTop' ? '12px' : Reflect.get(target, key))
			});
		});
		render(MasonryGrid, { props: { notes, onOpen: () => {} } });
		await nextFrame();

		for (const el of wrappers()) {
			expect(el.style.containIntrinsicSize).toBe(
				`auto ${cardHeight(el.dataset.noteHeight!) - 12}px`
			);
		}
	});

	it('un-skips and re-measures every card synchronously in the same ResizeObserver turn on width change (F12)', async () => {
		render(MasonryGrid, { props: { notes, onOpen: () => {} } });
		await nextFrame();
		expect(wrappers()[0].style.containIntrinsicSize).toBe('auto 101px');

		const observedVisibilityDuringMeasure: string[] = [];
		vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
			this: HTMLElement
		) {
			const id = this.dataset.noteHeight;
			if (id) observedVisibilityDuringMeasure.push(this.style.contentVisibility);
			const height = id ? cardHeight(id) : 0;
			return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height } as DOMRect;
		});

		gridWidth = 700;
		resize();
		await tick();
		// Cards were unskipped during measurement and immediately settled at the new heights with no overlap frame.
		expect(observedVisibilityDuringMeasure.slice(0, 3)).toEqual(['', '', '']);
		expect(wrappers().map((el) => el.style.contentVisibility)).toEqual(['auto', 'auto', 'auto']);
		expect(wrappers().map((el) => el.style.containIntrinsicSize)).toEqual([
			'auto 181px',
			'auto 182px',
			'auto 183px'
		]);
	});

	it('renders every card again when a web font arrives', async () => {
		render(MasonryGrid, { props: { notes, onOpen: () => {} } });
		await nextFrame();
		expect(wrappers()[0].style.containIntrinsicSize).toBe('auto 101px');

		// WebKit tells when a font starts to load, and may never send 'loadingdone'.
		fonts.dispatchEvent(new Event('loading'));
		fontLoaded = true;
		await fonts.ready;
		await tick();
		expect(wrappers().map((el) => el.style.contentVisibility)).toEqual(['', '', '']);

		await nextFrame();
		expect(wrappers().map((el) => el.style.containIntrinsicSize)).toEqual([
			'auto 121px',
			'auto 122px',
			'auto 123px'
		]);
	});

	it('stops listening for fonts once unmounted', async () => {
		const { unmount } = render(MasonryGrid, { props: { notes, onOpen: () => {} } });
		await nextFrame();
		unmount();

		const spy = vi.spyOn(window, 'requestAnimationFrame');
		fonts.dispatchEvent(new Event('loading'));
		await fonts.ready;
		expect(spy).not.toHaveBeenCalled();
	});

	it('lays a changed note out again before skipping it', async () => {
		const { rerender } = render(MasonryGrid, { props: { notes, onOpen: () => {} } });
		await nextFrame();
		expect(wrappers().every((el) => el.style.contentVisibility === 'auto')).toBe(true);

		await rerender({ notes: [note('a', 2), note('b'), note('c')], onOpen: () => {} });
		const byId = (id: string) => wrappers().find((el) => el.dataset.noteHeight === id)!;
		expect(byId('a').style.contentVisibility).toBe('');
		expect(byId('b').style.contentVisibility).toBe('auto');
		expect(byId('c').style.contentVisibility).toBe('auto');

		// The next measurement records the new revision and skips the card again.
		resize();
		await tick();
		expect(byId('a').style.contentVisibility).toBe('auto');
	});

	it('keeps measuring in place while the width holds', async () => {
		render(MasonryGrid, { props: { notes, onOpen: () => {} } });
		await nextFrame();

		const spy = vi.spyOn(window, 'requestAnimationFrame');
		resize();
		await tick();
		expect(spy).not.toHaveBeenCalled();
		expect(wrappers().every((el) => el.style.contentVisibility === 'auto')).toBe(true);
	});

	it('keeps the same DOM node for existing cards when new notes are prepended (C9)', async () => {
		const { rerender } = render(MasonryGrid, { props: { notes: [note('a')], onOpen: () => {} } });
		await nextFrame();
		const firstArticle = document.querySelector('article');
		expect(firstArticle).toBeTruthy();

		await rerender({ notes: [note('b'), note('a')], onOpen: () => {} });
		await nextFrame();
		await rerender({ notes: [note('c'), note('b'), note('a')], onOpen: () => {} });
		await nextFrame();

		const aWrapper = wrappers().find((el) => el.dataset.noteHeight === 'a')!;
		expect(aWrapper.querySelector('article')).toBe(firstArticle);
	});

	it('does not overwrite measured heights with 0 or -12px while hidden (C10)', async () => {
		const computed = window.getComputedStyle;
		vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
			const style = computed(element, pseudo);
			if (!(element instanceof HTMLElement) || !element.dataset.noteHeight) return style;
			return new Proxy(style, {
				get: (target, key) => (key === 'paddingTop' ? '12px' : Reflect.get(target, key))
			});
		});
		render(MasonryGrid, { props: { notes, onOpen: () => {} } });
		await nextFrame();
		const before = wrappers().map((el) => el.style.containIntrinsicSize);
		expect(before).toEqual(['auto 89px', 'auto 90px', 'auto 91px']);

		// Simulate view hidden (display: none -> clientWidth 0 and bounding rect height 0).
		gridWidth = 0;
		const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			right: 0,
			bottom: 0,
			width: 0,
			height: 0
		} as DOMRect);
		resize();
		await nextFrame();

		expect(wrappers().map((el) => el.style.containIntrinsicSize)).toEqual(before);

		// Restoring visibility keeps the heights intact.
		rectSpy.mockRestore();
		gridWidth = 1200;
		resize();
		await tick();
		expect(wrappers().map((el) => el.style.containIntrinsicSize)).toEqual(before);
	});

	it('re-measures a card when its photo hydrates even if updatedAt did not change (C11)', async () => {
		const initial: Note = {
			...note('a', 1),
			images: [{ id: 'p1', mime: 'image/png', dataUrl: '', name: 'pic.png', createdAt: 1 }]
		};
		const { rerender } = render(MasonryGrid, {
			props: { notes: [initial, note('b'), note('c')], onOpen: () => {} }
		});
		await nextFrame();
		const byId = (id: string) => wrappers().find((el) => el.dataset.noteHeight === id)!;
		expect(byId('a').style.contentVisibility).toBe('auto');

		const hydrated: Note = {
			...initial,
			images: [
				{
					id: 'p1',
					mime: 'image/png',
					dataUrl: 'data:image/png;base64,AAAA',
					name: 'pic.png',
					createdAt: 1
				}
			]
		};
		await rerender({ notes: [hydrated, note('b'), note('c')], onOpen: () => {} });
		// Unskipped immediately until re-measured, then automatically re-measured on next frame.
		expect(byId('a').style.contentVisibility).toBe('');
		await nextFrame();
		expect(byId('a').style.contentVisibility).toBe('auto');
	});

	it('accounts for the open desktop sidebar on initial render before clientWidth arrives (C22)', () => {
		gridWidth = 0;
		uiStore.sidebarOpen = true;
		const originalInnerWidth = window.innerWidth;
		Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
		try {
			render(MasonryGrid, { props: { notes, onOpen: () => {} } });
			// 1280 - 256 (sidebar) - 32 (feed padding) = 992 -> 4 columns (not 5).
			expect(wrappers()[0].style.width).toContain('/ 4');
		} finally {
			Object.defineProperty(window, 'innerWidth', {
				value: originalInnerWidth,
				configurable: true
			});
		}
	});
});
