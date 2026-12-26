import { publishSideColumn, sideColumnOf } from './sideColumn.svelte.js';

/** Visual viewport must shrink by more than this before the keyboard is treated as open. */
export const KEYBOARD_HEIGHT_THRESHOLD_PX = 120;

/** Above this visualViewport scale the viewport is pinch-zoomed, not keyboard-occluded. */
const PINCH_ZOOM_SCALE_THRESHOLD = 1.01;

function isPinchZoomed(visualScale?: number): boolean {
	return (visualScale ?? 1) > PINCH_ZOOM_SCALE_THRESHOLD;
}

export const APP_FLOAT_SELECTOR = '[data-app-float]';
export const APP_OVERLAY_SELECTOR = '[data-app-overlay]';

export type Insets = { top: number; right: number; bottom: number; left: number };

const NON_KEYBOARD_INPUT_TYPES = new Set([
	'button',
	'checkbox',
	'color',
	'file',
	'hidden',
	'image',
	'radio',
	'range',
	'reset',
	'submit'
]);

export function isKeyboardField(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	if (target instanceof HTMLInputElement) return !NON_KEYBOARD_INPUT_TYPES.has(target.type);
	if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
	return !!target.closest('[contenteditable]');
}

/** The field being typed in while the software keyboard is up. */
export function fieldWithKeyboard(): HTMLElement | null {
	const active = document.activeElement;
	return document.documentElement.classList.contains('keyboard-open') &&
		active instanceof HTMLElement &&
		isKeyboardField(active)
		? active
		: null;
}

export function isKeyboardOccluding(options: {
	fieldFocused: boolean;
	visualHeight: number;
	layoutHeight: number;
	visualScale?: number;
}): boolean {
	return (
		options.fieldFocused &&
		!isPinchZoomed(options.visualScale) &&
		options.visualHeight > 0 &&
		options.visualHeight < options.layoutHeight - KEYBOARD_HEIGHT_THRESHOLD_PX
	);
}

/** Detect an open software keyboard in both overlay and Android resize modes. */
export function isSoftwareKeyboardVisible(options: {
	fieldFocused: boolean;
	visualHeight: number;
	layoutHeight: number;
	restingLayoutHeight: number;
	visualScale?: number;
}): boolean {
	if (!options.fieldFocused || isPinchZoomed(options.visualScale)) return false;
	return (
		isKeyboardOccluding(options) ||
		Math.min(options.visualHeight, options.layoutHeight) <
			options.restingLayoutHeight - KEYBOARD_HEIGHT_THRESHOLD_PX
	);
}

/** Extra inset inside the safe rectangle while the software keyboard is up. */
export function keyboardOcclusion(options: {
	fieldFocused: boolean;
	visualTop: number;
	visualHeight: number;
	layoutHeight: number;
	restingLayoutHeight?: number;
	visualScale?: number;
	safe: Insets;
}): { top: number; bottom: number } {
	if (!options.fieldFocused || options.visualHeight <= 0 || isPinchZoomed(options.visualScale)) {
		return { top: 0, bottom: 0 };
	}
	// The window already shrank with the keyboard. Another inset would
	// leave a gap the size of the keyboard.
	const resting = options.restingLayoutHeight ?? 0;
	if (resting > 0 && options.layoutHeight < resting - KEYBOARD_HEIGHT_THRESHOLD_PX) {
		return { top: 0, bottom: 0 };
	}
	if (!isKeyboardOccluding(options)) {
		return { top: 0, bottom: 0 };
	}
	const visualBottom = options.visualTop + options.visualHeight;
	return {
		top: Math.max(0, options.visualTop - options.safe.top),
		bottom: Math.max(0, options.layoutHeight - visualBottom)
	};
}

export function rememberSafeArea(
	cached: Insets,
	measured: Insets,
	keyboardOccluding: boolean
): Insets {
	if (!keyboardOccluding) return measured;
	return {
		top: measured.top > 0 ? measured.top : cached.top,
		right: measured.right > 0 ? measured.right : cached.right,
		bottom: measured.bottom > 0 ? measured.bottom : cached.bottom,
		left: measured.left > 0 ? measured.left : cached.left
	};
}

