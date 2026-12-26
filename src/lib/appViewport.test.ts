import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	APP_FLOAT_SELECTOR,
	APP_OVERLAY_SELECTOR,
	appBottomInset,
	appKeyboardFrame,
	attachAppViewport,
	holdKeyboardFrame,
	isKeyboardField,
	isKeyboardOccluding,
	isSoftwareKeyboardVisible,
	keyboardOcclusion,
	portalToAppFloat,
	portalToAppOverlay,
	portalToColumnActions,
	readSafeAreaInsets,
	rememberSafeArea
} from './appViewport';
import { publishSideColumn } from './sideColumn.svelte.js';

const safe = { top: 59, right: 0, bottom: 34, left: 0 };

describe('appBottomInset', () => {
	it('keeps only a sliver of the home-indicator safe area while the keyboard is down', () => {
		expect(appBottomInset(34, false)).toBe(8);
		expect(appBottomInset(4, false)).toBe(4);
		expect(appBottomInset(0, false)).toBe(0);
	});

	it('lets the software keyboard replace the home-indicator inset', () => {
		expect(appBottomInset(34, true)).toBe(0);
	});
});

describe('appKeyboardFrame', () => {
	it('keeps the generic floating layer aligned to the visual viewport', () => {
		expect(
			appKeyboardFrame({
				editorOpen: false,
				visualTop: 80,
				visualHeight: 360,
				layoutHeight: 844,
				occlusion: { top: 21, bottom: 404 }
			})
		).toEqual({ viewportOffsetTop: 0, keyboardTop: 21, keyboardBottom: 404 });
	});

	it('anchors an open note and keeps its keyboard height independent of visual panning', () => {
		const frame = (visualTop: number, occlusion: { top: number; bottom: number }) =>
			appKeyboardFrame({
				editorOpen: true,
				visualTop,
				visualHeight: 360,
				layoutHeight: 844,
				occlusion
			});

		expect(frame(80, { top: 21, bottom: 404 })).toEqual({
			viewportOffsetTop: 80,
			keyboardTop: 0,
			keyboardBottom: 484
		});
		expect(frame(120, { top: 61, bottom: 364 })).toEqual({
			viewportOffsetTop: 120,
			keyboardTop: 0,
			keyboardBottom: 484
		});
	});

	it('counters visual panning without adding a keyboard inset when the layout already resized', () => {
		expect(
			appKeyboardFrame({
				editorOpen: true,
				visualTop: 32,
				visualHeight: 500,
				layoutHeight: 500,
				occlusion: { top: 0, bottom: 0 }
			})
		).toEqual({ viewportOffsetTop: 32, keyboardTop: 0, keyboardBottom: 0 });
	});

	it('leaves an open note where it is while the reader pans over it zoomed in', () => {
		expect(
			appKeyboardFrame({
				editorOpen: true,
				visualTop: 320,
				visualHeight: 300,
				layoutHeight: 844,
				visualScale: 2.5,
				occlusion: { top: 0, bottom: 0 }
			})
		).toEqual({ viewportOffsetTop: 0, keyboardTop: 0, keyboardBottom: 0 });
	});
});

describe('isKeyboardOccluding', () => {
	it('is false when no field is focused, even if the visual viewport is short', () => {
		expect(isKeyboardOccluding({ fieldFocused: false, visualHeight: 400, layoutHeight: 800 })).toBe(
			false
		);
	});

	it('is false when the visual viewport is only slightly shorter than the layout viewport', () => {
		expect(isKeyboardOccluding({ fieldFocused: true, visualHeight: 720, layoutHeight: 800 })).toBe(
			false
		);
	});

	it('is true when a field is focused and the visual viewport has shrunk for the keyboard', () => {
		expect(isKeyboardOccluding({ fieldFocused: true, visualHeight: 400, layoutHeight: 800 })).toBe(
			true
		);
	});

	it('is false when the shorter visual viewport is caused by pinch-zoom', () => {
		expect(
			isKeyboardOccluding({
				fieldFocused: true,
				visualHeight: 400,
				layoutHeight: 800,
				visualScale: 2
			})
		).toBe(false);
	});
});

