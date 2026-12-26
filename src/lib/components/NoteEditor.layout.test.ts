import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '#lib/types.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import NoteEditor from './NoteEditor.svelte';

const PNG =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function note(partial: Partial<Note> = {}): Note {
	return {
		id: 'note-1',
		title: 'Wasm',
		body: 'shopify uses it\nhttps://webassembly.org/',
		color: 'default',
		pinned: false,
		archived: false,
		trashed: false,
		trashedAt: null,
		createdAt: 1,
		updatedAt: 1,
		reminder: null,
		labels: [],
		images: [
			{
				id: 'photo-1',
				mime: 'image/png',
				dataUrl: PNG,
				name: 'who-wins.png',
				createdAt: 1
			}
		],
		...partial
	};
}

beforeEach(() => {
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	notesStore.notes = [];
	notesStore.labels = [];
	document.documentElement.classList.remove('keyboard-open', 'editor-filled', 'editor-expanded');
	document.documentElement.style.removeProperty('--editor-page-bg');
});

describe('NoteEditor Keep-style layout', () => {
	it('docks the merged files-and-links list and the photo strip below the body scroller', async () => {
		notesStore.notes = [note()];
		const { container, getByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		// Previews start collapsed behind the footer-line toggle.
		await fireEvent.click(getByRole('button', { name: 'Show previews' }));

		const scroller = container.querySelector('.note-scrollbar-hidden');
		const filesAndLinks = container.querySelector('[aria-label="Files and links"]');
		const photos = container.querySelector('[aria-label="Photos"]');

		expect(scroller).toBeTruthy();
		expect(filesAndLinks).toBeTruthy();
		expect(photos).toBeTruthy();
		// Both live outside the body scroller, in their own scrollable strips.
		expect(scroller!.contains(filesAndLinks)).toBe(false);
		expect(scroller!.contains(photos)).toBe(false);
		// The body scroller expands to fill available dialog space.
		expect(scroller!.className).toMatch(/flex_1/);
		expect(scroller!.className).toMatch(/ov-y_auto/);
		// URLs share the file rows' vertical list, with the scrollbar hidden.
		expect(filesAndLinks!.className).toMatch(/ov-y_auto/);
		expect(filesAndLinks!.className).toMatch(/note-scrollbar-hidden/);
		expect(filesAndLinks!.className).not.toMatch(/ov-x_auto/);
		expect(photos!.className).toMatch(/ov-x_auto/);
		expect(
			filesAndLinks!.compareDocumentPosition(photos!) & Node.DOCUMENT_POSITION_FOLLOWING
		).toBeTruthy();
	});

	it('stacks multiple links as rows in the merged files-and-links list', async () => {
		notesStore.notes = [
			note({
				body: 'Multiple links:\nhttps://one.example.com\nhttps://two.example.com\nhttps://three.example.com\nhttps://four.example.com'
			})
		];
		const { container, getByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		await fireEvent.click(getByRole('button', { name: 'Show previews' }));

		const scroller = container.querySelector('.note-scrollbar-hidden');
		const title = container.querySelector('textarea[placeholder="Title"]');
		const filesAndLinks = container.querySelector('[aria-label="Files and links"]');

		expect(scroller).toBeTruthy();
		expect(title).toBeTruthy();
		expect(filesAndLinks).toBeTruthy();
		expect(scroller!.contains(title)).toBe(true);
		expect(scroller!.contains(filesAndLinks)).toBe(false);
		expect(filesAndLinks!.children.length).toBe(4);
		// One row each, stacked vertically rather than side by side.
		expect(filesAndLinks!.children[0]!.tagName).toBe('LI');
		expect(
			title!.compareDocumentPosition(filesAndLinks!) & Node.DOCUMENT_POSITION_FOLLOWING
		).toBeTruthy();
	});

	it('keeps the photo strip open without a toggle in fill mode', () => {
		notesStore.notes = [note({ body: '' })];
		const { container, queryByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		// Fill mode forces the panel open, so there is nothing for the toggle to do.
		expect(queryByRole('button', { name: 'Show previews' })).toBeNull();
		expect(queryByRole('button', { name: 'Hide previews' })).toBeNull();
		expect(container.querySelector('[data-preview-panel]')).toBeTruthy();
		expect(container.querySelector('[aria-label="Photos"]')).toBeTruthy();
	});

	it('expands previews as a card that carries its toggle on its top edge', async () => {
		notesStore.notes = [note()];
		const { container, getByRole, queryByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		// Collapsed by default: content hidden, toggle alone in the empty dock
		// right above the footer, so it sits on the footer line.
		const dock = container.querySelector('[data-preview-dock]');
		expect(dock?.nextElementSibling?.tagName).toBe('FOOTER');
		expect(container.querySelector('[data-preview-panel]')).toBeNull();
		expect(container.querySelector('[aria-label="Files and links"]')).toBeNull();
		const show = getByRole('button', { name: 'Show previews' });
		expect(show.getAttribute('aria-expanded')).toBe('false');
		expect(dock!.contains(show)).toBe(true);
		expect(container.querySelector('footer')!.contains(show)).toBe(false);

		await fireEvent.click(show);

		// The card opens inside the same dock, below the toggle, so the toggle
		// rides the card's top edge instead of staying on the footer line.
		const panel = container.querySelector('[data-preview-panel]');
		expect(panel?.parentElement).toBe(dock);
		expect(container.querySelector('[aria-label="Files and links"]')).toBeTruthy();
		const hide = getByRole('button', { name: 'Hide previews' });
		expect(hide.getAttribute('aria-expanded')).toBe('true');
		expect(panel!.contains(hide)).toBe(true);
		// Dock remains at 0 in-flow height so the preview card overlays the note without expanding it.
		expect(dock!.clientHeight).toBe(0);

		await fireEvent.click(hide);

		await waitFor(() => expect(container.querySelector('[data-preview-panel]')).toBeNull());
		expect(queryByRole('button', { name: 'Show previews' })).toBeTruthy();
	});

	it('allows resizing the preview card via the top resize handle', async () => {
		notesStore.notes = [note()];
		const { container, getByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		await fireEvent.click(getByRole('button', { name: 'Show previews' }));

		const slider = getByRole('slider', { name: 'Resize preview panel' });
		expect(slider).toBeTruthy();

		// Initial height defaults to 240
		expect(slider.getAttribute('aria-valuenow')).toBe('240');

		// ArrowUp increases height
		await fireEvent.keyDown(slider, { key: 'ArrowUp' });
		expect(slider.getAttribute('aria-valuenow')).toBe('264');

		// ArrowDown decreases height
		await fireEvent.keyDown(slider, { key: 'ArrowDown' });
		expect(slider.getAttribute('aria-valuenow')).toBe('240');

		// Home sets to minimum height (100)
		await fireEvent.keyDown(slider, { key: 'Home' });
		expect(slider.getAttribute('aria-valuenow')).toBe('100');

		// Enter resets custom height
		await fireEvent.keyDown(slider, { key: 'Enter' });
		expect(slider.getAttribute('aria-valuenow')).toBe('240');
	});

	it('summarises what the collapsed toggle hides', () => {
		notesStore.notes = [note()];
		const { getByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		// One link and one photo in the fixture note.
		expect(getByRole('button', { name: 'Show previews' }).textContent?.replace(/\s/g, '')).toBe(
			'11'
		);
	});

	it('hides the toggle when a note has nothing to preview', () => {
		notesStore.notes = [note({ body: 'Plain note', images: [] })];
		const { queryByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		expect(queryByRole('button', { name: 'Show previews' })).toBeNull();
		expect(queryByRole('button', { name: 'Hide previews' })).toBeNull();
	});

	it('lets the photo strip pan sideways on touch', () => {
		notesStore.notes = [note({ body: '' })];
		const { container } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const photos = container.querySelector('[aria-label="Photos"]')!;
		// The global .scrollable class restricts touch to vertical pans.
		expect(photos.classList.contains('scrollable')).toBe(false);
		expect(photos.className).toMatch(/_pan-x_pan-y/);
	});

	it('toggles the expanded note sheet from the header', async () => {
		notesStore.notes = [note()];
		const { getByRole } = render(NoteEditor, {
			props: { noteId: 'note-1', onClose: () => {} }
		});

		const expand = getByRole('button', { name: 'Expand note' });
		const sheet = getByRole('dialog').parentElement!;
		expect(expand.hasAttribute('aria-pressed')).toBe(false);
		expect(sheet.className).toMatch(/max-w_2xl/);

		await fireEvent.click(expand);

		const shrink = getByRole('button', { name: 'Shrink note' });
		expect(shrink.hasAttribute('aria-pressed')).toBe(false);
		expect(sheet.className).toMatch(/max-w_none/);
		expect(document.documentElement.classList.contains('editor-expanded')).toBe(true);
		expect(document.documentElement.classList.contains('editor-filled')).toBe(true);
	});

	describe('typing-filled document bands', () => {
		const originalMatchMedia = window.matchMedia;
		const originalResizeObserver = globalThis.ResizeObserver;

		function mockPointer(coarse: boolean) {
			window.matchMedia = (query: string) =>
				({
					matches: coarse && query === '(pointer: coarse)',
					media: query,
					onchange: null,
					addEventListener: () => {},
					removeEventListener: () => {},
					addListener: () => {},
					removeListener: () => {},
					dispatchEvent: () => false
				}) as MediaQueryList;
		}

		function mockOverlayWidth(getWidth: () => number) {
			vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
				this: HTMLElement
			) {
				const width = this.hasAttribute('data-editor-overlay') ? getWidth() : 0;
				return {
					x: 0,
					y: 0,
					top: 0,
					left: 0,
					right: width,
					bottom: 0,
					width,
					height: 0,
					toJSON: () => ({})
				} as DOMRect;
			});
		}

		function mockDialogBg(color: () => string) {
			const computed = window.getComputedStyle;
			vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
				const style = computed(el, pseudo);
				if ((el as Element).getAttribute('role') !== 'dialog') return style;
				return new Proxy(style, {
					get: (target, key) => (key === 'backgroundColor' ? color() : Reflect.get(target, key))
				});
			});
		}

		afterEach(() => {
			window.matchMedia = originalMatchMedia;
			globalThis.ResizeObserver = originalResizeObserver;
		});

		it('sets editor-filled and --editor-page-bg for coarse pointer + keyboard-open + narrow overlay, and clears when keyboard closes', async () => {
			mockPointer(true);
			mockOverlayWidth(() => 393);
			mockDialogBg(() => 'rgb(219, 234, 254)');
			notesStore.notes = [note({ color: 'blue' })];
			render(NoteEditor, { props: { noteId: 'note-1', onClose: () => {} } });

			const root = document.documentElement;
			expect(root.classList.contains('editor-filled')).toBe(false);
			expect(root.classList.contains('editor-expanded')).toBe(false);
			expect(root.style.getPropertyValue('--editor-page-bg')).toBe('');

			root.classList.add('keyboard-open');
			await waitFor(() => expect(root.classList.contains('editor-filled')).toBe(true));
			expect(root.classList.contains('editor-expanded')).toBe(false);
			expect(root.style.getPropertyValue('--editor-page-bg')).toBe('rgb(219, 234, 254)');

			root.classList.remove('keyboard-open');
			await waitFor(() => expect(root.classList.contains('editor-filled')).toBe(false));
			expect(root.style.getPropertyValue('--editor-page-bg')).toBe('');
		});

		it('does not set editor-filled for a wide overlay (> 767px)', async () => {
			mockPointer(true);
			mockOverlayWidth(() => 768);
			mockDialogBg(() => 'rgb(255, 255, 255)');
			notesStore.notes = [note()];
			render(NoteEditor, { props: { noteId: 'note-1', onClose: () => {} } });

			const root = document.documentElement;
			root.classList.add('keyboard-open');
			await Promise.resolve();
			await Promise.resolve();
			expect(root.classList.contains('editor-filled')).toBe(false);
			expect(root.style.getPropertyValue('--editor-page-bg')).toBe('');
		});

		it('does not set editor-filled for a fine pointer even on a narrow overlay', async () => {
			mockPointer(false);
			mockOverlayWidth(() => 393);
			mockDialogBg(() => 'rgb(255, 255, 255)');
			notesStore.notes = [note()];
			render(NoteEditor, { props: { noteId: 'note-1', onClose: () => {} } });

			const root = document.documentElement;
			root.classList.add('keyboard-open');
			await Promise.resolve();
			await Promise.resolve();
			expect(root.classList.contains('editor-filled')).toBe(false);
			expect(root.style.getPropertyValue('--editor-page-bg')).toBe('');
		});

		it('clears editor-filled when the overlay widens past 767px', async () => {
			let width = 393;
			const callbacks: Array<() => void> = [];
			globalThis.ResizeObserver = class {
				constructor(cb: ResizeObserverCallback) {
					callbacks.push(() => cb([], this));
				}
				observe() {}
				unobserve() {}
				disconnect() {}
			} as unknown as typeof ResizeObserver;

			mockPointer(true);
			mockOverlayWidth(() => width);
			mockDialogBg(() => 'rgb(254, 243, 199)');
			notesStore.notes = [note({ color: 'yellow' })];
			render(NoteEditor, { props: { noteId: 'note-1', onClose: () => {} } });

			const root = document.documentElement;
			root.classList.add('keyboard-open');
			await waitFor(() => expect(root.classList.contains('editor-filled')).toBe(true));

			width = 800;
			for (const cb of callbacks) cb();
			expect(root.classList.contains('editor-filled')).toBe(false);
			expect(root.style.getPropertyValue('--editor-page-bg')).toBe('');
		});

		it('clears editor-filled and --editor-page-bg on close/unmount', async () => {
			mockPointer(true);
			mockOverlayWidth(() => 393);
			mockDialogBg(() => 'rgb(220, 252, 231)');
			notesStore.notes = [note({ color: 'green' })];
			const root = document.documentElement;
			root.classList.add('keyboard-open');
			const { unmount } = render(NoteEditor, {
				props: { noteId: 'note-1', onClose: () => {} }
			});

			expect(root.classList.contains('editor-filled')).toBe(true);
			expect(root.style.getPropertyValue('--editor-page-bg')).toBe('rgb(220, 252, 231)');

			unmount();
			expect(root.classList.contains('editor-filled')).toBe(false);
			expect(root.style.getPropertyValue('--editor-page-bg')).toBe('');
		});
	});

	describe('auto-expand', () => {
		let dialogHeight = 0;
		function layOut(height: number) {
			dialogHeight = height;
			vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
				this: HTMLElement
			) {
				return this.getAttribute('role') === 'dialog' ? dialogHeight : 0;
			});
			vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
				this: HTMLElement
			) {
				if (this.matches('[role="dialog"] > header, [role="dialog"] > footer')) return 50;
				// A photo-only note's open photo panel fills the note area.
				if (this.matches('[data-preview-dock]') && this.querySelector('[data-preview-panel]')) {
					return dialogHeight - 100;
				}
				return 0;
			});
			const computed = window.getComputedStyle;
			vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
				const style = computed(el, pseudo);
				if (!(el as Element).matches('[data-body-editor]')) return style;
				return new Proxy(style, {
					get: (target, key) => (key === 'lineHeight' ? '24px' : Reflect.get(target, key))
				});
			});
		}

		it('expands when the note area fits sixteen body lines or fewer', async () => {
			layOut(100 + 16 * 24);
			notesStore.notes = [note()];
			const { getByRole } = render(NoteEditor, {
				props: { noteId: 'note-1', onClose: () => {} }
			});

			await vi.waitFor(() => expect(getByRole('button', { name: 'Shrink note' })).toBeTruthy());

			await fireEvent.click(getByRole('button', { name: 'Shrink note' }));
			expect(getByRole('button', { name: 'Expand note' })).toBeTruthy();
		});

		it('keeps its layout on a touch screen until the width changes', async () => {
			const frames = async () => {
				await new Promise((resolve) => requestAnimationFrame(resolve));
				await new Promise((resolve) => requestAnimationFrame(resolve));
			};
			const width = window.innerWidth;
			Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
			try {
				layOut(100 + 17 * 24);
				notesStore.notes = [note()];
				const { getByRole } = render(NoteEditor, {
					props: { noteId: 'note-1', onClose: () => {} }
				});
				await frames();
				expect(getByRole('button', { name: 'Expand note' })).toBeTruthy();

				// The keyboard shrinks the window while focus is briefly out of the note.
				dialogHeight = 100 + 8 * 24;
				window.dispatchEvent(new Event('resize'));
				await frames();
				expect(getByRole('button', { name: 'Expand note' })).toBeTruthy();

				// Turning the phone does re-decide.
				Object.defineProperty(window, 'innerWidth', { configurable: true, value: width + 200 });
				window.dispatchEvent(new Event('resize'));
				await vi.waitFor(() => expect(getByRole('button', { name: 'Shrink note' })).toBeTruthy());
			} finally {
				Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
				delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
			}
		});

		it('decides again once the keyboard is gone when the phone was turned under it', async () => {
			const width = window.innerWidth;
			const root = document.documentElement;
			Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
			try {
				layOut(100 + 17 * 24);
				notesStore.notes = [note()];
				const { getByRole } = render(NoteEditor, {
					props: { noteId: 'note-1', onClose: () => {} }
				});
				const frames = async () => {
					await new Promise((resolve) => requestAnimationFrame(resolve));
					await new Promise((resolve) => requestAnimationFrame(resolve));
				};
				await frames();
				root.classList.add('keyboard-open');
				dialogHeight = 100 + 4 * 24;
				Object.defineProperty(window, 'innerWidth', { configurable: true, value: width + 200 });
				window.dispatchEvent(new Event('resize'));
				await frames();
				expect(getByRole('button', { name: 'Expand note' })).toBeTruthy();

				// iOS takes its keyboard away without resizing the window.
				dialogHeight = 100 + 10 * 24;
				root.classList.remove('keyboard-open');
				await vi.waitFor(() => expect(getByRole('button', { name: 'Shrink note' })).toBeTruthy());
			} finally {
				Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
				delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
			}
		});

		it('keeps the normal sheet when more than sixteen lines fit', async () => {
			layOut(100 + 17 * 24);
			notesStore.notes = [note()];
			const { getByRole } = render(NoteEditor, {
				props: { noteId: 'note-1', onClose: () => {} }
			});

			await new Promise((resolve) => requestAnimationFrame(resolve));
			await new Promise((resolve) => requestAnimationFrame(resolve));
			expect(getByRole('button', { name: 'Expand note' })).toBeTruthy();
		});

		it('keeps the normal sheet for a photo-only note on a tall screen', async () => {
			layOut(100 + 17 * 24);
			notesStore.notes = [note({ body: '' })];
			const { container, getByRole } = render(NoteEditor, {
				props: { noteId: 'note-1', onClose: () => {} }
			});

			await new Promise((resolve) => requestAnimationFrame(resolve));
			await new Promise((resolve) => requestAnimationFrame(resolve));
			expect(container.querySelector('[aria-label="Photos"]')).toBeTruthy();
			expect(getByRole('button', { name: 'Expand note' })).toBeTruthy();
		});
	});
});