/** Room kept under the bars for the home indicator; their own padding covers the rest. */
const HOME_INDICATOR_CLEARANCE_PX = 8;

/**
 * The full safe area left an empty band under the bars of an installed app, so
 * only a sliver of it is kept.
 */
export function appBottomInset(safeBottom: number, keyboardVisible: boolean): number {
	return keyboardVisible ? 0 : Math.min(safeBottom, HOME_INDICATOR_CLEARANCE_PX);
}

export type AppKeyboardFrame = {
	viewportOffsetTop: number;
	keyboardTop: number;
	keyboardBottom: number;
};

/**
 * An open editor is anchored to the visual screen, not Safari's panned layout
 * viewport. Offset is countered at the root while keyboard height stays stable.
 */
export function appKeyboardFrame(options: {
	editorOpen: boolean;
	visualTop: number;
	visualHeight: number;
	layoutHeight: number;
	visualScale?: number;
	occlusion: { top: number; bottom: number };
}): AppKeyboardFrame {
	if (!options.editorOpen) {
		return {
			viewportOffsetTop: 0,
			keyboardTop: options.occlusion.top,
			keyboardBottom: options.occlusion.bottom
		};
	}
	const keyboardOverlaysLayout = options.occlusion.top > 0 || options.occlusion.bottom > 0;
	if (!keyboardOverlaysLayout) {
		return {
			// Zoomed in, the visual viewport moves because the reader pans over the note.
			viewportOffsetTop: isPinchZoomed(options.visualScale) ? 0 : Math.max(0, options.visualTop),
			keyboardTop: 0,
			keyboardBottom: 0
		};
	}
	return {
		viewportOffsetTop: Math.max(0, options.visualTop),
		keyboardTop: 0,
		keyboardBottom: Math.max(0, options.layoutHeight - options.visualHeight)
	};
}

export function readSafeAreaInsets(): Insets {
	const probe = document.createElement('div');
	probe.style.cssText =
		'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
	document.body.appendChild(probe);
	const style = getComputedStyle(probe);
	const insets = {
		top: Number.parseFloat(style.paddingTop) || 0,
		right: Number.parseFloat(style.paddingRight) || 0,
		bottom: Number.parseFloat(style.paddingBottom) || 0,
		left: Number.parseFloat(style.paddingLeft) || 0
	};
	probe.remove();
	return insets;
}

function setInsetVar(name: string, value: number) {
	document.documentElement.style.setProperty(name, `${value}px`);
}

/**
 * Whether a shorter window can mean a keyboard came up, as on Android. Where a mouse or
 * trackpad is the main pointer, a touch laptop, the person made the window shorter.
 */
function keyboardMayShrinkWindow(): boolean {
	return !matchMedia('(pointer: fine)').matches;
}

/** iOS lays its keyboard over the page and lets go of the field itself. */
function isIosWebKit(): boolean {
	return typeof CSS !== 'undefined' && CSS.supports?.('-webkit-touch-callout', 'none');
}

let keyboardFrameHolds = 0;
/** The device turned under a hold: the frame it kept is another orientation's. */
let holdTurned = false;
let applyViewport: (() => void) | null = null;

/**
 * Keep the keyboard frame as it stands until the returned release is called.
 * A system picker drops the keyboard without blurring the field, and an iPad
 * anchors its popover to the touch that opened it: holding the frame keeps the
 * pressed control under that popover instead of sliding it down the screen.
 * Turning the device ends the hold's effect, as the safe areas change sides.
 */
export function holdKeyboardFrame(): () => void {
	keyboardFrameHolds += 1;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		keyboardFrameHolds -= 1;
		if (keyboardFrameHolds > 0) return;
		holdTurned = false;
		applyViewport?.();
	};
}

/**
 * Measure the device safe area and keyboard, then publish
 * them as CSS variables. The `.app-viewport` / `.app-float` layers consume
 * those variables so individual screens do not.
 */