describe('isSoftwareKeyboardVisible', () => {
	it('detects an overlay keyboard from the visual viewport', () => {
		expect(
			isSoftwareKeyboardVisible({
				fieldFocused: true,
				visualHeight: 420,
				layoutHeight: 844,
				restingLayoutHeight: 844
			})
		).toBe(true);
	});

	it('detects an Android resize-mode keyboard when both viewports shrink', () => {
		expect(
			isSoftwareKeyboardVisible({
				fieldFocused: true,
				visualHeight: 500,
				layoutHeight: 500,
				restingLayoutHeight: 844
			})
		).toBe(true);
	});

	it('recognizes native Android dismissal even though the field stays focused', () => {
		expect(
			isSoftwareKeyboardVisible({
				fieldFocused: true,
				visualHeight: 844,
				layoutHeight: 844,
				restingLayoutHeight: 844
			})
		).toBe(false);
	});

	it('ignores pinch-zoomed viewports on touch devices', () => {
		expect(
			isSoftwareKeyboardVisible({
				fieldFocused: true,
				visualHeight: 384,
				layoutHeight: 768,
				restingLayoutHeight: 768,
				visualScale: 2
			})
		).toBe(false);
	});
});

describe('keyboardOcclusion', () => {
	it('adds nothing when the layout viewport already resized with the keyboard', () => {
		expect(
			keyboardOcclusion({
				fieldFocused: true,
				visualTop: 0,
				visualHeight: 500,
				layoutHeight: 500,
				restingLayoutHeight: 844,
				safe
			})
		).toEqual({ top: 0, bottom: 0 });
	});

	it('adds nothing when the keyboard is not occluding the visual viewport', () => {
		expect(
			keyboardOcclusion({
				fieldFocused: false,
				visualTop: 0,
				visualHeight: 400,
				layoutHeight: 800,
				safe
			})
		).toEqual({ top: 0, bottom: 0 });
	});

	it('raises the overlay layer above the keyboard without eating the status-bar inset', () => {
		expect(
			keyboardOcclusion({
				fieldFocused: true,
				visualTop: 0,
				visualHeight: 420,
				layoutHeight: 844,
				safe
			})
		).toEqual({ top: 0, bottom: 844 - 420 });
	});

	it('shifts the overlay layer down when iOS pans the visual viewport', () => {
		expect(
			keyboardOcclusion({
				fieldFocused: true,
				visualTop: 80,
				visualHeight: 360,
				layoutHeight: 844,
				safe
			})
		).toEqual({ top: 80 - 59, bottom: 844 - 440 });
	});
});

describe('rememberSafeArea', () => {
	it('keeps the last real insets if iOS reports 0 while the keyboard is up', () => {
		expect(rememberSafeArea(safe, { top: 0, right: 0, bottom: 0, left: 0 }, true)).toEqual(safe);
	});

	it('takes a fresh measurement when the keyboard is down', () => {
		const next = { top: 47, right: 0, bottom: 34, left: 0 };
		expect(rememberSafeArea(safe, next, false)).toEqual(next);
	});
});

describe('isKeyboardField', () => {
	it('treats text fields as keyboard hosts and ignores chrome controls', () => {
		const input = document.createElement('input');
		const file = document.createElement('input');
		file.type = 'file';
		const button = document.createElement('button');
		document.body.append(input, file, button);
		expect(isKeyboardField(input)).toBe(true);
		expect(isKeyboardField(file)).toBe(false);
		expect(isKeyboardField(button)).toBe(false);
		input.remove();
		file.remove();
		button.remove();
	});
});

