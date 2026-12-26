<script module lang="ts">
	// Only the most recently opened editor can recover a failed save into the UI.
	let lastEditor: symbol | undefined;
</script>

<script lang="ts">
	import {
		liveStatus,
		noteEditorReminderTone,
		noteEditorStyles as styles,
		visuallyHidden
	} from '$panda/styles';
	import { cx } from 'styled-system/css';
	import { dialog, iconButton, input, noteSurface } from 'styled-system/recipes';
	import { hstack, spacer } from 'styled-system/patterns';
	import { createAttachmentKey } from 'svelte/attachments';
	import { flushSync, onMount, tick, untrack } from 'svelte';
	import { composing } from '#lib/imeEnter.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import { noteContentTime, noteIsBlank, notesStore } from '#lib/stores/notes.svelte.js';
	import { composerStore } from '#lib/stores/composer.svelte.js';
	import { EditSession } from '#lib/stores/editSession.js';
	import { TYPING_SAVE_MS } from '#lib/stores/noteSaving.js';
	import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
	import { noteAttachments, splitPastedHeading } from '#lib/checklistBody.js';
	import { pastedText, readCopiedNotePaste, writeNoteToClipboard } from '#lib/noteClipboard.js';
	import {
		bodyIsOnlyPhotoMarkers,
		foreignPhotoIds,
		photoMarker,
		type PhotoPlacement
	} from '#lib/photoMarker.js';
	import { displayImageSrc } from '#lib/imageThumb.js';
	import { mergeHydratedImages } from '#lib/noteAttachmentHydration.js';
	import type { Note, NoteImage } from '#lib/types.js';
	import type { NotePatch } from '#lib/model/index.js';
	import AppDialog from './AppDialog.svelte';
	import ColorPalette from './ColorPalette.svelte';
	import ReminderPicker from './ReminderPicker.svelte';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import LabelMenu from './LabelMenu.svelte';
	import NoteEditorFooter from './NoteEditorFooter.svelte';
	import FileDropHint from './FileDropHint.svelte';
	import BodyEditor from './BodyEditor.svelte';
	import TimeTravel from './TimeTravel.svelte';
	import { syncStore } from '#lib/stores/sync.svelte.js';
	import type { NoteHistoryEntry } from '#lib/historyClient.js';
	import { BackupImportMode, prepareImportedNotes } from '#lib/backup.js';
	import { editContext } from '#lib/editContext.js';
	import { appClock } from '#lib/appClock.svelte.js';
	import { noteActivity, reminderWords, writeClipboardText } from '#lib/utils.js';
	import { noteShareLink } from '#lib/noteLinks.js';
	import { saveFile } from '#lib/saveFile.js';
	import { loadLazyModule } from '#lib/staleModuleReload.js';
	import { appLinkOrigin } from '#lib/serverOrigin.svelte.js';
	import ReminderLabel from './ReminderLabel.svelte';
	import { Bell, Check, ChevronLeft, Eye, EyeOff, Maximize2, Minimize2, Pin } from '@lucide/svelte';

	import { revealEditorField, revealEditorPoint } from '#lib/editorVisibility.js';
	import { mapRowSpan } from '#lib/rangePieces.js';
	import {
		dataTransferHasFiles,
		dragLeftElement,
		getClipboardFiles,
		isImageAttachment
	} from '#lib/noteImages.js';
	import { matchTrailingEmoticon } from '#lib/emoticons.js';
	import { growWithText, keepOnOneLine, singleLineTitle } from '#lib/titleField.js';
	import { isKeyboardField } from '#lib/appViewport.js';
	import { modalLayer } from '#lib/modalLayer.js';
	import { keepFieldUnderPopup, pressOnTouchRelease } from '#lib/touchPress.js';
	import { setEditorUndo, undoChord } from '#lib/stores/actionUndo.svelte.js';

	let {
		noteId = $bindable(),
		onClose,
		registerClose,
		newDraft = false,
		autofocusBody = false
	}: {
		noteId: string | null;
		/** `applied` settles once what the note was closed for, archiving it or so, is done. */
		onClose: (applied?: Promise<void>) => void;
		/** Hands the owner a close that saves the draft first and settles once the note is closed. */
		registerClose?: (close: () => Promise<void>, dismissLayer: () => boolean) => void;
		/** A new note or a composer hand-off that has never been put away. */
		newDraft?: boolean;
		autofocusBody?: boolean;
	} = $props();

	const note = $derived(noteId ? notesStore.notes.find((n) => n.id === noteId) : null);
	const isOpen = $derived(note != null);
	const opened = untrack(() => note);
	const workspace = untrack(() => syncStore.activePid);
	const editorActions = useEditorActions();
	const saveFailed = $derived(note && notesStore.failedNoteSaves[note.id]);
	let bodyBase = opened;
	const session = Symbol();
	const openedWithError = untrack(() => Boolean(saveFailed));
	// The composer hands its note over in place: it stays on screen, so nothing fades in.
	const handedOver = untrack(() => noteId !== null && composerStore.draftId === noteId);
	const recoveryText =
		!untrack(() => newDraft) && opened && (opened.title.trim() || opened.body.trim())
			? { title: opened.title, body: opened.body }
			: null;
	const reminder = $derived(note ? reminderWords(note, appClock.now) : null);
	const reminderOverdue = $derived(reminder?.overdue ?? false);
	const activity = $derived(
		note ? noteActivity({ ...note, updatedAt: noteContentTime(note) }, appClock.now) : null
	);
	const activityLabel = $derived(
		activity && note && !note.trashed && activity.at > note.createdAt
			? activity.absoluteLabel
			: activity?.label
	);

	// Parent remounts this editor when the note id changes. The draft starts from
	// the store and takes later store changes only for fields not being edited.
	// svelte-ignore state_referenced_locally
	let title = $state(note?.title ?? '');
	// svelte-ignore state_referenced_locally
	let body = $state(note?.body ?? '');

	let paletteOpen = $state(false);
	let reminderOpen = $state(false);
	let reminderPicker = $state<ReminderPicker | undefined>();
	let reminderBell = $state<HTMLButtonElement | null>(null);
	let labelMenu = $state<LabelMenu | undefined>();
	let labelOpen = $state(false);
	let historyPreview = $state.raw<{
		note: Note;
		entry: NoteHistoryEntry;
		missingAttachments: number;
	} | null>(null);
	const canAttach = $derived(note && !note.trashed && !note.archived && !historyPreview);
	let restoreConfirmOpen = $state(false);
	let restoringPreview = $state(false);
	let historyRestoreError = $state('');
	let copyFlash = $state(false);
	let copyFlashTimer: ReturnType<typeof setTimeout> | null = null;
	// svelte-ignore state_referenced_locally
	let images = $state<NoteImage[]>(
		note ? noteAttachments(note).map((attachment) => ({ ...attachment })) : []
	);
	// Everything this note uploads while it is open continues one history version.
	// svelte-ignore state_referenced_locally
	const editSession = new EditSession(noteId || null);
	/** Closing hands the session to its final sync, whose upload still belongs to it. */
	let closing = false;
	// Only fields edited here are saved. Stamping an untouched field would make
	// this draft's stale copy beat a newer edit from another device in the merge.
	let titleEdited = false;
	let bodyEdited = false;
	/** Pastes whose photos are still being read. */
	const pastes = new Set<Promise<void>>();
	let bodyEditor = $state<{
		focusDefault(): void;
		replaceBodyWithText(text: string): Promise<void>;
		insertTextAtCaret(text: string): void;
		holdPaste(): (text: string) => boolean;
		syncBodyNow?(): string;
		finishInput?(): string;
		adoptBody?(text: string): boolean;
		undo(): boolean;
		redo(): boolean;
		noteTitleEdit(
			before: string,
			selection: { start: number; end: number },
			inputType: string
		): void;
		caretPoint(): { line: number; offset: number } | null;
		insertLines(texts: string[], at: { line: number; offset: number } | null): Promise<void>;
	} | null>(null);
	let footer = $state<{
		handlePickedFiles(files: File[], at?: PhotoPlacement | null): void;
		closeMenus(): void;
		openPhoto(id: string): Promise<void>;
		waitForPendingAttachments(): Promise<void>;
	} | null>(null);
	let editorOverlay = $state<HTMLDivElement | null>(null);
	let editorDialog = $state<HTMLDivElement | null>(null);
	let fileDropActive = $state(false);
	let editorScroller = $state<HTMLDivElement | null>(null);
	let revealTimer: ReturnType<typeof setTimeout> | null = null;
	let editorTouchGesture:
		| {
				pointerId: number;
				field: HTMLElement;
				startX: number;
				startY: number;
				startScrollTop: number;
				moved: boolean;
		  }
		| undefined;
	const TOUCH_TAP_SLOP = 8;
	const AUTO_EXPAND_MAX_LINES = 16;
	let autoExpanded = $state(false);
	// The header toggle applies to this open note only and overrides auto-expand.
	let manualExpanded = $state<boolean | null>(null);
	const expanded = $derived(manualExpanded ?? autoExpanded);
	let autoExpandFrame = 0;
	/** Window width the auto-expand decision was last measured at. */
	let autoExpandWidth = 0;
	const photosFillEditor = $derived(bodyIsOnlyPhotoMarkers(body) && images.some(isImageAttachment));
	/** Pasted or dropped photos go where the caret was at that moment; attached ones at the end. */
	function placePhotos(photos: NoteImage[], at: PhotoPlacement | null) {
		void bodyEditor?.insertLines(photos.map(photoMarker), at);
	}
	function focusBodyFromPage(event: MouseEvent) {
		if (historyPreview || note?.trashed || event.target !== editorScroller) return;
		const field = focusedField();
		if (field) {
			// Android keeps a contenteditable focused after its software-keyboard
			// dismiss action. Treat a tap on empty note chrome like the header buttons:
			// explicitly blur the field so the keyboard can close reliably.
			field.blur();
			return;
		}
		bodyEditor?.focusDefault();
	}

	/** The field of the note that has focus. The dialog itself holds focus from the moment it opens, and is not one. */
	function focusedField(): HTMLElement | null {
		const active = document.activeElement;
		return active instanceof HTMLElement &&
			active !== editorDialog &&
			editorDialog?.contains(active)
			? active
			: null;
	}

	function revealFocusedEditorField() {
		if (!isOpen || !editorDialog || !editorScroller) return;
		const focused = document.activeElement;
		if (!(focused instanceof HTMLElement) || !editorDialog.contains(focused)) return;
		let field = focused.closest('input, textarea, select, [contenteditable]') as HTMLElement | null;
		if (!field) return;
		if (field.matches('[data-body-editor]')) {
			const anchor = window.getSelection()?.anchorNode;
			const anchorElement = anchor instanceof Element ? anchor : anchor?.parentElement;
			const selectedLine = anchorElement?.closest('[data-editor-line]') as HTMLElement | null;
			if (selectedLine && field.contains(selectedLine)) field = selectedLine;
		}

		revealEditorField(editorScroller, field);
	}

	function queueFocusedEditorReveal() {
		if (revealTimer !== null) clearTimeout(revealTimer);
		// Mobile browsers emit resize/scroll events throughout the keyboard animation.
		// Reveal once after those events settle instead of chasing every animation frame.
		revealTimer = setTimeout(() => {
			revealTimer = null;
			revealFocusedEditorField();
		}, 100);
	}

	onMount(() => {
		if (noteId) lastEditor = session;
		const releaseEditorUndo = setEditorUndo((redo) => {
			if (!isOpen || !bodyEditor || note?.trashed) return;
			return redo ? bodyEditor.redo() : bodyEditor.undo();
		});
		registerClose?.(() => {
			if (isOpen) return close();
			if (noteId && !closing) {
				closing = true;
				editSession.drop();
				onClose();
			}
			return Promise.resolve();
		}, dismissLayer);
		const viewport = window.visualViewport;
		const onViewportChange = () => {
			if (!isOpen) return;
			lockPageScroll();
			queueFocusedEditorReveal();
		};
		const onFocusIn = (event: FocusEvent) => {
			if (event.target instanceof HTMLElement && editorDialog?.contains(event.target)) {
				if (isKeyboardField(event.target)) lastField = event.target;
				lockPageScroll();
				queueFocusedEditorReveal();
			}
		};
		const onOuterScroll = () => lockPageScroll();
		viewport?.addEventListener('resize', onViewportChange);
		viewport?.addEventListener('scroll', onViewportChange);
		window.addEventListener('resize', onViewportChange);
		window.addEventListener('resize', onResizeAutoExpand);
		document.addEventListener('focusin', onFocusIn);
		queueAutoExpand(false);
		if (noteId) {
			lockPageScroll();
			const id = noteId;
			void notesStore.ensureNoteAttachments(id).then(() => {
				const hydrated = notesStore.notes.find((item) => item.id === id);
				if (!hydrated) return;
				images = mergeHydratedImages(images, noteAttachments(hydrated));
			});
			window.addEventListener('scroll', onOuterScroll, { passive: true });
		}
		if (autofocusBody) {
			void tick().then(() => {
				bodyEditor?.focusDefault();
				// Asked again in case the first ask did not take. A field the writer has
				// gone to since, the title for one, keeps the caret.
				setTimeout(() => {
					if (!focusedField()) bodyEditor?.focusDefault();
				}, 50);
			});
		}
		return () => {
			releaseEditorUndo();
			registerClose?.(
				() => Promise.resolve(),
				() => false
			);
			viewport?.removeEventListener('resize', onViewportChange);
			viewport?.removeEventListener('scroll', onViewportChange);
			window.removeEventListener('resize', onViewportChange);
			window.removeEventListener('resize', onResizeAutoExpand);
			cancelAnimationFrame(autoExpandFrame);
			document.removeEventListener('focusin', onFocusIn);
			window.removeEventListener('scroll', onOuterScroll);
			keyboardObserver?.disconnect();
			if (revealTimer !== null) clearTimeout(revealTimer);
			if (copyFlashTimer !== null) clearTimeout(copyFlashTimer);
			if (!closing) {
				// Another note taking this place (a reminder, a link) unmounts this
				// editor with its save timer pending: the store takes the draft now.
				if (workspace === syncStore.activePid) commitEdits();
				closing = true;
				editSession.drop();
			}
			if (timer) clearTimeout(timer);
		};
	});

	const EDITOR_FRAME_NARROW_MAX_PX = 767;

	function isCoarsePointer(): boolean {
		return (
			typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
		);
	}

	function editorOverlayWidth(overlay: HTMLElement): number {
		const rectWidth = overlay.getBoundingClientRect().width;
		return rectWidth > 0 ? rectWidth : overlay.clientWidth;
	}

	function isTypingFilled(overlay: HTMLElement | null): boolean {
		if (!overlay) return false;
		if (!document.documentElement.classList.contains('keyboard-open')) return false;
		if (!isCoarsePointer()) return false;
		const width = editorOverlayWidth(overlay);
		return width > 0 && width <= EDITOR_FRAME_NARROW_MAX_PX;
	}

	function syncEditorBands(
		dialog: HTMLElement | null,
		overlay: HTMLElement | null,
		isExpanded: boolean
	) {
		const root = document.documentElement;
		const filled = Boolean(dialog && (isExpanded || isTypingFilled(overlay)));
		if (filled && dialog) {
			// Paint the safe areas around a frame-filling note in the note's own colour.
			const bg = getComputedStyle(dialog).backgroundColor;
			if (root.style.getPropertyValue('--editor-page-bg') !== bg) {
				root.style.setProperty('--editor-page-bg', bg);
			}
			root.classList.add('editor-filled');
		} else {
			root.classList.remove('editor-filled');
			root.style.removeProperty('--editor-page-bg');
		}
	}

	$effect(() => {
		if (!isOpen || !expanded || !editorDialog) return;
		const root = document.documentElement;
		root.classList.add('editor-expanded');
		return () => {
			root.classList.remove('editor-expanded');
		};
	});

	// Keep html.editor-filled and --editor-page-bg in lockstep with the frame's
	// fill state (expanded, or narrow touch frame with the keyboard up) in the
	// same frame so the outside bands never flash behind or ahead of the sheet.
	$effect(() => {
		if (!isOpen || !editorDialog || !editorOverlay) return;
		const dialog = editorDialog;
		const overlay = editorOverlay;
		const root = document.documentElement;
		const sync = () => syncEditorBands(dialog, overlay, expanded);
		let hadKeyboardOpen = root.classList.contains('keyboard-open');

		const classObserver = new MutationObserver(() => {
			const hasKeyboardOpen = root.classList.contains('keyboard-open');
			if (hasKeyboardOpen === hadKeyboardOpen) return;
			hadKeyboardOpen = hasKeyboardOpen;
			sync();
			// In the frame that makes room for the keys, not a step after it.
			if (hasKeyboardOpen) revealFocusedEditorField();
		});
		classObserver.observe(root, { attributes: true, attributeFilter: ['class'] });

		const resizeObserver =
			typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => sync());
		resizeObserver?.observe(overlay);

		const coarseQuery =
			typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: coarse)') : null;
		coarseQuery?.addEventListener?.('change', sync);

		const onResize = () => sync();
		window.addEventListener('resize', onResize);
		window.visualViewport?.addEventListener('resize', onResize);

		return () => {
			classObserver.disconnect();
			resizeObserver?.disconnect();
			coarseQuery?.removeEventListener?.('change', sync);
			window.removeEventListener('resize', onResize);
			window.visualViewport?.removeEventListener('resize', onResize);
			root.classList.remove('editor-filled');
			root.style.removeProperty('--editor-page-bg');
		};
	});

	$effect(() => {
		if (!isOpen || !editorDialog) return;
		void note?.color;
		void uiStore.effectiveDark;
		syncEditorBands(editorDialog, editorOverlay, expanded);
	});

	function toggleExpanded() {
		manualExpanded = !expanded;
	}

	/** Lower the keyboard by letting go of the field being typed in. */
	function finishTyping() {
		const active = document.activeElement;
		if (active instanceof HTMLElement && editorDialog?.contains(active)) active.blur();
	}

	/**
	 * A touch lowers the keyboard on release, not on the click. Left to itself, iOS
	 * moves focus to the button as the finger lands: the keyboard state drops, the
	 * expand toggle takes this place, and the click lands there instead. So the field
	 * keeps focus through the touch, and the release, cancelled, lets go of it; only
	 * a cancelled touchend stops iOS's synthetic mouse events and click.
	 */
	function holdFieldThroughTouch(event: PointerEvent) {
		if (event.pointerType === 'touch') event.preventDefault();
	}
	function finishTypingOnRelease(event: TouchEvent) {
		if (!event.cancelable || event.changedTouches.length !== 1) return;
		event.preventDefault();
		const touch = event.changedTouches[0];
		const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
		const slop = 8;
		// A finger that slid off the check presses nothing.
		if (
			touch.clientX < box.left - slop ||
			touch.clientX > box.right + slop ||
			touch.clientY < box.top - slop ||
			touch.clientY > box.bottom + slop
		) {
			return;
		}
		finishTyping();
	}

	/** Body lines the note area fits, or Infinity before layout. */
	function visibleBodyLines(): number {
		const dialog = editorDialog;
		const field = dialog?.querySelector('[data-body-editor]');
		if (!dialog || !field || dialog.clientHeight === 0) return Infinity;
		const lineHeight = parseFloat(getComputedStyle(field).lineHeight);
		if (!(lineHeight > 0)) return Infinity;
		// The preview dock is not chrome: collapsed it has no height, and a photo-only
		// note's photos fill the very area being measured.
		const chrome = dialog.querySelectorAll<HTMLElement>(':scope > header, :scope > footer');
		let space = dialog.clientHeight;
		for (const el of chrome) space -= el.offsetHeight;
		return space / lineHeight;
	}

	let keyboardObserver: MutationObserver | undefined;
	function updateAutoExpand(resized: boolean) {
		if (!isOpen || manualExpanded !== null) return;
		// On a touch screen a resize that keeps the width is the software keyboard
		// (or browser chrome) coming or going. Focus can briefly leave the note while
		// it animates, so only a new width (rotation, a folding screen) re-decides.
		if (resized && navigator.maxTouchPoints > 0 && window.innerWidth === autoExpandWidth) return;
		// The software keyboard shrinks the viewport; never flip the layout while typing.
		const root = document.documentElement;
		if (root.classList.contains('keyboard-open')) {
			// The keyboard can disappear without a resize: one inherited from the previous
			// screen, or one that was up while the phone was turned or folded.
			if (!keyboardObserver) {
				keyboardObserver = new MutationObserver(() => {
					if (root.classList.contains('keyboard-open')) return;
					keyboardObserver?.disconnect();
					keyboardObserver = undefined;
					queueAutoExpand(false);
				});
				keyboardObserver.observe(root, { attributes: true, attributeFilter: ['class'] });
			}
			return;
		}
		if (resized && navigator.maxTouchPoints > 0 && isKeyboardField(document.activeElement)) return;
		autoExpandWidth = window.innerWidth;
		// Lay the note out at its normal size within this frame, then measure it.
		autoExpanded = false;
		flushSync();
		autoExpanded = visibleBodyLines() <= AUTO_EXPAND_MAX_LINES;
	}

	function queueAutoExpand(resized: boolean) {
		cancelAnimationFrame(autoExpandFrame);
		// Runs before the next paint, so the normal-size measurement never shows.
		autoExpandFrame = requestAnimationFrame(() => updateAutoExpand(resized));
	}
	const onResizeAutoExpand = () => queueAutoExpand(true);

	function lockPageScroll() {
		window.scrollTo(0, 0);
		if (document.documentElement.scrollTop) document.documentElement.scrollTop = 0;
		if (document.body.scrollTop) document.body.scrollTop = 0;
	}

	function editorFieldFromTarget(target: EventTarget | null): HTMLElement | null {
		if (!(target instanceof Element) || !editorScroller) return null;
		const field = target.closest('textarea, input[type="text"], [contenteditable]');
		return field instanceof HTMLElement && editorScroller.contains(field) ? field : null;
	}

	function beginEditorTouch(event: PointerEvent) {
		if (event.pointerType !== 'touch' || !editorScroller) return;
		const field = editorFieldFromTarget(event.target);
		if (!field) return;
		editorTouchGesture = {
			pointerId: event.pointerId,
			field,
			startX: event.clientX,
			startY: event.clientY,
			startScrollTop: editorScroller.scrollTop,
			moved: false
		};
	}

	function moveEditorTouch(event: PointerEvent) {
		const gesture = editorTouchGesture;
		if (!gesture || event.pointerId !== gesture.pointerId || !editorScroller) return;
		if (
			Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) > TOUCH_TAP_SLOP ||
			Math.abs(editorScroller.scrollTop - gesture.startScrollTop) > 1
		) {
			gesture.moved = true;
		}
	}

	function cancelEditorTouch(event: PointerEvent) {
		if (editorTouchGesture?.pointerId === event.pointerId) editorTouchGesture = undefined;
	}

	function completeEditorTouch(event: PointerEvent) {
		const gesture = editorTouchGesture;
		editorTouchGesture = undefined;
		if (
			event.pointerType !== 'touch' ||
			!editorScroller ||
			!gesture ||
			event.pointerId !== gesture.pointerId ||
			gesture.moved ||
			Math.abs(editorScroller.scrollTop - gesture.startScrollTop) > 1 ||
			editorFieldFromTarget(event.target) !== gesture.field
		) {
			return;
		}
		const field = gesture.field;

		// Establish the touch point's safe area inside the note body before Safari
		// handles the gesture. This also covers an already-active or wrapped field:
		// native caret placement no longer needs to pan the visual viewport.
		revealEditorPoint(editorScroller, event.clientY);
		lockPageScroll();
		if (document.activeElement === field) return;

		// Run the focusing step inside the touch gesture before Safari's default
		// focus action. The note body is the only scroll owner; the later native
		// action only places the exact caret, and task focus follows that caret.
		field.focus({ preventScroll: true });
		lockPageScroll();
		// Placing the caret, WebKit focuses the field again without that option, and its
		// keyboard then pans the page to a line it would cover: the whole note leapt down
		// and slid back. The click comes after the caret; asking once more keeps the page.
		field.addEventListener(
			'click',
			() => {
				if (document.activeElement === field) field.focus({ preventScroll: true });
			},
			{ once: true }
		);
	}

	let timeTravel = $state<TimeTravel>();
	function nestedLayer(): boolean {
		if (paletteOpen || reminderOpen || labelOpen) return true;
		if (editorDialog?.closest('[inert]')) return true;
		if (
			editorDialog?.querySelector('[role="menu"][data-state="open"], [role="dialog"]:not([hidden])')
		) {
			return true;
		}
		for (const dialog of document.querySelectorAll('[role="dialog"]:not([hidden])')) {
			if (dialog !== editorDialog) return true;
		}
		return false;
	}

	/** Browser Back uses the same dismissal as the innermost layer's Escape. */
	function dismissLayer(): boolean {
		if (!isOpen) return false;
		if (nestedLayer()) {
			(document.activeElement ?? document).dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
			);
			return true;
		}
		const findClose = editorDialog?.querySelector<HTMLButtonElement>(
			'[data-editor-find] [aria-label="Close find"]'
		);
		if (findClose) {
			findClose.click();
			return true;
		}
		if (timeTravel?.dismissList()) return true;
		if (restoreConfirmOpen && !restoringPreview) {
			cancelRestoreConfirmation();
			return true;
		}
		if (historyPreview) {
			exitHistoryPreview();
			return true;
		}
		return false;
	}

	// Ark can remove a popup during document capture. Remember who owned the
	// original press, even if the layer has already disappeared when it bubbles.
	let layerEscape: KeyboardEvent | undefined;
	function rememberLayer(event: KeyboardEvent) {
		pressedFrom = null;
		if (event.key === 'Escape' && nestedLayer()) layerEscape = event;
	}

	function handleEscape(event: KeyboardEvent) {
		if (!isOpen || event.key !== 'Escape' || event.defaultPrevented || composing(event)) return;
		if (event === layerEscape || nestedLayer()) return;
		if (!dismissLayer()) void close();
	}

	function closePopups() {
		paletteOpen = false;
		reminderOpen = false;
		labelOpen = false;
		footer?.closeMenus();
	}

	/**
	 * The colour palette and the label menu open over a note being typed. With the
	 * software keyboard up they leave focus in the field, so the keyboard stays and
	 * the sheet does not jump; otherwise the dialog takes focus as usual.
	 */
	let popupFocus = $state<{
		trapFocus?: boolean;
		restoreFocus?: boolean;
		initialFocusEl?: () => HTMLElement | null;
		finalFocusEl?: () => HTMLElement | null;
	}>({});
	/**
	 * The field being written in as a mouse was pressed; none when a key made the click, or a
	 * touch: focusing the field after that would raise a keyboard that was put away.
	 */
	let pressedFrom: HTMLElement | null = null;
	function rememberPressedField(event: PointerEvent) {
		const field = focusedField();
		pressedFrom = event.pointerType === 'mouse' && isKeyboardField(field) ? field : null;
	}
	function openFooterPopup(open: () => void, keepKeyboard = true) {
		closePopups();
		const active = document.activeElement;
		const field = pressedFrom;
		const typing =
			keepKeyboard &&
			document.documentElement.classList.contains('keyboard-open') &&
			active instanceof HTMLElement &&
			isKeyboardField(active) &&
			editorDialog?.contains(active) === true;
		popupFocus = typing
			? { trapFocus: false, restoreFocus: false, initialFocusEl: () => active }
			: // With a mouse, writing goes on in the field, not on the button.
				field
				? { finalFocusEl: () => field }
				: {};
		open();
	}

	function previewHistoryVersion(
		version: Note,
		entry: NoteHistoryEntry,
		missingAttachments: number
	) {
		if (closing || !note || note.trashed) return;
		commitEdits();
		historyPreview = { note: version, entry, missingAttachments };
		restoreConfirmOpen = false;
		historyRestoreError = '';
	}

	let restoreToken = 0;
	function exitHistoryPreview() {
		restoreToken++;
		restoringPreview = false;
		timeTravel?.cancelOpening();
		historyPreview = null;
		restoreConfirmOpen = false;
		historyRestoreError = '';
		// Never place a caret (or raise a phone keyboard) on the way back. When the control that
		// had focus went away with the preview, keep keyboard focus inside the note instead.
		void tick().then(() => {
			const active = document.activeElement;
			if (!active || active === document.body) editorDialog?.focus({ preventScroll: true });
		});
	}

	function beginRestoreConfirmation() {
		restoreConfirmOpen = true;
		void tick().then(() =>
			editorDialog
				?.querySelector<HTMLButtonElement>('[data-history-restore-action="confirm"]')
				?.focus()
		);
	}

	function cancelRestoreConfirmation() {
		restoreConfirmOpen = false;
		void tick().then(() =>
			editorDialog
				?.querySelector<HTMLButtonElement>('[data-history-restore-action="start"]')
				?.focus()
		);
	}

	async function confirmHistoryRestore() {
		if (!historyPreview || restoringPreview) return;
		const preview = historyPreview;
		const token = ++restoreToken;
		restoringPreview = true;
		historyRestoreError = '';
		try {
			await restoreNoteVersion(preview.note, preview, token);
		} catch (cause) {
			if (restoreToken !== token || historyPreview !== preview) return;
			historyRestoreError =
				cause instanceof Error ? cause.message : 'Could not restore this note version.';
		} finally {
			if (restoreToken === token) restoringPreview = false;
		}
	}

	function openReminder() {
		openFooterPopup(() => (reminderOpen = true), false);
	}

	function keepEditorFocused(event: PointerEvent) {
		if (event.pointerType === 'touch') {
			const target = event.target instanceof Element ? event.target : null;
			if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
			event.preventDefault();
		}
	}

	function eventInsideEditor(target: EventTarget | null): boolean {
		return editorDialog != null && target instanceof Node && editorDialog.contains(target);
	}

	function handleFileDragEnter(event: DragEvent) {
		if (!dataTransferHasFiles(event.dataTransfer)) return;
		event.preventDefault();
		if (!canAttach) return;
		fileDropActive = true;
	}

	function handleFileDragOver(event: DragEvent) {
		if (!dataTransferHasFiles(event.dataTransfer)) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = canAttach ? 'copy' : 'none';
		if (!canAttach) return;
		fileDropActive = true;
	}

	function handleFileDragLeave(event: DragEvent) {
		if (!fileDropActive || !dragLeftElement(event, event.currentTarget)) return;
		fileDropActive = false;
	}

	function handleFileDrop(event: DragEvent) {
		if (!dataTransferHasFiles(event.dataTransfer)) return;
		event.preventDefault();
		fileDropActive = false;
		backdropPressOutside = false;
		if (!canAttach) return;
		const files = Array.from(event.dataTransfer?.files ?? []);
		if (files.length === 0) return;
		footer?.handlePickedFiles(files, bodyEditor?.caretPoint() ?? null);
	}

	function transformPaste(text: string): string | null {
		if (title || body) return null;
		const split = splitPastedHeading(text);
		if (!split) return null;
		title = split.title;
		titleEdited = true;
		return split.body;
	}

	// Same empty-note rule when the paste lands on the title field itself.
	function handleTitlePaste(event: ClipboardEvent) {
		if (!note || note.trashed || title || body) return;
		const text = event.clipboardData?.getData('text/plain');
		if (!text) return;
		const split = splitPastedHeading(text);
		if (!split) return;
		event.preventDefault();
		bodyEditor?.noteTitleEdit(title, { start: 0, end: 0 }, 'insertFromPaste');
		title = split.title;
		markTitleEdited();
		if (split.body) void bodyEditor?.replaceBodyWithText(split.body);
	}

	function insertCopiedTextIntoTitle(target: HTMLTextAreaElement, text: string) {
		if (!text) return;
		const start = target.selectionStart ?? title.length;
		const end = target.selectionEnd ?? start;
		bodyEditor?.noteTitleEdit(title, { start, end }, 'insertFromPaste');
		const line = singleLineTitle(text);
		title = `${title.slice(0, start)}${line}${title.slice(end)}`;
		markTitleEdited();
		const caret = start + line.length;
		void tick().then(() => target.setSelectionRange(caret, caret));
	}

	function handlePaste(event: ClipboardEvent) {
		if (!canAttach || event.defaultPrevented || !editorDialog) return;
		const target = event.target;
		if (
			!(target instanceof Element) ||
			target.closest('.canvas-editor-shell, [data-editor-find], [data-editor-popup]')
		) {
			return;
		}
		if (
			target.closest('[role="dialog"]') !== editorDialog &&
			!target.matches('[data-editor-overlay]')
		)
			return;
		if (nestedLayer()) return;
		const copied = readCopiedNotePaste(event.clipboardData);
		if (copied) {
			event.preventDefault();
			event.stopImmediatePropagation();
			bodyEditor?.syncBodyNow?.();
			const text = [copied.title ? `# ${copied.title}` : '', copied.body]
				.filter(Boolean)
				.join('\n');
			const nextImages = [...images, ...copied.images];
			images = nextImages;
			commitDraft({ images: nextImages });
			const titleTarget = event.target instanceof HTMLTextAreaElement ? event.target : null;
			if (titleTarget?.hasAttribute('data-note-title') && (title || body)) {
				insertCopiedTextIntoTitle(titleTarget, text);
			} else {
				bodyEditor?.insertTextAtCaret(text);
			}
			return;
		}
		const files = getClipboardFiles(event.clipboardData);
		if (files.length === 0) {
			const text = pastedText(event.clipboardData);
			if (
				(event.target as Element).matches('[data-note-title]') ||
				foreignPhotoIds(text, images).length === 0
			)
				return;
			event.preventDefault();
			event.stopImmediatePropagation();
			const id = note!.id;
			const insert = bodyEditor?.holdPaste();
			const paste = notesStore
				.withPastedPhotos(text, images, (pasted) => {
					// Closed meanwhile, or showing an earlier version: it still goes into the note.
					if (closing || !bodyEditor || !note || note.trashed) {
						notesStore.appendPasted(id, pasted);
						return;
					}
					if (pasted.images.length > 0) {
						images = [...images, ...pasted.images];
						commitDraft({ images });
					}
					const inserted = insert?.(pasted.text);
					// Now, not after the pause typing gets: a switch of workspace may be waiting for it.
					commitDraft();
					if (!inserted) notesStore.appendPasted(id, { text: pasted.text, images: [] });
				})
				.finally(() => pastes.delete(paste));
			pastes.add(paste);
			return;
		}
		event.preventDefault();
		event.stopImmediatePropagation();
		footer?.handlePickedFiles(files, bodyEditor?.caretPoint() ?? null);
	}

	/**
	 * iPhone Duo's column stands outside the frame the note is in, in full view beside
	 * it: its places, sync, settings and New note stay in use, and each puts the note
	 * away (see PhoneTabBar, Topbar and the app layout).
	 */
	const noteLayer = (dialog: HTMLElement) => modalLayer(dialog, '[data-column-stack]');

	let backdropPressOutside = false;
	/** The press under way put a menu or popup away, and does nothing else. */
	let pressDismissedLayer = false;
	let pressIsMouse = false;
	/** The field of the note that was typed in last. */
	let lastField: HTMLElement | null = null;

	/** Seen before anything reacts to the press, so a menu it closes is still open. */
	function notePress(event: PointerEvent) {
		pressDismissedLayer = isOpen && nestedLayer();
		pressIsMouse = event.pointerType === 'mouse';
	}

	/**
	 * The Share menu has nothing behind it, so the press that puts it away also lands in
	 * the note, where it would move the caret and raise the keyboard.
	 */
	function absorbDismissingPress(scroller: HTMLElement) {
		const absorb = (event: MouseEvent) => {
			// A click from the keyboard has no press behind it.
			if (!pressDismissedLayer || (event.type === 'click' && event.detail === 0)) return;
			if (event.target instanceof Element && event.target.closest('[role="menu"]')) return;
			event.stopPropagation();
			if (event.type !== 'pointerdown') event.preventDefault();
			if (event.type !== 'click') return;
			// A touch closes the menu with this very click.
			closePopups();
			// Opening the menu took focus from the text, and this press may not give it back: go
			// on where the writer was, once the menu has closed and let go of focus itself. A
			// finger puts no keyboard up that was not there.
			if (!pressIsMouse) return;
			requestAnimationFrame(() => {
				const field = lastField?.isConnected ? lastField : editorDialog;
				field?.focus({ preventScroll: true });
			});
		};
		const types = ['pointerdown', 'mousedown', 'click'] as const;
		for (const type of types) scroller.addEventListener(type, absorb, true);
	}

	function handleBackdropPointerDown(event: PointerEvent) {
		backdropPressOutside = !eventInsideEditor(event.target) && !pressDismissedLayer;
	}

	function handleBackdropClick(event: MouseEvent) {
		// A press that starts in the note and ends on the overlay still emits a click here.
		if (!backdropPressOutside || eventInsideEditor(event.target)) return;
		void close();
	}

	/** What hiding the preview does, and does not do; on the control, so it outlives the toast. */
	const PREVIEW_HELP = 'Blurs this note in lists. Anyone using this device can still open it.';
	const previewHelpId = $props.id();
	/** Names the hide toast's undo step, so showing again by hand drops it after a remount too. */
	const hideStepKey = (id: string) => `hide-preview:${id}`;

	function togglePreview() {
		if (!note) return;
		const id = note.id;
		const hidden = !note.secret;
		commit({ secret: hidden });
		if (!hidden) {
			actionUndo.drop(hideStepKey(id));
			return;
		}
		actionUndo.push({
			key: hideStepKey(id),
			message: 'Preview hidden in lists. Anyone using this device can still open the note.',
			noteIds: [id],
			undo: () => notesStore.updateNote(id, { secret: false }),
			redo: () => notesStore.updateNote(id, { secret: true })
		});
	}

	function commit(patch: NotePatch) {
		if (!note) return;
		notesStore.updateNote(note.id, patch);
	}

	let timer: ReturnType<typeof setTimeout> | null = null;
	function scheduleCommit() {
		timer ??= setTimeout(() => {
			timer = null;
			commitDraft({}, true);
		}, TYPING_SAVE_MS);
	}

	function markTitleEdited() {
		titleEdited = true;
		scheduleCommit();
	}

	function markBodyEdited() {
		bodyEdited = true;
		scheduleCommit();
	}

	/** Save the fields edited since the last commit, plus any explicit patch; `typing` while more may come. */
	function commitDraft(patch: NotePatch = {}, typing = false) {
		if (!note || closing || workspace !== syncStore.activePid) return;
		// Syncing can report input and arm the save timer; this commit covers it.
		const synced = bodyEditor?.syncBodyNow?.();
		if (synced !== undefined) body = synced;
		if (timer) clearTimeout(timer);
		timer = null;
		const next: NotePatch = { ...patch };
		if (titleEdited) next.title = title;
		// Link previews follow the body, so editing it drops imported ones.
		if (bodyEdited && body !== (bodyBase?.body ?? note.body)) {
			Object.assign(next, { body, linkPreviews: [] });
		}
		titleEdited = false;
		bodyEdited = false;
		if (Object.keys(next).length > 0) {
			const authored = notesStore.updateNote(note.id, next, bodyBase ?? undefined, typing);
			// Until the IME releases the field, its next edit continues these
			// operations, not the earlier base or the unseen merged document.
			if (authored && next.body !== undefined) bodyBase = authored;
		}
		if (note) adoptStoreNote(note);
	}

	function commitNow(nextImages?: NoteImage[]) {
		commitDraft({ images: nextImages ?? images });
	}

	/** Attachment identity and metadata; loaded bytes are not an edit. */
	function attachmentSignature(attachments: NoteImage[]): string {
		return JSON.stringify(
			attachments.map(({ dataUrl: _dataUrl, thumbUrl: _thumbUrl, ...meta }) => meta)
		);
	}

	/** Show a title changed elsewhere; a caret in it stays with the text it is at. */
	function adoptTitle(next: string) {
		const field = editorDialog?.querySelector<HTMLTextAreaElement>('[data-note-title]');
		const at = (offset: number) => ({ line: 0, offset });
		const caret =
			field && field === document.activeElement
				? mapRowSpan(
						{ start: at(field.selectionStart), end: at(field.selectionEnd) },
						[field.value],
						[next]
					)
				: null;
		const direction = field?.selectionDirection;
		title = next;
		if (!field || !caret) return;
		// The browser puts the caret at the end of a value it is given.
		void tick().then(() => {
			if (field !== document.activeElement || field.value !== next) return;
			field.setSelectionRange(caret.start.offset, caret.end.offset, direction);
		});
	}

	/** Take a store change made elsewhere into every field this draft is not editing. */
	function adoptStoreNote(current: Note) {
		if (!titleEdited && current.title !== title) adoptTitle(current.title);
		const currentBody = current.body ?? '';
		// With no editor mounted (a history preview is showing), nothing is mid-typing.
		if (
			!bodyEdited &&
			(currentBody === body || !bodyEditor || bodyEditor.adoptBody?.(currentBody))
		) {
			body = currentBody;
			bodyBase = current;
		}
		// Attachment edits commit immediately, so the store owns the list; the
		// draft only contributes bytes it has already loaded.
		const stored = noteAttachments(current);
		// A photo listed before its bytes were there is shown once the store has them.
		const nowShown = stored.some(
			(attachment, i) => displayImageSrc(attachment) && images[i] && !displayImageSrc(images[i])
		);
		if (nowShown || attachmentSignature(stored) !== attachmentSignature(images)) {
			images = mergeHydratedImages(
				stored.map((attachment) => ({ ...attachment })),
				images
			);
		}
	}

	$effect(() => {
		const current = note;
		if (current) untrack(() => adoptStoreNote(current));
	});

	/** Hand every edit on screen to the store, text still being composed included. */
	function finishInput() {
		const finished = bodyEditor?.finishInput?.();
		if (finished !== undefined) body = finished;
	}

	function commitEdits() {
		finishInput();
		commitDraft();
	}

	function flushOnHide() {
		// persist() journals the current revision synchronously before starting IndexedDB.
		if (isOpen && !closing) commitEdits();
	}

	// Run before the conditional markup tears down the body and its pending DOM input.
	let reloading = false;
	/** Moving a note to the trash unpins it, so its undo needs the pin from before. */
	let pinnedBefore = false;
	$effect.pre(() => {
		const current = note;
		if (!noteId || closing) return;
		if (notesStore.loading && !current && workspace === syncStore.activePid) {
			// The list is temporarily empty. Capture even an unfinished composition
			// before its editing host disappears, then wait for the real record.
			untrack(finishInput);
			reloading = true;
			return;
		}
		if (current && (!current.trashed || opened?.trashed)) {
			if (reloading) untrack(() => commitDraft());
			reloading = false;
			pinnedBefore = current.pinned;
			return;
		}
		untrack(() => {
			if (current) {
				commitEdits();
				// This window's own ways to the trash say so themselves, with their own undo.
				if (current.fieldWriters?.trashed !== editContext.writer) {
					const id = current.id;
					actionUndo.push({
						message: 'Note moved to trash elsewhere',
						noteIds: [id],
						undo: () =>
							notesStore.updateNote(id, {
								trashed: false,
								trashedAt: null,
								pinned: pinnedBefore
							}),
						redo: () =>
							notesStore.updateNote(id, { trashed: true, trashedAt: Date.now(), pinned: false })
					});
				}
			} else {
				finishInput();
				if (
					workspace === syncStore.activePid &&
					(titleEdited || bodyEdited) &&
					(title.trim() || body.trim())
				) {
					notesStore.createNote({ title, body, secret: opened?.secret });
				}
			}
			closing = true;
			editSession.drop();
			onClose();
		});
	});

	async function recoverFailedSave(id: string) {
		if (openedWithError) return;
		await notesStore.saving.waitForNote(id);
		const canReopen = () =>
			lastEditor === session &&
			workspace === syncStore.activePid &&
			notesStore.failedNoteSaves[id] &&
			notesStore.notes.some((item) => item.id === id) &&
			!composerStore.writing &&
			!document.documentElement.classList.contains('editor-open') &&
			!uiStore.paletteOpen &&
			!uiStore.syncOpen &&
			!uiStore.settingsOpen;
		if (!canReopen()) return;
		// Wait for the layout's pending history.back() before pushing the note again.
		await editorActions.closeNote();
		if (canReopen()) editorActions.openNote(id);
	}

	type CloseAction = 'restore' | 'archive' | 'delete';

	async function close(action?: CloseAction): Promise<void> {
		let done = () => {};
		const applied = action && new Promise<void>((resolve) => (done = resolve));
		await putAway(action, () => onClose(applied)).finally(done);
	}

	/** Hand off the current input before changing the note or dismissing the sheet. */
	async function putAway(action: CloseAction | undefined, hide: () => void): Promise<void> {
		if (closing || !note) return;
		if (!note.trashed) commitEdits();
		closing = true;
		const id = note.id;
		const fresh = newDraft;
		const wasTrashed = note.trashed;
		const wasArchived = note.archived;
		const pending = Promise.all([footer?.waitForPendingAttachments(), ...pastes]);
		// Closing clears the composer's draft, and with it the reminder its view seeded.
		const seededReminder = composerStore.seededReminderFor(id);
		notesStore.sortByContentTime();
		hide();
		// The last pending conversion or paste can make an otherwise blank draft worth keeping.
		await pending;
		if (workspace !== syncStore.activePid) return editSession.drop();
		const latest = notesStore.notes.find((n) => n.id === id);
		// Never reinterpret Delete as Delete forever if another device moved
		// the note while an import was finishing.
		if (!latest || latest.trashed !== wasTrashed || latest.archived !== wasArchived)
			return editSession.drop();
		const blank = noteIsBlank(latest, seededReminder);
		let deleted: Promise<void> | undefined;
		if (fresh && blank) {
			await notesStore.discardIfEmpty(id, seededReminder);
		} else if (recoveryText && !latest.trashed && blank) {
			notesStore.trashIfCleared(id, recoveryText);
		} else if (action === 'restore') {
			notesStore.restoreNote(id);
		} else if (action === 'archive') {
			if (latest.trashed) notesStore.restoreToArchive(id);
			else notesStore.toggleArchive(id);
		} else if (action === 'delete') {
			if (latest.trashed) {
				deleted = notesStore
					.deleteNoteForever(id)
					.catch((err) =>
						notesStore.recordPersistenceError('Could not delete note', err, workspace)
					);
			} else notesStore.trashNote(id);
		}
		editSession.close();
		void recoverFailedSave(id).catch((err) =>
			notesStore.recordPersistenceError('Could not reopen the unsaved note', err, workspace)
		);
		await deleted;
	}

	async function restoreNoteVersion(version: Note, preview: typeof historyPreview, token: number) {
		if (!note || version.id !== note.id || !syncStore.account) return;
		const id = note.id;
		const accountId = syncStore.account.accountId;
		await notesStore.saving.waitForNote(id);
		if (notesStore.failedNoteSaves[id])
			throw new Error('Could not save your edits on this device.');
		if (
			closing ||
			restoreToken !== token ||
			historyPreview !== preview ||
			syncStore.account?.accountId !== accountId
		) {
			return;
		}
		// What was written before the restore stays a version of its own: it uploads
		// with this session, and the restore starts the next one.
		await editSession.send();
		if (
			closing ||
			restoreToken !== token ||
			historyPreview !== preview ||
			syncStore.account?.accountId !== accountId ||
			!note
		) {
			return;
		}
		editSession.cut(id);
		const restored = prepareImportedNotes([version], BackupImportMode.Keep, editContext)[0];
		const availableLabels = new Set(notesStore.labels.map((label) => label.id));
		notesStore.updateNote(id, {
			title: restored.title,
			body: restored.body,
			color: restored.color,
			pinned: restored.pinned,
			archived: restored.archived,
			// Restoring brings back content, never trash state: a version saved while the note was
			// in the trash would otherwise leave it trashed without a trash time, which the purge
			// treats as expired. A secret note also stays secret.
			secret: note.secret || restored.secret,
			reminder: restored.reminder,
			repeat: restored.repeat,
			labels: restored.labels.filter((labelId) => availableLabels.has(labelId)),
			images: restored.images,
			linkPreviews: restored.linkPreviews ?? []
		});
		// adoptStoreNote carries the restored fields into the draft.
		exitHistoryPreview();
		void editSession.send();
	}

	/** The attachments on screen with their full bytes, which may still be in device storage. */
	async function loadedImages(id: string): Promise<NoteImage[]> {
		await notesStore.ensureNoteAttachments(id);
		const stored = notesStore.notes.find((item) => item.id === id);
		return stored ? mergeHydratedImages(images, noteAttachments(stored)) : images;
	}

	async function copyNote() {
		if (!note) return;
		bodyEditor?.syncBodyNow?.();
		const id = note.id;
		// Only confirm when the write actually landed; the button must not claim a
		// copy that failed (e.g. insecure origins where the async API is missing).
		const copied = await writeNoteToClipboard(
			{ ...note, title, body, images },
			{ loadPhotos: () => loadedImages(id) }
		);
		if (copied) flashCopied();
	}

	/** Keep the note as it stands on screen as a Markdown file; a failure is the caller's to show. */
	async function exportNote() {
		if (!note) return;
		bodyEditor?.syncBodyNow?.();
		const shown = { ...note, title, body };
		// The zip library stays out of the editor's own chunk.
		const { buildNoteMarkdownFile } = await loadLazyModule(
			() => import('#lib/notesMarkdownExport.js')
		);
		const file = await buildNoteMarkdownFile({ ...shown, images: await loadedImages(shown.id) });
		await saveFile(file, file.name);
	}

	/** Share a link that opens this note in its workspace on any device that holds it. */
	async function shareNote() {
		const workspace = syncStore.activeProfile;
		if (!note || !workspace) return;
		const url = noteShareLink(appLinkOrigin(), { profile: workspace, noteId: note.id });
		if (typeof navigator.share === 'function') {
			// Only the link: a title would make iOS build the preview itself, without
			// the app's icon, and would hand the note's title to the target app.
			try {
				await navigator.share({ url });
			} catch {
				// Dismissing the share sheet is not an error worth showing.
			}
			return;
		}
		if (await writeClipboardText(url)) flashCopied();
	}

	function flashCopied() {
		copyFlash = true;
		if (copyFlashTimer !== null) clearTimeout(copyFlashTimer);
		copyFlashTimer = setTimeout(() => {
			copyFlash = false;
			copyFlashTimer = null;
		}, 1500);
	}
	function restoreTitle(next: string, selection: { start: number; end: number } | null) {
		title = next;
		markTitleEdited();
		if (!selection) return;
		void tick().then(() => {
			const field = editorDialog?.querySelector<HTMLTextAreaElement>('[data-note-title]');
			if (!field) return;
			field.focus();
			field.setSelectionRange(selection.start, selection.end);
		});
	}

	function handleTitleBeforeInput(event: Event) {
		if (note?.trashed) return;
		const input = event as InputEvent;
		if (input.inputType === 'historyUndo' || input.inputType === 'historyRedo') {
			const did = input.inputType === 'historyRedo' ? bodyEditor?.redo() : bodyEditor?.undo();
			if (did) event.preventDefault();
			return;
		}
		const field = event.currentTarget;
		if (!(field instanceof HTMLTextAreaElement)) return;
		bodyEditor?.noteTitleEdit(
			title,
			{ start: field.selectionStart ?? 0, end: field.selectionEnd ?? 0 },
			input.inputType
		);
	}

	function handleTitleKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			if (composing(event)) return;
			event.preventDefault();
			bodyEditor?.focusDefault();
			return;
		}
		const chord = undoChord(event);
		if (!chord) return;
		const did = chord === 'redo' ? bodyEditor?.redo() : bodyEditor?.undo();
		if (did) event.preventDefault();
	}

	function handleTitleInput(event: Event) {
		const target = event.target as HTMLTextAreaElement | null;
		if (target) title = keepOnOneLine(target);
		// `:)` + space becomes an emoji when the space is typed at the end.
		if (
			target &&
			title.endsWith(' ') &&
			target.selectionStart === title.length &&
			target.selectionEnd === title.length
		) {
			const before = title.slice(0, -1);
			const match = matchTrailingEmoticon(before);
			if (match) {
				title = before.slice(0, match.start) + match.emoji + ' ';
				target.value = title;
				const caret = match.start + match.emoji.length + 1;
				target.setSelectionRange(caret, caret);
			}
		}
		markTitleEdited();
	}

	const editorDialogClass = $derived(
		cx(
			styles.dialogSurface,
			note ? noteSurface({ color: note.color }) : undefined,
			paletteOpen || labelOpen ? 'editor-caret-hidden' : undefined
		)
	);
	const titleField = cx(input({ variant: 'unstyled' }), styles.title);
	const subDialog = dialog({ size: 'sm' });
	const dialogBackdrop = cx(subDialog.backdrop, styles.subDialogBackdrop);
	const editorPopupTouch = {
		[createAttachmentKey()]: keepFieldUnderPopup(closePopups),
		onpointerdown: keepEditorFocused,
		'data-editor-popup': ''
	};