export function attachAppViewport() {
	let cachedSafe: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
	let fieldFocused = isKeyboardField(document.activeElement);
	let restingLayoutHeight: number | null = window.innerHeight;
	let keyboardShrunkenHeight: number | null = null;
	let lastLayoutWidth = window.innerWidth;
	let editorOpen = document.documentElement.classList.contains('editor-open');
	let keyboardVisible = false;
	/** The insets were last remembered in the other orientation, and stand for nothing now. */
	let safeAreaTurned = false;
	let lastOcclusion = { top: 0, bottom: 0 };
	let lastKeyboardFrame: AppKeyboardFrame = {
		viewportOffsetTop: 0,
		keyboardTop: 0,
		keyboardBottom: 0
	};
	// Any touch screen can raise a software keyboard: a phone, and an iPad or
	// Android tablet at any width. Without touch a short visual viewport is a
	// pinch zoom, not a keyboard.
	const touchScreen = navigator.maxTouchPoints > 0;

	const apply = () => {
		if (keyboardFrameHolds > 0 && !holdTurned) {
			if (window.innerWidth === lastLayoutWidth) return;
			// The insets can follow the turn in a later call, at the same width.
			holdTurned = true;
		}
		const viewport = window.visualViewport;
		const visualHeight = viewport?.height ?? window.innerHeight;
		const visualTop = viewport?.offsetTop ?? 0;
		const visualScale = viewport?.scale ?? 1;
		const layoutHeight = window.innerHeight;
		const layoutWidth = window.innerWidth;
		const widthChanged = layoutWidth !== lastLayoutWidth;
		lastLayoutWidth = layoutWidth;
		const zoomed = isPinchZoomed(visualScale);
		const currentHeight = Math.max(layoutHeight, visualHeight);
		const keyboardShrankLayout = keyboardShrunkenHeight !== null;
		const occludingNow =
			touchScreen &&
			isKeyboardOccluding({
				fieldFocused,
				visualHeight,
				layoutHeight,
				visualScale
			});
		// Track the current orientation's resting height across rotation, resize-mode
		// keyboard dismissal, and focus transfers between fields.
		if (!zoomed) {
			if (widthChanged) {
				// A keyboard is at least the threshold tall, so a viewport within that of the
				// screen's height holds none: the keyboard closed with the rotation.
				const screenHeight = window.screen?.height ?? 0;
				const fillsScreen =
					screenHeight > 0 && currentHeight >= screenHeight - KEYBOARD_HEIGHT_THRESHOLD_PX;
				if (keyboardVisible && fieldFocused && !occludingNow && !fillsScreen) {
					// Rotated with a resize-mode keyboard up: the new orientation's resting
					// height is unknown until the viewport grows back past this shrunken height.
					restingLayoutHeight = null;
					keyboardShrunkenHeight = currentHeight;
				} else {
					restingLayoutHeight = currentHeight;
					keyboardShrunkenHeight = null;
				}
			} else if (
				keyboardShrunkenHeight !== null &&
				currentHeight > keyboardShrunkenHeight + KEYBOARD_HEIGHT_THRESHOLD_PX
			) {
				// Resize-mode keyboard dismissed: adopt the restored height for this orientation.
				restingLayoutHeight =
					restingLayoutHeight === null
						? currentHeight
						: Math.max(restingLayoutHeight, currentHeight);
				keyboardShrunkenHeight = null;
			} else if (restingLayoutHeight !== null && currentHeight > restingLayoutHeight) {
				restingLayoutHeight = currentHeight;
			} else if (!fieldFocused && keyboardShrunkenHeight === null) {
				restingLayoutHeight = currentHeight;
			}
		}

		if (!zoomed && !keyboardMayShrinkWindow()) {
			restingLayoutHeight = currentHeight;
			keyboardShrunkenHeight = null;
		}

		const nextKeyboardVisible =
			zoomed && fieldFocused
				? keyboardVisible
				: touchScreen &&
					fieldFocused &&
					(restingLayoutHeight === null ||
						isSoftwareKeyboardVisible({
							fieldFocused,
							visualHeight,
							layoutHeight,
							restingLayoutHeight,
							visualScale
						}));
		if (
			keyboardVisible &&
			!nextKeyboardVisible &&
			keyboardShrankLayout &&
			!isIosWebKit() &&
			fieldFocused &&
			!widthChanged &&
			!zoomed
		) {
			// Android's native keyboard dismiss keeps contenteditable focused. Once
			// the viewport has returned to its resting height, release that stale
			// focus so editor state follows the keyboard that is actually visible.
			// iOS lays its keyboard over the page and lets go of the field itself when
			// it is dismissed. A field still focused there means a hardware keyboard
			// has taken over, or an iPad window was made taller, and letting go of it
			// would drop everything typed on it.
			const active = document.activeElement;
			fieldFocused = false;
			if (active instanceof HTMLElement && isKeyboardField(active)) active.blur();
		}
		keyboardVisible = nextKeyboardVisible;
		if (
			keyboardVisible &&
			!occludingNow &&
			(restingLayoutHeight === null ||
				currentHeight < restingLayoutHeight - KEYBOARD_HEIGHT_THRESHOLD_PX)
		) {
			keyboardShrunkenHeight =
				keyboardShrunkenHeight === null
					? currentHeight
					: Math.min(keyboardShrunkenHeight, currentHeight);
		}

		const occluding =
			zoomed && fieldFocused ? lastOcclusion.top > 0 || lastOcclusion.bottom > 0 : occludingNow;
		// What the keyboard hides is remembered from before it came up. Turned under the
		// keyboard, those insets are the other orientation's: a notch's height kept its
		// band above the note in landscape, where the notch is at the side.
		if (!occluding) safeAreaTurned = false;
		else if (widthChanged) safeAreaTurned = true;
		cachedSafe = rememberSafeArea(cachedSafe, readSafeAreaInsets(), occluding && !safeAreaTurned);
		const occlusion =
			zoomed && fieldFocused
				? lastOcclusion
				: touchScreen
					? keyboardOcclusion({
							fieldFocused,
							visualTop,
							visualHeight,
							layoutHeight,
							restingLayoutHeight: restingLayoutHeight ?? 0,
							visualScale,
							safe: cachedSafe
						})
					: { top: 0, bottom: 0 };
		const keyboardFrame =
			zoomed && fieldFocused
				? lastKeyboardFrame
				: appKeyboardFrame({
						editorOpen: touchScreen && editorOpen,
						visualTop,
						visualHeight,
						layoutHeight,
						visualScale,
						occlusion
					});
		lastOcclusion = occlusion;
		lastKeyboardFrame = keyboardFrame;

		document.documentElement.classList.toggle('keyboard-open', keyboardVisible);
		setInsetVar('--app-inset-top', cachedSafe.top);
		setInsetVar('--app-inset-right', cachedSafe.right);
		// Keep installed iPhone and iPad controls clear of the home indicator. When
		// the software keyboard is active, its own occlusion replaces this inset.
		setInsetVar('--app-inset-bottom', appBottomInset(cachedSafe.bottom, keyboardVisible));
		setInsetVar('--app-inset-left', cachedSafe.left);
		publishSideColumn(sideColumnOf(cachedSafe));
		setInsetVar('--app-visual-offset-top', keyboardFrame.viewportOffsetTop);
		setInsetVar('--app-keyboard-top', keyboardFrame.keyboardTop);
		setInsetVar('--app-keyboard-bottom', keyboardFrame.keyboardBottom);
	};

	const onFocusIn = (event: FocusEvent) => {
		fieldFocused = isKeyboardField(event.target);
		apply();
	};
	const onFocusOut = (event: FocusEvent) => {
		if (isKeyboardField(event.relatedTarget)) {
			fieldFocused = true;
			return;
		}
		queueMicrotask(() => {
			fieldFocused = isKeyboardField(document.activeElement);
			apply();
		});
	};
	const editorClassObserver = new MutationObserver(() => {
		const nextEditorOpen = document.documentElement.classList.contains('editor-open');
		if (nextEditorOpen === editorOpen) return;
		editorOpen = nextEditorOpen;
		apply();
	});

	// iOS can apply the safe area after the page's first layout, and change it
	// without resizing the window: iPhone Duo's status column arrived late on a
	// first launch and the app kept measuring zero. A probe sized by env() changes
	// size with every inset, and a resize observer on it reports what no event does.
	const insetProbe = document.createElement('div');
	insetProbe.setAttribute('aria-hidden', 'true');
	insetProbe.style.cssText =
		'position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;' +
		'width:calc(env(safe-area-inset-left,0px) + env(safe-area-inset-right,0px) * 2 + 1px);' +
		'height:calc(env(safe-area-inset-top,0px) + env(safe-area-inset-bottom,0px) * 2 + 1px)';
	document.body.append(insetProbe);
	const insetObserver = new ResizeObserver(() => apply());

	applyViewport = apply;
	apply();
	const viewport = window.visualViewport;
	viewport?.addEventListener('resize', apply);
	viewport?.addEventListener('scroll', apply);
	window.addEventListener('resize', apply);
	window.addEventListener('orientationchange', apply);
	document.addEventListener('focusin', onFocusIn);
	document.addEventListener('focusout', onFocusOut);
	editorClassObserver.observe(document.documentElement, {
		attributes: true,
		attributeFilter: ['class']
	});
	insetObserver.observe(insetProbe);
	return () => {
		if (applyViewport === apply) applyViewport = null;
		viewport?.removeEventListener('resize', apply);
		viewport?.removeEventListener('scroll', apply);
		window.removeEventListener('resize', apply);
		window.removeEventListener('orientationchange', apply);
		document.removeEventListener('focusin', onFocusIn);
		document.removeEventListener('focusout', onFocusOut);
		editorClassObserver.disconnect();
		insetObserver.disconnect();
		insetProbe.remove();
		document.documentElement.classList.remove('keyboard-open');
		const style = document.documentElement.style;
		for (const name of [
			'--app-inset-top',
			'--app-inset-right',
			'--app-inset-bottom',
			'--app-inset-left',
			'--app-visual-offset-top',
			'--app-keyboard-top',
			'--app-keyboard-bottom'
		])
			style.removeProperty(name);
	};
}