describe('attachAppViewport', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		document.documentElement.classList.remove('editor-open');
		document.body.replaceChildren();
	});

	/** An open note with its body focused while a 368px keyboard overlays a 1024x768 screen. */
	function typeInOpenNote(maxTouchPoints: number) {
		vi.stubGlobal('innerWidth', 1024);
		vi.stubGlobal('innerHeight', 768);
		vi.stubGlobal('navigator', { ...navigator, maxTouchPoints });
		vi.stubGlobal('visualViewport', {
			height: 768,
			offsetTop: 0,
			addEventListener: () => {},
			removeEventListener: () => {}
		});
		document.documentElement.classList.add('editor-open');
		const body = document.createElement('textarea');
		document.body.append(body);
		const detach = attachAppViewport(document.body);
		body.focus();
		Object.assign(window.visualViewport!, { height: 400 });
		window.dispatchEvent(new Event('resize'));
		const root = document.documentElement;
		const frame = {
			keyboardOpen: root.classList.contains('keyboard-open'),
			keyboardBottom: root.style.getPropertyValue('--app-keyboard-bottom')
		};
		detach();
		return frame;
	}

	it('lifts an open note above the keyboard on a tablet-width touch screen', () => {
		expect(typeInOpenNote(5)).toEqual({ keyboardOpen: true, keyboardBottom: '368px' });
	});

	it('reads a short visual viewport without touch as a zoom, not a keyboard', () => {
		expect(typeInOpenNote(0)).toEqual({ keyboardOpen: false, keyboardBottom: '0px' });
	});

	it('follows a safe area that iOS applies after the first layout, with no resize event', () => {
		// The probe's observer is the only thing that sees env() change without a resize.
		let onProbeResize: (() => void) | null = null;
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(callback: () => void) {
					onProbeResize = callback;
				}
				observe() {}
				disconnect() {}
			}
		);
		let right = '0px';
		const realComputedStyle = window.getComputedStyle;
		vi.stubGlobal('getComputedStyle', (element: Element) => {
			const style = realComputedStyle(element);
			return new Proxy(style, {
				get: (target, key) => (key === 'paddingRight' ? right : Reflect.get(target, key))
			});
		});
		const detach = attachAppViewport(document.body);
		const root = document.documentElement;
		expect(root.style.getPropertyValue('--app-inset-right')).toBe('0px');
		expect(root.dataset.sideColumn).toBeUndefined();

		right = '84px';
		onProbeResize!();
		expect(root.style.getPropertyValue('--app-inset-right')).toBe('84px');
		expect(root.dataset.sideColumn).toBe('right');
		detach();
		publishSideColumn(null);
	});

	it('keeps the keyboard frame on hold while a picker drops the keyboard', () => {
		vi.stubGlobal('innerWidth', 1024);
		vi.stubGlobal('innerHeight', 768);
		vi.stubGlobal('navigator', { ...navigator, maxTouchPoints: 5 });
		vi.stubGlobal('visualViewport', {
			height: 768,
			offsetTop: 0,
			addEventListener: () => {},
			removeEventListener: () => {}
		});
		document.documentElement.classList.add('editor-open');
		const body = document.createElement('textarea');
		document.body.append(body);
		const detach = attachAppViewport(document.body);
		const root = document.documentElement;
		body.focus();
		Object.assign(window.visualViewport!, { height: 400 });
		window.dispatchEvent(new Event('resize'));
		expect(root.style.getPropertyValue('--app-keyboard-bottom')).toBe('368px');

		const release = holdKeyboardFrame();
		Object.assign(window.visualViewport!, { height: 768 });
		window.dispatchEvent(new Event('resize'));
		expect(root.classList.contains('keyboard-open')).toBe(true);
		expect(root.style.getPropertyValue('--app-keyboard-bottom')).toBe('368px');

		release();
		expect(root.classList.contains('keyboard-open')).toBe(false);
		expect(root.style.getPropertyValue('--app-keyboard-bottom')).toBe('0px');
		release();
		detach();
	});

	it('lets go of a held frame when the device turns, as its safe areas change sides', () => {
		const insets: Record<string, string> = { paddingTop: '59px' };
		const realComputedStyle = window.getComputedStyle;
		vi.stubGlobal('getComputedStyle', (element: Element) => {
			const style = realComputedStyle(element);
			return new Proxy(style, {
				get: (target, key) => insets[String(key)] ?? Reflect.get(target, key)
			});
		});
		vi.stubGlobal('innerWidth', 393);
		vi.stubGlobal('innerHeight', 852);
		const detach = attachAppViewport(document.body);
		const inset = (side: string) =>
			document.documentElement.style.getPropertyValue(`--app-inset-${side}`);
		expect(inset('top')).toBe('59px');

		const release = holdKeyboardFrame();
		// Without a turn the hold keeps everything as it stood.
		insets.paddingTop = '20px';
		window.dispatchEvent(new Event('resize'));
		expect(inset('top')).toBe('59px');

		// The window turns first; the insets follow at the same width.
		vi.stubGlobal('innerWidth', 852);
		vi.stubGlobal('innerHeight', 393);
		window.dispatchEvent(new Event('resize'));
		Object.assign(insets, { paddingTop: '0px', paddingLeft: '59px', paddingRight: '59px' });
		window.dispatchEvent(new Event('resize'));
		expect([inset('top'), inset('left'), inset('right')]).toEqual(['0px', '59px', '59px']);

		// The next hold is whole again.
		release();
		const releaseNext = holdKeyboardFrame();
		insets.paddingLeft = '10px';
		window.dispatchEvent(new Event('resize'));
		expect(inset('left')).toBe('59px');
		releaseNext();
		detach();
	});

	it('resets restingLayoutHeight when rotating from portrait to landscape while typing on iOS', () => {
		vi.stubGlobal('innerWidth', 393);
		vi.stubGlobal('innerHeight', 844);
		vi.stubGlobal('navigator', { ...navigator, maxTouchPoints: 5 });
		vi.stubGlobal('visualViewport', {
			height: 844,
			offsetTop: 0,
			scale: 1,
			addEventListener: () => {},
			removeEventListener: () => {}
		});
		document.documentElement.classList.add('editor-open');
		const body = document.createElement('textarea');
		document.body.append(body);
		const detach = attachAppViewport(document.body);
		const root = document.documentElement;

		body.focus();
		Object.assign(window.visualViewport!, { height: 508 });
		window.dispatchEvent(new Event('resize'));
		expect(root.classList.contains('keyboard-open')).toBe(true);
		expect(root.style.getPropertyValue('--app-keyboard-bottom')).toBe('336px');

		// Rotate to landscape while still typing: layout shrinks to 390, visual to 190.
		vi.stubGlobal('innerWidth', 844);
		vi.stubGlobal('innerHeight', 390);
		Object.assign(window.visualViewport!, { height: 190 });
		window.dispatchEvent(new Event('resize'));
		expect(root.classList.contains('keyboard-open')).toBe(true);
		expect(root.style.getPropertyValue('--app-keyboard-bottom')).toBe('200px');
		detach();
	});

	it('does not raise keyboard-open when rotating an iPad with a hardware keyboard', () => {
		vi.stubGlobal('innerWidth', 768);
		vi.stubGlobal('innerHeight', 1024);
		vi.stubGlobal('navigator', { ...navigator, maxTouchPoints: 5 });
		vi.stubGlobal('visualViewport', {
			height: 1024,
			offsetTop: 0,
			scale: 1,
			addEventListener: () => {},
			removeEventListener: () => {}
		});
		document.documentElement.classList.add('editor-open');
		const body = document.createElement('textarea');
		document.body.append(body);
		const detach = attachAppViewport(document.body);
		const root = document.documentElement;

		body.focus();
		expect(root.classList.contains('keyboard-open')).toBe(false);

		vi.stubGlobal('innerWidth', 1024);
		vi.stubGlobal('innerHeight', 768);
		Object.assign(window.visualViewport!, { height: 768 });
		window.dispatchEvent(new Event('resize'));
		expect(root.classList.contains('keyboard-open')).toBe(false);
		expect(root.style.getPropertyValue('--app-keyboard-bottom')).toBe('0px');
		detach();
	});

	it('does not blur the focused field when rotating from landscape to portrait in Android resize mode', () => {
		vi.stubGlobal('innerWidth', 844);
		vi.stubGlobal('innerHeight', 390);
		vi.stubGlobal('navigator', { ...navigator, maxTouchPoints: 5 });
		vi.stubGlobal('visualViewport', {
			height: 390,
			offsetTop: 0,
			scale: 1,
			addEventListener: () => {},
			removeEventListener: () => {}
		});
		document.documentElement.classList.add('editor-open');
		const body = document.createElement('textarea');
		document.body.append(body);
		const detach = attachAppViewport(document.body);

		body.focus();
		// Android resize mode shrinks both layout and visual viewport for the landscape keyboard.
		vi.stubGlobal('innerHeight', 200);
		Object.assign(window.visualViewport!, { height: 200 });
		window.dispatchEvent(new Event('resize'));
		expect(document.documentElement.classList.contains('keyboard-open')).toBe(true);

		// Rotate to portrait with the keyboard still up (500px layout height > old 390 resting height).
		vi.stubGlobal('innerWidth', 390);
		vi.stubGlobal('innerHeight', 500);
		Object.assign(window.visualViewport!, { height: 500 });
		window.dispatchEvent(new Event('resize'));
		expect(document.activeElement).toBe(body);
		detach();
	});

	/** A focused note on a touch screen, and a way to give the window a new size. */
	function focusedNote(width: number, height: number) {
		vi.stubGlobal('navigator', { ...navigator, maxTouchPoints: 5 });
		vi.stubGlobal('innerWidth', width);
		vi.stubGlobal('innerHeight', height);
		vi.stubGlobal('visualViewport', {
			height,
			offsetTop: 0,
			scale: 1,
			addEventListener: () => {},
			removeEventListener: () => {}
		});
		document.documentElement.classList.add('editor-open');
		const body = document.createElement('textarea');
		document.body.append(body);
		const detach = attachAppViewport(document.body);
		body.focus();
		const resize = (size: { width?: number; layout: number; visual: number }) => {
			if (size.width) vi.stubGlobal('innerWidth', size.width);
			vi.stubGlobal('innerHeight', size.layout);
			Object.assign(window.visualViewport!, { height: size.visual });
			window.dispatchEvent(new Event('resize'));
		};
		return { body, detach, resize };
	}

	it('keeps the field when a hardware keyboard takes over from the one on the screen', () => {
		// iOS lays its keyboard over the page and takes it away at the first hardware key.
		const { body, detach, resize } = focusedNote(820, 1180);
		resize({ layout: 1180, visual: 840 });
		expect(document.documentElement.classList.contains('keyboard-open')).toBe(true);
		resize({ layout: 1180, visual: 1180 });
		expect(document.documentElement.classList.contains('keyboard-open')).toBe(false);
		expect(document.activeElement).toBe(body);
		detach();
	});

	it('lets go of the field when Android puts its keyboard away', () => {
		// Android shrinks the window with its keyboard, and keeps the field focused after it.
		const { body, detach, resize } = focusedNote(412, 813);
		resize({ layout: 477, visual: 477 });
		expect(document.documentElement.classList.contains('keyboard-open')).toBe(true);
		resize({ layout: 813, visual: 813 });
		expect(document.activeElement).not.toBe(body);
		detach();
	});

	it('leaves the field alone when a window with a mouse is made shorter and taller', () => {
		// A touch laptop: the person drags the window's edge and types on real keys.
		vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: fine)' }));
		const { body, detach, resize } = focusedNote(1280, 800);
		resize({ layout: 600, visual: 600 });
		expect(document.documentElement.classList.contains('keyboard-open')).toBe(false);
		resize({ layout: 800, visual: 800 });
		expect(document.activeElement).toBe(body);
		detach();
	});

	it('leaves the field alone when an iPad window is made shorter and taller', () => {
		vi.stubGlobal('CSS', { supports: (name: string) => name === '-webkit-touch-callout' });
		const { body, detach, resize } = focusedNote(1024, 1366);
		resize({ layout: 1000, visual: 1000 });
		resize({ layout: 1366, visual: 1366 });
		expect(document.activeElement).toBe(body);
		detach();
	});

	it('takes the insets of the new orientation when turned with the keyboard up', () => {
		let padding = { paddingTop: '62px', paddingLeft: '0px', paddingRight: '0px' };
		const realComputedStyle = window.getComputedStyle;
		vi.stubGlobal('getComputedStyle', (element: Element) => {
			const style = realComputedStyle(element);
			return new Proxy(style, {
				get: (target, key) =>
					key in padding ? padding[key as keyof typeof padding] : Reflect.get(target, key)
			});
		});
		const root = document.documentElement;
		const { detach, resize } = focusedNote(402, 874);
		resize({ layout: 874, visual: 540 });
		expect(root.style.getPropertyValue('--app-inset-top')).toBe('62px');

		// The window turns first and the insets follow a moment later.
		resize({ width: 874, layout: 402, visual: 180 });
		padding = { paddingTop: '0px', paddingLeft: '62px', paddingRight: '62px' };
		resize({ layout: 402, visual: 180 });
		expect(root.style.getPropertyValue('--app-inset-top')).toBe('0px');
		expect(root.style.getPropertyValue('--app-inset-left')).toBe('62px');
		detach();
		publishSideColumn(null);
	});

	it('does not misread a pinch-zoom on a touch screen as a software keyboard', () => {
		vi.stubGlobal('innerWidth', 1024);
		vi.stubGlobal('innerHeight', 768);
		vi.stubGlobal('navigator', { ...navigator, maxTouchPoints: 5 });
		vi.stubGlobal('visualViewport', {
			height: 768,
			offsetTop: 0,
			scale: 1,
			addEventListener: () => {},
			removeEventListener: () => {}
		});
		document.documentElement.classList.add('editor-open');
		const body = document.createElement('textarea');
		document.body.append(body);
		const detach = attachAppViewport(document.body);
		const root = document.documentElement;

		body.focus();
		Object.assign(window.visualViewport!, { height: 384, scale: 2 });
		window.dispatchEvent(new Event('resize'));
		expect(root.classList.contains('keyboard-open')).toBe(false);
		expect(root.style.getPropertyValue('--app-keyboard-bottom')).toBe('0px');
		expect(document.activeElement).toBe(body);
		detach();
	});

	it('keeps keyboard-open across portrait -> landscape rotation with Android resize keyboard up, and clears it when dismissed in landscape (F7)', () => {
		vi.stubGlobal('innerWidth', 412);
		vi.stubGlobal('innerHeight', 839);
		vi.stubGlobal('navigator', { ...navigator, maxTouchPoints: 5 });
		vi.stubGlobal('visualViewport', {
			height: 839,
			offsetTop: 0,
			scale: 1,
			addEventListener: () => {},
			removeEventListener: () => {}
		});
		const body = document.createElement('textarea');
		document.body.append(body);
		const detach = attachAppViewport(document.body);
		const root = document.documentElement;

		// 1. Body focused, resize keyboard opens in portrait (412x519).
		body.focus();
		vi.stubGlobal('innerHeight', 519);
		Object.assign(window.visualViewport!, { height: 519 });
		window.dispatchEvent(new Event('resize'));
		expect(root.classList.contains('keyboard-open')).toBe(true);

		// 2. Rotate to landscape while the keyboard stays up (839x212).
		vi.stubGlobal('innerWidth', 839);
		vi.stubGlobal('innerHeight', 212);
		Object.assign(window.visualViewport!, { height: 212 });
		window.dispatchEvent(new Event('resize'));
		expect(root.classList.contains('keyboard-open')).toBe(true);

		// 3. Keyboard dismissed in landscape while field is still focused (839x412):
		// resting height updates to landscape (412), keyboard-open clears, stale focus blurs.
		vi.stubGlobal('innerHeight', 412);
		Object.assign(window.visualViewport!, { height: 412 });
		window.dispatchEvent(new Event('resize'));
		expect(root.classList.contains('keyboard-open')).toBe(false);
		expect(document.activeElement).not.toBe(body);
		detach();
	});

	it('clears keyboard-open when the keyboard closes with the rotation, and raises it again when it reopens', () => {
		vi.stubGlobal('innerWidth', 412);
		vi.stubGlobal('innerHeight', 839);
		vi.stubGlobal('screen', { width: 412, height: 915 });
		vi.stubGlobal('navigator', { ...navigator, maxTouchPoints: 5 });
		vi.stubGlobal('visualViewport', {
			height: 839,
			offsetTop: 0,
			scale: 1,
			addEventListener: () => {},
			removeEventListener: () => {}
		});
		const body = document.createElement('textarea');
		document.body.append(body);
		const detach = attachAppViewport(document.body);
		const root = document.documentElement;
		const resizeTo = (width: number, height: number) => {
			vi.stubGlobal('innerWidth', width);
			vi.stubGlobal('innerHeight', height);
			Object.assign(window.visualViewport!, { height });
			window.dispatchEvent(new Event('resize'));
		};

		body.focus();
		resizeTo(412, 519);
		expect(root.classList.contains('keyboard-open')).toBe(true);

		// The rotation's one resize already has the landscape screen's full height
		// (412 less the browser's bars), so nothing later grows to show the keyboard went.
		vi.stubGlobal('screen', { width: 915, height: 412 });
		resizeTo(839, 356);
		expect(root.classList.contains('keyboard-open')).toBe(false);
		expect(document.activeElement).toBe(body);

		resizeTo(839, 160);
		expect(root.classList.contains('keyboard-open')).toBe(true);
		resizeTo(839, 356);
		expect(root.classList.contains('keyboard-open')).toBe(false);
		detach();
	});

	it('keeps the last keyboard state and occlusion when pinch-zooming while typing on iOS (F7)', () => {
		vi.stubGlobal('innerWidth', 393);
		vi.stubGlobal('innerHeight', 844);
		vi.stubGlobal('navigator', { ...navigator, maxTouchPoints: 5 });
		vi.stubGlobal('visualViewport', {
			height: 844,
			offsetTop: 0,
			scale: 1,
			addEventListener: () => {},
			removeEventListener: () => {}
		});
		document.documentElement.classList.add('editor-open');
		const body = document.createElement('textarea');
		document.body.append(body);
		const detach = attachAppViewport(document.body);
		const root = document.documentElement;

		body.focus();
		Object.assign(window.visualViewport!, { height: 508, scale: 1 });
		window.dispatchEvent(new Event('resize'));
		expect(root.classList.contains('keyboard-open')).toBe(true);
		expect(root.style.getPropertyValue('--app-keyboard-bottom')).toBe('336px');

		// Pinch-zoom while typing: keep keyboard-open and the last 336px keyboard occlusion.
		Object.assign(window.visualViewport!, { height: 300, scale: 1.5 });
		window.dispatchEvent(new Event('resize'));
		expect(root.classList.contains('keyboard-open')).toBe(true);
		expect(root.style.getPropertyValue('--app-keyboard-bottom')).toBe('336px');
		detach();
	});

	it('keeps keyboard-open across focusout -> microtask -> focusin between fields on Android resize mode (F20)', async () => {
		vi.stubGlobal('innerWidth', 412);
		vi.stubGlobal('innerHeight', 915);
		vi.stubGlobal('navigator', { ...navigator, maxTouchPoints: 5 });
		vi.stubGlobal('visualViewport', {
			height: 915,
			offsetTop: 0,
			scale: 1,
			addEventListener: () => {},
			removeEventListener: () => {}
		});
		const title = document.createElement('textarea');
		const body = document.createElement('div');
		body.setAttribute('contenteditable', 'true');
		body.tabIndex = 0;
		document.body.append(title, body);
		const detach = attachAppViewport(document.body);
		const root = document.documentElement;

		title.focus();
		vi.stubGlobal('innerHeight', 595);
		Object.assign(window.visualViewport!, { height: 595 });
		window.dispatchEvent(new Event('resize'));
		expect(root.classList.contains('keyboard-open')).toBe(true);

		// Case 1: focusout with relatedTarget pointing to the next keyboard field keeps keyboard-open immediately.
		title.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: body }));
		await Promise.resolve();
		expect(root.classList.contains('keyboard-open')).toBe(true);

		// Case 2: focusout with null relatedTarget -> microtask sees activeElement === body -> focusin on next field.
		title.blur();
		title.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
		await Promise.resolve();
		body.focus();
		body.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		expect(root.classList.contains('keyboard-open')).toBe(true);
		detach();
	});
});