</script>

<svelte:window
	onkeydown={handleEscape}
	onkeydowncapture={rememberLayer}
	onpointerdowncapture={notePress}
	onpagehide={flushOnHide}
	onpastecapture={handlePaste}
/>
<svelte:document
	onvisibilitychange={() => {
		if (document.visibilityState === 'hidden') flushOnHide();
	}}
/>

{#if isOpen && note}
	<div
		bind:this={editorOverlay}
		class={styles.overlay}
		data-editor-overlay
		data-handed-over={handedOver ? '' : undefined}
		role="presentation"
		onpointerdown={handleBackdropPointerDown}
		onclick={handleBackdropClick}
		ondragenter={handleFileDragEnter}
		ondragovercapture={handleFileDragOver}
		ondragleave={handleFileDragLeave}
		ondropcapture={handleFileDrop}
	>
		<div class={styles.sheetWrap({ expanded })} role="presentation">
			<!-- Clicking blank editor chrome is a pointer convenience; keyboard users focus the fields directly. -->
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<div class={styles.sheetBox({ expanded })}>
				<div
					bind:this={editorDialog}
					{@attach noteLayer}
					class={editorDialogClass}
					role="dialog"
					tabindex="-1"
					aria-modal="true"
					aria-label="Note editor"
					onpointerdowncapture={rememberPressedField}
					onpointerdown={beginEditorTouch}
					onpointermove={moveEditorTouch}
					onpointerup={completeEditorTouch}
					onpointercancel={cancelEditorTouch}
					onclick={focusBodyFromPage}
				>
					<!-- Header -->
					<header class={styles.header}>
						<button
							{@attach pressOnTouchRelease}
							type="button"
							class={iconButton({ variant: 'ghost', size: 'standard' })}
							title="Close note"
							onclick={() => void close()}
							aria-label="Close note"
						>
							<ChevronLeft size={24} aria-hidden="true" />
						</button>

						<div class={spacer()} aria-hidden="true"></div>

						<div class={styles.reminderGroup}>
							{#if !historyPreview && !note.trashed && !note.archived}
								{#if note.reminder != null}
									<button
										{@attach pressOnTouchRelease}
										type="button"
										class={styles.reminderButton}
										title={reminderOverdue ? `Overdue · ${reminder?.text}` : reminder?.text}
										onclick={openReminder}
										aria-label={reminder?.aria}
									>
										<ReminderLabel reminder={note.reminder} repeat={note.repeat} variant="chip" />
									</button>
								{/if}
								<button
									bind:this={reminderBell}
									{@attach pressOnTouchRelease}
									type="button"
									class={cx(
										iconButton({ variant: 'ghost', size: 'sm' }),
										note.reminder == null
											? ''
											: noteEditorReminderTone[reminderOverdue ? 'overdue' : 'active']
									)}
									title="Reminder"
									onclick={openReminder}
									aria-label="Reminder"
								>
									<Bell size={20} aria-hidden="true" />
								</button>
								<button
									{@attach pressOnTouchRelease}
									type="button"
									class={iconButton({ variant: 'ghost', size: 'sm' })}
									title={note.pinned ? 'Unpin' : 'Pin'}
									onclick={() => commit({ pinned: !note.pinned })}
									aria-label="Pin"
									aria-pressed={note.pinned}
								>
									<Pin size={20} fill={note.pinned ? 'currentColor' : 'none'} aria-hidden="true" />
								</button>
								<!-- Named for what it does: a blur in lists, not a lock. -->
								<button
									{@attach pressOnTouchRelease}
									type="button"
									class={iconButton({ variant: 'ghost', size: 'sm' })}
									title="{note.secret ? 'Show preview' : 'Hide preview'} — {PREVIEW_HELP}"
									onclick={togglePreview}
									aria-label={note.secret ? 'Show preview' : 'Hide preview'}
									aria-describedby={previewHelpId}
								>
									<!-- The slashed eye offers to hide; the open eye, to show again. -->
									{#if note.secret}
										<Eye size={20} class={noteEditorReminderTone.active} aria-hidden="true" />
									{:else}
										<EyeOff size={20} aria-hidden="true" />
									{/if}
								</button>
								<span id={previewHelpId} class={visuallyHidden}>{PREVIEW_HELP}</span>
							{/if}
							<!-- iOS's bar above the keys is removed in the app; this lowers the keyboard instead. -->
							<button
								type="button"
								class={cx(iconButton({ variant: 'ghost', size: 'sm' }), styles.whileTyping)}
								title="Hide keyboard"
								onpointerdown={holdFieldThroughTouch}
								ontouchend={finishTypingOnRelease}
								onclick={finishTyping}
								aria-label="Hide keyboard"
							>
								<Check size={20} aria-hidden="true" />
							</button>
							<button
								{@attach pressOnTouchRelease}
								type="button"
								class={cx(iconButton({ variant: 'ghost', size: 'sm' }), styles.unlessTyping)}
								title={expanded ? 'Shrink note' : 'Expand note'}
								onclick={toggleExpanded}
								aria-label={expanded ? 'Shrink note' : 'Expand note'}
							>
								{#if expanded}
									<Minimize2 size={20} aria-hidden="true" />
								{:else}
									<Maximize2 size={20} aria-hidden="true" />
								{/if}
							</button>
						</div>
					</header>
					{#if syncStore.account && !note.trashed}
						{#key syncStore.account.accountId}
							<TimeTravel
								bind:this={timeTravel}
								account={syncStore.account}
								{note}
								previewEntry={historyPreview?.entry ?? null}
								{restoreConfirmOpen}
								{restoringPreview}
								restoreError={historyRestoreError}
								onPreviewVersion={previewHistoryVersion}
								onCancelPreview={exitHistoryPreview}
								onStartRestore={beginRestoreConfirmation}
								onCancelRestore={cancelRestoreConfirmation}
								onConfirmRestore={() => void confirmHistoryRestore()}
							/>
						{/key}
					{/if}

					<div
						bind:this={editorScroller}
						{@attach absorbDismissingPress}
						class={cx(
							'note-scrollbar-hidden scrollable',
							styles.scroller,
							historyPreview && styles.scrollerPreview,
							syncStore.account && !note.trashed && styles.scrollerWithHistory,
							uiStore.rawMarkdown && styles.rawScroller,
							!historyPreview && photosFillEditor ? styles.scrollerFill : undefined
						)}
					>
						{#if historyPreview}
							{#key historyPreview.entry.historyId}
								<div class={styles.historyPreviewContent}>
									<h1 class={styles.historyPreviewTitle}>
										{historyPreview.note.title || 'Untitled note'}
									</h1>
									<BodyEditor
										body={historyPreview.note.body}
										readOnly
										placeholder="This note has no text."
									/>
									{#if historyPreview.note.images?.length}
										<div class={styles.historyPreviewMedia}>
											{#each historyPreview.note.images as image (image.id)}
												{#if image.mime.startsWith('image/')}
													<img
														class={styles.historyPreviewImage}
														src={image.dataUrl}
														alt={image.name || 'Note attachment'}
														width={image.width}
														height={image.height}
														decoding="async"
													/>
												{:else}
													<span class={styles.historyPreviewAttachment}>
														{image.name || 'Attachment'}
													</span>
												{/if}
											{/each}
										</div>
									{/if}
									{#if historyPreview.missingAttachments}
										<p class={styles.historyPreviewMissing} data-history-missing>
											{historyPreview.missingAttachments === 1
												? 'An attachment from this version was deleted and is no longer stored.'
												: `${historyPreview.missingAttachments} attachments from this version were deleted and are no longer stored.`}
										</p>
									{/if}
								</div>
							{/key}
						{:else}
							<textarea
								data-note-title
								readonly={note.trashed}
								placeholder="Title"
								enterkeyhint="next"
								bind:value={title}
								use:growWithText={title}
								onbeforeinput={handleTitleBeforeInput}
								oninput={handleTitleInput}
								onpaste={handleTitlePaste}
								onkeydown={handleTitleKeydown}
								rows="1"
								class:markdown-raw={uiStore.rawMarkdown}
								class={titleField}></textarea>

							{#if activity}
								<p class={styles.meta} data-note-meta>
									<time datetime={new Date(activity.at).toISOString()} title={activity.detail}>
										{activityLabel}
									</time>
								</p>
							{/if}

							<BodyEditor
								bind:this={bodyEditor}
								readOnly={note?.trashed === true}
								bind:body
								{title}
								onRestoreTitle={restoreTitle}
								oninput={markBodyEdited}
								{transformPaste}
								onOpenPhoto={(id) => void footer?.openPhoto(id)}
								hasPhoto={(id) =>
									images.some((image) => image.id === id && isImageAttachment(image))}
								placeholder="Take a note… type [ ] for a checklist, - for a bullet, Tab for sub-task"
							/>
						{/if}
					</div>

					{#if !historyPreview}
						{#if fileDropActive}
							<FileDropHint />
						{/if}

						<!-- The Share button only swaps its icon. Polite and not a status role, as in search. -->
						<p class={liveStatus} aria-live="polite">{copyFlash ? 'Copied' : ''}</p>
						<NoteEditorFooter
							bind:this={footer}
							bind:images
							bind:body
							noteId={note.id}
							hasLabels={(note.labels?.length ?? 0) > 0}
							showShare={true}
							showArchive={true}
							showDelete={true}
							archived={note.archived}
							trashed={note.trashed}
							{copyFlash}
							saveFailed={!!saveFailed}
							fillPhotos={photosFillEditor}
							onPhotosAdded={placePhotos}
							color={note.color}
							onOpenColor={() => openFooterPopup(() => (paletteOpen = true))}
							onOpenTags={() => openFooterPopup(() => (labelOpen = true))}
							onCopy={() => void copyNote()}
							onShare={() => void shareNote()}
							onExport={exportNote}
							onRestore={() => void close('restore')}
							onArchive={() => void close('archive')}
							onDelete={() => void close('delete')}
							onImagesChange={(imgs) => commitNow(imgs)}
							onBeforeRemove={() => {
								bodyEditor?.finishInput?.();
								commitDraft();
							}}
						/>
					{/if}
				</div>
			</div>
		</div>
	</div>

	{#if paletteOpen}
		<AppDialog
			open
			onClose={() => (paletteOpen = false)}
			label="Colour"
			classes={{
				backdrop: dialogBackdrop,
				positioner: styles.subDialogPositioner,
				panel: styles.popupContent
			}}
			positioner={editorPopupTouch}
			{...popupFocus}
		>
			<ColorPalette
				color={note.color}
				onSelect={(c) => {
					commit({ color: c });
					paletteOpen = false;
				}}
			/>
		</AppDialog>
	{/if}

	{#if reminderOpen}
		<AppDialog
			open
			onClose={() => (reminderOpen = false)}
			label="Reminder"
			classes={{
				backdrop: dialogBackdrop,
				positioner: styles.subDialogPositioner,
				panel: styles.popupContent
			}}
			positioner={{ 'data-editor-popup': '' }}
			{...popupFocus}
			initialFocusEl={() => reminderPicker?.initialFocus() ?? null}
			finalFocusEl={() =>
				// The chip that opened it goes with the reminder; the bell beside it stays.
				popupFocus.finalFocusEl?.() ?? (note?.reminder == null ? reminderBell : null)}
		>
			<ReminderPicker
				bind:this={reminderPicker}
				reminder={note.reminder}
				repeat={note.repeat}
				onApply={(r, repeat) => {
					commit({ reminder: r, repeat: repeat ?? undefined });
					notesStore.reminderChanged();
				}}
				onClose={() => {
					reminderOpen = false;
				}}
			/>
		</AppDialog>
	{/if}

	{#if labelOpen}
		<AppDialog
			open
			onClose={() => (labelOpen = false)}
			label="Labels"
			onEscapeKeyDown={(event) => labelMenu?.onEscapeKeyDown(event)}
			classes={{
				backdrop: dialogBackdrop,
				positioner: styles.subDialogPositioner,
				panel: styles.popupContent
			}}
			positioner={editorPopupTouch}
			initialFocusEl={() => labelMenu?.initialFocus() ?? null}
			{...popupFocus}
		>
			<LabelMenu
				bind:this={labelMenu}
				noteId={note.id}
				onClose={() => {
					labelOpen = false;
				}}
			/>
		</AppDialog>
	{/if}
{/if}