export function getAppFloatHost(): HTMLElement {
	return document.querySelector<HTMLElement>(APP_FLOAT_SELECTOR) ?? document.body;
}

/**
 * The host of global overlays; its box is the app frame. Nothing clips a menu
 * rendered into it, so Floating UI would bound the menu by the whole screen and run
 * it under iPhone Duo's column: such a menu names this host as its `boundary`.
 */
export function getAppOverlayHost(): HTMLElement {
	return document.querySelector<HTMLElement>(APP_OVERLAY_SELECTOR) ?? document.body;
}

/** Render an overlay into the keyboard-aware layer. Falls back to body in tests. */
export function portalToAppFloat(node: HTMLElement) {
	const host = getAppFloatHost();
	host.appendChild(node);
	return () => node.remove();
}

/**
 * Render straight into the document. The app viewport is a transformed
 * containing block, so anything that positions itself from viewport
 * coordinates — a drag ghost following a pointer — must escape it.
 */
export function portalToBody(node: HTMLElement) {
	document.body.appendChild(node);
	return () => node.remove();
}

/**
 * Render a node's children into iPhone Duo's column stack, above the places (see
 * the app layout). Without a column they stay where they were rendered.
 *
 * The node itself stays put: Svelte takes a block down by walking from its first
 * node to its last through their siblings, and a moved last node took the bar's
 * anchor with it, leaving the bar empty after an unfold. The children are the
 * block's own, so they come back out when it goes.
 */
export function portalToColumnActions(node: HTMLElement) {
	const host = document.querySelector<HTMLElement>('[data-column-actions]');
	if (!host) return;
	const moved = [...node.childNodes];
	host.append(...moved);
	return () => {
		for (const child of moved) child.remove();
	};
}

/** Render a global dialog above navigation and remove it with its owner. */
export function portalToAppOverlay(node: HTMLElement) {
	const host = getAppOverlayHost();
	host.appendChild(node);
	return () => node.remove();
}