describe('readSafeAreaInsets', () => {
	afterEach(() => {
		document.body.replaceChildren();
	});

	it('reads non-negative insets from the document', () => {
		const insets = readSafeAreaInsets();
		expect(insets.top).toBeGreaterThanOrEqual(0);
		expect(insets.bottom).toBeGreaterThanOrEqual(0);
	});
});

describe('portalToAppFloat', () => {
	afterEach(() => {
		document.body.replaceChildren();
	});

	it('appends floating content to its host and removes it during cleanup', () => {
		const host = document.createElement('div');
		host.setAttribute('data-app-float', '');
		document.body.append(host);
		const node = document.createElement('div');
		const cleanup = portalToAppFloat(node);
		expect(host.contains(node)).toBe(true);
		expect(document.querySelector(APP_FLOAT_SELECTOR)).toBe(host);
		cleanup();
		expect(host.contains(node)).toBe(false);
	});

	it('places global dialogs in the app overlay above navigation', () => {
		const host = document.createElement('div');
		host.setAttribute('data-app-overlay', '');
		document.body.append(host);
		const node = document.createElement('div');
		const cleanup = portalToAppOverlay(node);
		expect(host.contains(node)).toBe(true);
		expect(document.querySelector(APP_OVERLAY_SELECTOR)).toBe(host);
		cleanup();
		expect(host.contains(node)).toBe(false);
	});

	it('sends a holder’s children into the Duo column’s stack, leaving the holder in place', () => {
		const host = document.createElement('div');
		host.setAttribute('data-column-actions', '');
		document.body.append(host);
		const bar = document.createElement('header');
		const holder = document.createElement('div');
		const button = document.createElement('button');
		holder.append(button);
		bar.append(holder);
		document.body.append(bar);
		const cleanup = portalToColumnActions(holder);
		expect(host.contains(button)).toBe(true);
		expect(bar.contains(holder)).toBe(true);
		expect(holder.childNodes.length).toBe(0);
		cleanup?.();
		expect(host.childNodes.length).toBe(0);
		expect(bar.contains(holder)).toBe(true);
		host.remove();
		bar.remove();
	});

	it('leaves a holder’s children alone without a column', () => {
		const holder = document.createElement('div');
		holder.append(document.createElement('button'));
		expect(portalToColumnActions(holder)).toBeUndefined();
		expect(holder.childNodes.length).toBe(1);
	});
});
