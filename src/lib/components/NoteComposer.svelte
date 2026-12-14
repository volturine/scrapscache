<script lang="ts">
	// The "Take a note…" bar at the top of a feed. It opens into a title, a body and
	// the editor's own footer, laid over the feed from the bar's place so the cards
	// under it do not move, and writes a real note as soon as there is something to
	// keep, so nothing typed is lost; the feed leaves that note out until the bar is
	// put away. Done, Esc or a click outside keep a note with content and drop an
	// empty one. A paste or a drop takes files and markdown headings the way the
	// editor does.
	import { flushSync, onMount, tick, untrack } from 'svelte';
	import { css, cx } from 'styled-system/css';
	import { button, iconButton, noteSurface } from 'styled-system/recipes';
	import {
		iconSizeMd as iconMd,
		noteComposerStyles as styles,
		pickerDialogStyles as picker
	} from '$panda/styles';
	import AppDialog from './AppDialog.svelte';
	import BodyEditor from './BodyEditor.svelte';
	import ColorPalette from './ColorPalette.svelte';
	import FileDropHint from './FileDropHint.svelte';
	import LabelMenu from './LabelMenu.svelte';
	import NoteEditorFooter from './NoteEditorFooter.svelte';
	import ReminderLabel from './ReminderLabel.svelte';
	import ReminderPicker from './ReminderPicker.svelte';
	import Tooltip from './Tooltip.svelte';
	import { composing } from '#lib/imeEnter.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import { revealEditorField } from '#lib/editorVisibility.js';
	import type { NotePatch, ReminderRepeat } from '#lib/model/index.js';
	import { splitPastedHeading } from '#lib/checklistBody.js';
	import { mergeHydratedImages } from '#lib/noteAttachmentHydration.js';
	import { readCopiedNotePaste } from '#lib/noteClipboard.js';
	import { dataTransferHasFiles, dragLeftElement, getClipboardFiles } from '#lib/noteImages.js';
	import { photoMarker } from '#lib/photoMarker.js';
	import { focusBodyEditorSync } from '#lib/bodyCaret.js';
	import {
		composerStore,
		type ComposerSeed,
		type HandOffCaret
	} from '#lib/stores/composer.svelte.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { notePutAway } from '#lib/stores/editSession.js';
	import { reminderStore } from '#lib/stores/reminders.svelte.js';
	import { storagePersistenceStore } from '#lib/stores/storagePersistence.svelte.js';
	import { syncStore } from '#lib/stores/sync.svelte.js';
	import { uiStore, type View } from '#lib/stores/ui.svelte.js';
	import type { NoteColor, NoteImage } from '#lib/types.js';
	import { plainLine } from '#lib/noteLine.js';
	import { growWithText, keepOnOneLine, singleLineTitle } from '#lib/titleField.js';
	import { reminderTimeForDay } from '#lib/utils.js';
	import { AlarmClock, Image, Maximize2, PenLine, SquareCheck } from '@lucide/svelte';

	const COMMIT_DEBOUNCE_MS = 800;
	const COMMIT_MAX_WAIT_MS = 2500;
	const OUTSIDE_TAP_SLOP_PX = 10;

	let {
		labels = [],
		reminderDay = null,
		placeholder = 'Take a note…'
	}: {
		/** Labels a new note starts with: the label view's own. */
		labels?: string[];
		/** A day ("YYYY-MM-DD") a new note gets a reminder on: the reminders view's. */
		reminderDay?: string | null;
		placeholder?: string;
	} = $props();

	const { openNote } = useEditorActions();

	let root = $state<HTMLElement | null>(null);
	let bodyScroller = $state<HTMLDivElement | null>(null);
	let open = $state(false);
	let draftId = $state<string | null>(null);
	let title = $state('');
	let body = $state('');
	let images = $state<NoteImage[]>([]);
	let color = $state<NoteColor>('default');
	let reminder = $state<number | null>(null);
	let repeat = $state<ReminderRepeat | null>(null);
	// Snapshotted when the composer opens so switching views or workspaces cannot
	// contaminate a draft with the destination view's label or write to another store.
	let draftLabels = $state<string[]>([]);
	let draftProfileId: string | null = null;
	let openedView: View | null = null;
	let openedLabelId: string | null = null;
	let prefilledReminder: number | null = null;
	let reminderEdited = false;
	let titleEdited = false;
	let bodyEdited = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
	let revealFrame: number | null = null;
	let titleInput = $state<HTMLTextAreaElement | null>(null);
	let bodyEditor = $state<BodyEditor | undefined>();
	let footer = $state<NoteEditorFooter | undefined>();
	let reminderPicker = $state<ReminderPicker | undefined>();
	let paletteOpen = $state(false);
	let labelOpen = $state(false);
	let reminderOpen = $state(false);
	let fileDropActive = $state(false);
	let transitioning = false;
	let unmounting = false;
	let lastCaret: HandOffCaret | null = null;

	/** The written note, for what other controls changed on it (labels, a reminder). */
	const draft = $derived(draftId ? notesStore.notes.find((n) => n.id === draftId) : undefined);
	const hasLabels = $derived((draft?.labels.length ?? draftLabels.length) > 0);
	const shownReminder = $derived(draft ? draft.reminder : reminder);
	const shownRepeat = $derived(draft ? (draft.repeat ?? null) : repeat);
	const popupOpen = $derived(paletteOpen || labelOpen || reminderOpen);

	/** Words in the body, not counting an empty checklist or bullet row. */
	function bodyHasText(text = body): boolean {
		return text.split('\n').some((line) => plainLine(line) !== '');
	}

	function hasContent(text = body): boolean {
		return title.trim() !== '' || bodyHasText(text) || images.length > 0;
	}

	function clearCommitTimers() {
		if (timer) clearTimeout(timer);
		timer = null;
		if (maxWaitTimer) clearTimeout(maxWaitTimer);
		maxWaitTimer = null;
	}

	/** End an active IME composition and pull the current body string from BodyEditor. */
	function settleBody(): string {
		const settled = bodyEditor?.finishInput?.();
		return typeof settled === 'string' ? settled : body;
	}

	/** Keep the focused title or active body row visible inside the composer's scroller. */
	function revealFocusedCaret() {
		if (!open || !bodyScroller) return;
		const active = document.activeElement;
		if (!(active instanceof HTMLElement) || !bodyScroller.contains(active)) return;
		let target: HTMLElement = active;
		if (active.matches('[data-body-editor]')) {
			const anchor = window.getSelection()?.anchorNode;
			const anchorEl = anchor instanceof Element ? anchor : anchor?.parentElement;
			const selectedLine = anchorEl?.closest('[data-editor-line]') as HTMLElement | null;
			if (selectedLine && active.contains(selectedLine)) target = selectedLine;
		}
		const targetHeight = target.getBoundingClientRect().height;
		const safePadding = Math.min(
			12,
			Math.max(0, Math.floor((bodyScroller.clientHeight - targetHeight) / 2))
		);
		revealEditorField(bodyScroller, target, safePadding);
	}

	function queueCaretReveal() {
		if (unmounting) return;
		if (revealFrame !== null) cancelAnimationFrame(revealFrame);
		revealFrame = requestAnimationFrame(() => {
			revealFrame = null;
			revealFocusedCaret();
		});
	}

	/** The note on disk, made the first time there is a reason to have one. */
	function ensureNote(bodyOverride?: string): string {
		if (draftId) return draftId;
		if (bodyOverride !== undefined) {
			body = bodyOverride;
		} else {
			const synced = bodyEditor?.syncBodyNow?.();
			if (typeof synced === 'string') body = synced;
		}
		const note = notesStore.createNote({
			title,
			body,
			images,
			color,
			labels: draftLabels,
			reminder,
			...(repeat ? { repeat } : {})
		});
		if (!reminderEdited && prefilledReminder != null && reminder === prefilledReminder) {
			composerStore.markSeededReminder(note.id, prefilledReminder);
		}
		storagePersistenceStore.requestOnce();
		titleEdited = false;
		bodyEdited = false;
		draftId = note.id;
		composerStore.draftId = note.id;
		return note.id;
	}

	function scheduleCommit() {
		if (unmounting) return;
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => {
			clearCommitTimers();
			commitDraft();
		}, COMMIT_DEBOUNCE_MS);
		if (!maxWaitTimer) {
			maxWaitTimer = setTimeout(() => {
				clearCommitTimers();
				commitDraft();
			}, COMMIT_MAX_WAIT_MS);
		}
	}

	/** Save what was typed since the last time, plus any explicit change. */
	function commitDraft(patch: NotePatch = {}) {
		bodyEditor?.syncBodyNow?.();
		clearCommitTimers();
		const next: NotePatch = { ...patch };
		if (titleEdited) next.title = title;
		if (bodyEdited) next.body = body;
		titleEdited = false;
		bodyEdited = false;
		// Nothing worth a note yet: an empty bar, or a checklist row with no words.
		if (!draftId && !hasContent()) return;
		const id = ensureNote();
		if (Object.keys(next).length > 0) notesStore.updateNote(id, next);
	}

	/** Capture where the caret currently sits so "Open in the editor" keeps it. */
	function captureCaret(): HandOffCaret {
		if (titleInput && document.activeElement === titleInput) {
			return {
				field: 'title',
				start: titleInput.selectionStart ?? title.length,
				end: titleInput.selectionEnd ?? title.length
			};
		}
		const point = bodyEditor?.caretPoint?.() ?? null;
		if (point) return { field: 'body', line: point.line, offset: point.offset };
		if (lastCaret) return lastCaret;
		return { field: 'body', line: null, offset: null };
	}

	function rememberTitleCaret() {
		if (!titleInput) return;
		lastCaret = {
			field: 'title',
			start: titleInput.selectionStart ?? title.length,
			end: titleInput.selectionEnd ?? title.length
		};
	}

	function rememberBodyCaret() {
		const point = bodyEditor?.caretPoint?.() ?? null;
		if (point) lastCaret = { field: 'body', line: point.line, offset: point.offset };
	}

	function rememberCurrentCaret() {
		if (titleInput && document.activeElement === titleInput) {
			rememberTitleCaret();
			return;
		}
		rememberBodyCaret();
	}

	function hasPendingAttachments(): boolean {
		return footer?.hasPendingAttachments() ?? false;
	}

	function anchorElementForRect(
		anchor: Element | undefined,
		rect: DOMRect | null
	): Element | undefined {
		if (anchor?.isConnected) return anchor;
		if (rect && (rect.width > 0 || rect.height > 0)) {
			const proxy = document.createElement('span');
			proxy.getBoundingClientRect = () => rect;
			return proxy;
		}
		return undefined;
	}

	function openWith(seed: ComposerSeed = {}, anchor?: Element) {
		if (transitioning) return;
		const opening = !open;
		const anchorRect = anchor?.getBoundingClientRect() ?? null;
		if (opening) {
			title = seed.title ?? '';
			body = seed.checklist ? '- [ ] ' : (seed.body ?? '');
			images = seed.images ? seed.images.map((image) => ({ ...image })) : [];
			color = 'default';
			prefilledReminder = reminderDay ? reminderTimeForDay(reminderDay) : null;
			reminder = prefilledReminder;
			repeat = null;
			reminderEdited = false;
			draftLabels = [...labels];
			draftProfileId = syncStore.activePid;
			openedView = uiStore.view;
			openedLabelId = uiStore.activeLabelId;
			lastCaret = null;
			open = true;
		} else if (seed.title || seed.body || seed.images?.length) {
			// Already open: what is handed over joins what is there rather than being lost.
			bodyEditor?.syncBodyNow?.();
			let incoming = seed.body ?? '';
			if (seed.title) {
				if (title.trim() === '') {
					title = seed.title;
					titleEdited = true;
				} else {
					incoming = incoming ? `${seed.title}\n${incoming}` : seed.title;
				}
			}
			if (incoming) {
				const next = body.trim() === '' ? incoming : `${body}\n${incoming}`;
				body = next;
				bodyEdited = true;
				void bodyEditor?.replaceBodyWithText(next);
			}
			if (seed.images?.length) {
				const nextImages = [...images, ...seed.images.map((image) => ({ ...image }))];
				images = nextImages;
				commitDraft({ images: nextImages });
			} else {
				commitDraft();
			}
		}
		// Pasted text or photos are a note already; a blank bar waits for the first key.
		if (seed.title || seed.body || seed.images?.length) ensureNote();
		if (opening) {
			// Render synchronously inside the click/tap gesture so iOS raises the keyboard
			// on "Take a note…" and "New checklist" and anchors the iPad photo picker at the button.
			flushSync();
			if (seed.title || seed.body || seed.checklist) {
				const bodyEl = root?.querySelector<HTMLElement>('[data-body-editor]');
				if (!focusBodyEditorSync(bodyEl, 0, null)) bodyEditor?.focusDefault();
			} else if (!seed.attach) {
				titleInput?.focus();
			}
			if (seed.attach === 'drawing') void footer?.openCanvas();
			else if (seed.attach === 'photo') {
				footer?.openAttach(anchorElementForRect(anchor, anchorRect), { accept: 'image/*' });
			}
			if (seed.files?.length) footer?.handlePickedFiles(seed.files);
		} else {
			void tick().then(() => {
				// Asked again with nothing new, an open bar leaves the writer wherever they are.
				if (seed.title || seed.body || seed.checklist) bodyEditor?.focusDefault();
				if (seed.attach === 'drawing') void footer?.openCanvas();
				else if (seed.attach === 'photo') {
					footer?.openAttach(anchorElementForRect(anchor, anchorRect), { accept: 'image/*' });
				}
				if (seed.files?.length) footer?.handlePickedFiles(seed.files);
			});
		}
	}

	function reset() {
		clearCommitTimers();
		if (revealFrame !== null) {
			cancelAnimationFrame(revealFrame);
			revealFrame = null;
		}
		open = false;
		fileDropActive = false;
		paletteOpen = false;
		labelOpen = false;
		reminderOpen = false;
		draftId = null;
		title = '';
		body = '';
		images = [];
		color = 'default';
		reminder = null;
		repeat = null;
		draftLabels = [];
		draftProfileId = null;
		openedView = null;
		openedLabelId = null;
		prefilledReminder = null;
		reminderEdited = false;
		titleEdited = false;
		bodyEdited = false;
		lastCaret = null;
	}

	/** Put the bar away at once: text commits now; any pending import finishes in the background. */
	function finish(): Promise<void> {
		if (!open || transitioning) return Promise.resolve();
		transitioning = true;
		try {
			const pending = hasPendingAttachments();
			const pendingWork = pending ? (footer?.waitForPendingAttachments() ?? null) : null;
			const settled = settleBody();
			clearCommitTimers();
			const hasBodyWords = bodyHasText(settled);
			const cleanedBody = hasBodyWords ? settled : '';
			if (!hasBodyWords && body !== '') {
				body = '';
				if (draftId) bodyEdited = true;
			}
			const hasWrittenContent = hasContent(cleanedBody);
			let id = draftId;
			if (!id) {
				if (hasWrittenContent) {
					id = ensureNote(cleanedBody);
				}
			} else {
				const patch: NotePatch = {};
				if (titleEdited) patch.title = title;
				if (bodyEdited) patch.body = cleanedBody;
				titleEdited = false;
				bodyEdited = false;
				if (Object.keys(patch).length > 0) notesStore.updateNote(id, patch);
			}
			reset();
			if (pendingWork) {
				// If the note already has content, show it in the feed at once; if it is
				// still blank, keep it hidden until the import settles and is checked.
				if (id && hasWrittenContent && composerStore.draftId === id) {
					composerStore.draftId = null;
				}
				void pendingWork.finally(async () => {
					if (id) await notesStore.discardIfEmpty(id);
					if (id && composerStore.draftId === id) composerStore.draftId = null;
					if (id) void notePutAway();
				});
				return Promise.resolve();
			}
			if (id) {
				void notesStore.discardIfEmpty(id).finally(() => {
					if (composerStore.draftId === id) composerStore.draftId = null;
					void notePutAway();
				});
			}
			return Promise.resolve();
		} finally {
			transitioning = false;
		}
	}

	/** Carry what was typed into the full editor. */
	function completeHandOff(caret: HandOffCaret) {
		settleBody();
		commitDraft();
		const id = ensureNote();
		composerStore.setHandOffCaret(caret);
		// Keep composerStore.draftId set until the editor closes so the feed never
		// flashes a duplicate card behind the editor; openNote moves focus synchronously
		// within this gesture before the composer's fields unmount.
		openNote(id);
		reset();
	}

	function openInEditor() {
		if (!open || transitioning) return;
		const caret = captureCaret();
		transitioning = true;
		try {
			completeHandOff(caret);
		} finally {
			transitioning = false;
		}
	}

	function onTitleKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' && !composing(event)) {
			event.preventDefault();
			bodyEditor?.focusDefault();
		}
	}

	function onTitleInput(event: Event & { currentTarget: HTMLTextAreaElement }) {
		title = keepOnOneLine(event.currentTarget);
		titleEdited = true;
		rememberTitleCaret();
		scheduleCommit();
		queueCaretReveal();
	}

	function restoreTitle(next: string, selection: { start: number; end: number } | null) {
		title = next;
		titleEdited = true;
		scheduleCommit();
		if (!selection) return;
		void tick().then(() => {
			if (!titleInput) return;
			titleInput.focus();
			titleInput.setSelectionRange(selection.start, selection.end);
		});
	}

	/** On an empty note a pasted markdown heading becomes the title, as in the editor. */
	function transformPaste(text: string): string | null {
		if (title || body) return null;
		const split = splitPastedHeading(text);
		if (!split) return null;
		title = split.title;
		titleEdited = true;
		return split.body;
	}

	// Same empty-note rule when the paste lands on the title field itself.
	function onTitlePaste(event: ClipboardEvent) {
		if (title || body) return;
		const text = event.clipboardData?.getData('text/plain');
		if (!text) return;
		const split = splitPastedHeading(text);
		if (!split) return;
		event.preventDefault();
		title = split.title;
		titleEdited = true;
		scheduleCommit();
		if (split.body) void bodyEditor?.replaceBodyWithText(split.body);
	}

	function insertCopiedTextIntoTitle(text: string) {
		if (!titleInput || !text) return;
		const start = titleInput.selectionStart ?? title.length;
		const end = titleInput.selectionEnd ?? start;
		const line = singleLineTitle(text);
		title = `${title.slice(0, start)}${line}${title.slice(end)}`;
		titleEdited = true;
		scheduleCommit();
		const caret = start + line.length;
		void tick().then(() => titleInput?.setSelectionRange(caret, caret));
	}

	/** Pasted files attach, wherever the caret is in the open bar. */
	function onPaste(event: ClipboardEvent) {
		if (!open) return;
		if (event.target instanceof Element && event.target.closest('.canvas-editor-shell')) return;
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
			if (event.target === titleInput && (title || body)) {
				insertCopiedTextIntoTitle(text);
			} else {
				bodyEditor?.insertTextAtCaret(text);
			}
			return;
		}
		const files = getClipboardFiles(event.clipboardData);
		if (files.length === 0) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		footer?.handlePickedFiles(files, bodyEditor?.caretPoint() ?? null);
	}

	function onDragOver(event: DragEvent) {
		if (!dataTransferHasFiles(event.dataTransfer)) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
		fileDropActive = true;
	}

	function onDragLeave(event: DragEvent) {
		if (!fileDropActive || !dragLeftElement(event, event.currentTarget)) return;
		fileDropActive = false;
	}

	/** Files dropped on the bar attach to its note, opening the bar first if it is closed. */
	function onDrop(event: DragEvent) {
		if (!dataTransferHasFiles(event.dataTransfer)) return;
		event.preventDefault();
		fileDropActive = false;
		const files = Array.from(event.dataTransfer?.files ?? []);
		if (files.length === 0) return;
		if (open) footer?.handlePickedFiles(files);
		else openWith({ files });
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !open || popupOpen || event.defaultPrevented) return;
		const target = event.target;
		if (
			target instanceof Element &&
			target.closest('[role="dialog"], [role="menu"], .canvas-editor-shell')
		) {
			return;
		}
		event.preventDefault();
		void finish();
	}

	// Store-owned attachment undo/redo and remote edits update untouched fields.
	$effect(() => {
		const current = draft;
		if (!current) return;
		untrack(() => {
			if (!titleEdited && current.title !== title) {
				title = current.title;
			}
			images = mergeHydratedImages(current.images ?? [], images);
			if (!bodyEdited && current.body !== body && bodyEditor?.adoptBody(current.body)) {
				body = current.body;
			}
		});
	});

	// Switching views under an open composer finishes the draft first, keeping its original label.
	$effect(() => {
		if (!open) return;
		const viewChanged =
			(openedView !== null && uiStore.view !== openedView) ||
			(openedLabelId !== null && uiStore.activeLabelId !== openedLabelId) ||
			(openedView === 'label' && uiStore.activeLabelId !== openedLabelId) ||
			uiStore.labelsOpen;
		if (viewChanged) untrack(() => void finish());
	});

	// An external workspace switch must not leave an old draftId pointed at the new store.
	$effect(() => {
		if (!open) return;
		const pid = syncStore.activePid;
		if (draftProfileId && pid !== draftProfileId) {
			untrack(() => {
				const staleId = draftId;
				reset();
				if (staleId && composerStore.draftId === staleId) composerStore.draftId = null;
			});
		}
	});

	// When the composer scroller shrinks (software keyboard rising), keep the caret row in view.
	$effect(() => {
		if (!open || !bodyScroller) return;
		const el = bodyScroller;
		const observer =
			typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => queueCaretReveal());
		observer?.observe(el);
		const viewport = window.visualViewport;
		viewport?.addEventListener('resize', queueCaretReveal);
		window.addEventListener('resize', queueCaretReveal);
		return () => {
			observer?.disconnect();
			viewport?.removeEventListener('resize', queueCaretReveal);
			window.removeEventListener('resize', queueCaretReveal);
		};
	});

	/**
	 * The bar went with what it was writing, the view changed under it from the
	 * palette, say. The draft is saved as it stands and let go, so the feed shows it
	 * again. A file still coming in goes with the bar's footer.
	 */
	function putAwayOnUnmount() {
		unmounting = true;
		// A press elsewhere (a place's tab) has already begun putting it away.
		if (!open || transitioning) {
			clearCommitTimers();
			if (revealFrame !== null) {
				cancelAnimationFrame(revealFrame);
				revealFrame = null;
			}
			return;
		}
		const pendingWork = hasPendingAttachments()
			? (footer?.waitForPendingAttachments() ?? null)
			: null;
		// The body's own editor goes after this teardown, so its last keys and active
		// IME composition still count; taken from what it hands back.
		const synced = settleBody();
		clearCommitTimers();
		if (revealFrame !== null) {
			cancelAnimationFrame(revealFrame);
			revealFrame = null;
		}
		const hasBodyWords = bodyHasText(synced);
		const text = hasBodyWords ? synced : '';
		if (!draftId) {
			if (title.trim() === '' && text === '' && images.length === 0) {
				return;
			}
			const id = ensureNote(text);
			void notesStore.discardIfEmpty(id).finally(() => {
				if (composerStore.draftId === id) composerStore.draftId = null;
				void notePutAway();
			});
			return;
		}
		const id = draftId;
		const patch: NotePatch = {};
		if (titleEdited) patch.title = title;
		if (bodyEdited || (!hasBodyWords && synced !== '')) patch.body = text;
		titleEdited = false;
		bodyEdited = false;
		if (Object.keys(patch).length > 0) notesStore.updateNote(id, patch);
		if (pendingWork) {
			void pendingWork.finally(async () => {
				await notesStore.discardIfEmpty(id);
				if (composerStore.draftId === id) composerStore.draftId = null;
				void notePutAway();
			});
			return;
		}
		void notesStore.discardIfEmpty(id).finally(() => {
			if (composerStore.draftId === id) composerStore.draftId = null;
			void notePutAway();
		});
	}

	$effect(() => {
		composerStore.writing = open;
		return () => {
			composerStore.writing = false;
		};
	});

	onMount(() => {
		const detach = composerStore.attach(
			(seed) => openWith(seed),
			() => finish()
		);
		const flushOnHide = () => {
			if (!open) return;
			settleBody();
			commitDraft();
		};
		const onVisibilityChange = () => {
			if (document.visibilityState === 'hidden') flushOnHide();
		};
		// Capture phase runs before notesStore's bubble-phase mirrorToLS listeners.
		window.addEventListener('visibilitychange', onVisibilityChange, true);
		window.addEventListener('pagehide', flushOnHide, true);
		return () => {
			window.removeEventListener('visibilitychange', onVisibilityChange, true);
			window.removeEventListener('pagehide', flushOnHide, true);
			detach();
			putAwayOnUnmount();
		};
	});

	function isInsideComposerOrOverlay(target: EventTarget | null): boolean {
		if (target instanceof Node && root?.contains(target)) return true;
		if (target instanceof HTMLInputElement && target.type === 'file') return true;
		return (
			target instanceof Element &&
			!!target.closest(
				'[data-app-overlay], [data-app-float], [data-over-modals], [role="alert"], [role="dialog"], [role="menu"], [data-scope="dialog"], .canvas-editor-shell'
			)
		);
	}

	function isFeedTapTarget(target: EventTarget | null): boolean {
		if (!(target instanceof Node) || isInsideComposerOrOverlay(target)) return false;
		const feed = root?.closest('main');
		if (feed) return feed.contains(target);
		// Standalone mount (unit tests without <main>): still exclude navigation chrome.
		return !(
			target instanceof Element &&
			target.closest(
				'header, nav, aside, [data-phone-tabs], [data-sidebar-drawer], [data-column-stack], [data-sync-attention-region]'
			)
		);
	}

	// Track every caret move inside the open composer (including iOS touch/IME edits
	// that do not emit keyup/mouseup) so "Open in the editor" always has the last caret.
	$effect(() => {
		if (!open) return;
		const onSelectionChange = () => {
			if (titleInput && document.activeElement === titleInput) {
				rememberTitleCaret();
				return;
			}
			const anchor = window.getSelection()?.anchorNode;
			if (anchor && root?.contains(anchor)) {
				rememberBodyCaret();
			}
		};
		document.addEventListener('selectionchange', onSelectionChange);
		return () => document.removeEventListener('selectionchange', onSelectionChange);
	});

	// Only a tap on the feed/content area closes the composer and is swallowed so no card
	// opens underneath. Keyboard clicks (detail === 0), reminder alerts, and navigation
	// chrome act on the first activation; drags from inside or scrolls stay open.
	$effect(() => {
		if (!open) return;
		let press: { x: number; y: number; feedTap: boolean } | null = null;

		const onPointerDown = (event: PointerEvent) => {
			const feedTap = !popupOpen && isFeedTapTarget(event.target);
			press = { x: event.clientX, y: event.clientY, feedTap };
			if (feedTap) {
				// Keep cards/buttons underneath from starting swipes or hold timers while
				// still allowing native vertical feed scrolling.
				event.stopPropagation();
			}
		};

		const onPointerCancel = () => {
			press = null;
		};

		const onClick = (event: MouseEvent) => {
			const current = press;
			press = null;
			if (popupOpen || event.detail === 0 || !current?.feedTap) return;
			if (!isFeedTapTarget(event.target)) return;
			if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > OUTSIDE_TAP_SLOP_PX) {
				return;
			}
			event.preventDefault();
			event.stopImmediatePropagation();
			void finish();
		};

		window.addEventListener('pointerdown', onPointerDown, true);
		window.addEventListener('pointercancel', onPointerCancel, true);
		window.addEventListener('click', onClick, true);
		return () => {
			window.removeEventListener('pointerdown', onPointerDown, true);
			window.removeEventListener('pointercancel', onPointerCancel, true);
			window.removeEventListener('click', onClick, true);
		};
	});
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
	bind:this={root}
	class={styles.root}
	aria-label="New note"
	data-note-composer
	data-open={open ? '' : undefined}
	onkeydown={onKeydown}
	onpastecapture={onPaste}
	ondragenter={onDragOver}
	ondragovercapture={onDragOver}
	ondragleave={onDragLeave}
	ondropcapture={onDrop}
>
	{#if fileDropActive}
		<FileDropHint />
	{/if}
	{#if !open}
		<div class={styles.bar}>
			<button type="button" class={styles.prompt} onclick={() => openWith()}>
				{placeholder}
			</button>
			<Tooltip content="New checklist">
				<button
					type="button"
					class={iconButton({ variant: 'ghost', size: 'standard' })}
					aria-label="New checklist"
					onclick={() => openWith({ checklist: true })}
				>
					<SquareCheck class={iconMd} aria-hidden="true" />
				</button>
			</Tooltip>
			<Tooltip content="New drawing">
				<button
					type="button"
					class={iconButton({ variant: 'ghost', size: 'standard' })}
					aria-label="New drawing"
					onclick={() => openWith({ attach: 'drawing' })}
				>
					<PenLine class={iconMd} aria-hidden="true" />
				</button>
			</Tooltip>
			<Tooltip content="New photo note">
				<button
					type="button"
					class={iconButton({ variant: 'ghost', size: 'standard' })}
					aria-label="New photo note"
					onclick={(event) => openWith({ attach: 'photo' }, event.currentTarget)}
				>
					<Image class={iconMd} aria-hidden="true" />
				</button>
			</Tooltip>
		</div>
	{:else}
		<div class={cx(styles.sheet, noteSurface({ color }))}>
			<div bind:this={bodyScroller} class={cx('scrollable', styles.scroller)}>
				<textarea
					bind:this={titleInput}
					class={styles.title}
					placeholder="Title"
					enterkeyhint="next"
					rows="1"
					bind:value={title}
					use:growWithText={title}
					oninput={onTitleInput}
					onkeydown={onTitleKeydown}
					onkeyup={rememberTitleCaret}
					onmouseup={rememberTitleCaret}
					onblur={rememberTitleCaret}
					onpaste={onTitlePaste}></textarea>
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<div class={styles.body} onkeyup={rememberBodyCaret} onmouseup={rememberBodyCaret}>
					<BodyEditor
						bind:this={bodyEditor}
						bind:body
						{title}
						onRestoreTitle={restoreTitle}
						oninput={() => {
							bodyEdited = true;
							rememberBodyCaret();
							scheduleCommit();
							queueCaretReveal();
						}}
						{transformPaste}
						onOpenPhoto={(id) => void footer?.openPhoto(id)}
						hasPhoto={(id) => images.some((image) => image.id === id)}
						placeholder="Take a note… type [ ] for a checklist, - for a bullet"
					/>
				</div>
				{#if shownReminder != null}
					<button
						type="button"
						class={styles.chip}
						aria-label="Edit reminder"
						onclick={() => (reminderOpen = true)}
					>
						<ReminderLabel reminder={shownReminder} repeat={shownRepeat} variant="chip" />
					</button>
				{/if}
			</div>
			<NoteEditorFooter
				bind:this={footer}
				inlinePreviews
				bind:images
				bind:body
				noteId={draftId}
				{hasLabels}
				{color}
				onOpenColor={() => (paletteOpen = true)}
				onOpenTags={() => {
					ensureNote();
					labelOpen = true;
				}}
				onImagesChange={(next) => commitDraft({ images: next })}
				onPhotosAdded={(photos, at) => {
					void bodyEditor?.insertLines(photos.map(photoMarker), at, { focus: false });
				}}
				onBeforeRemove={() => {
					settleBody();
					commitDraft();
				}}
				onBeforeQueueAttach={() => ensureNote()}
			>
				{#snippet trailing()}
					<Tooltip content="Reminder">
						<button
							type="button"
							class={iconButton({ variant: 'ghost', size: { base: 'compact', sm: 'standard' } })}
							title="Reminder"
							aria-label="Reminder"
							onclick={() => (reminderOpen = true)}
						>
							<AlarmClock
								class={iconMd}
								fill={shownReminder != null ? 'currentColor' : 'none'}
								aria-hidden="true"
							/>
						</button>
					</Tooltip>
					<Tooltip content="Open in the editor">
						<button
							type="button"
							class={iconButton({ variant: 'ghost', size: { base: 'compact', sm: 'standard' } })}
							title="Open in the editor"
							aria-label="Open in the editor"
							onpointerdown={rememberCurrentCaret}
							onmousedown={(event) => event.preventDefault()}
							onclick={openInEditor}
						>
							<Maximize2 class={iconMd} aria-hidden="true" />
						</button>
					</Tooltip>
					<button
						type="button"
						class={cx(button({ variant: 'primary', size: 'sm' }), styles.done)}
						onclick={() => void finish()}
					>
						Done
					</button>
				{/snippet}
			</NoteEditorFooter>
		</div>
	{/if}
</section>

{#if paletteOpen}
	<AppDialog
		open
		onClose={() => (paletteOpen = false)}
		label="Colour"
		classes={{
			portal: picker.layer,
			backdrop: picker.backdrop,
			positioner: picker.positioner,
			panel: css({ outline: 'none' })
		}}
	>
		<ColorPalette
			{color}
			onSelect={(next) => {
				color = next;
				paletteOpen = false;
				notesStore.updateNote(ensureNote(), { color: next });
			}}
		/>
	</AppDialog>
{/if}

{#if labelOpen && draftId}
	<AppDialog
		open
		onClose={() => (labelOpen = false)}
		label="Labels"
		classes={{
			portal: picker.layer,
			backdrop: picker.backdrop,
			positioner: picker.positioner,
			panel: css({ outline: 'none' })
		}}
	>
		<LabelMenu noteId={draftId} onClose={() => (labelOpen = false)} />
	</AppDialog>
{/if}

{#if reminderOpen}
	<AppDialog
		open
		onClose={() => (reminderOpen = false)}
		label="Reminder"
		classes={{
			portal: picker.layer,
			backdrop: picker.backdrop,
			positioner: picker.positioner,
			panel: css({ outline: 'none' })
		}}
		initialFocusEl={() => reminderPicker?.initialFocus() ?? null}
	>
		<ReminderPicker
			bind:this={reminderPicker}
			reminder={shownReminder}
			repeat={shownRepeat}
			onApply={(at, next) => {
				reminder = at;
				repeat = next;
				reminderEdited = true;
				reminderOpen = false;
				const id = ensureNote();
				composerStore.clearSeededReminder(id);
				notesStore.setReminder(id, at, next);
				reminderStore.sync(notesStore.notes);
			}}
			onClose={() => (reminderOpen = false)}
		/>
	</AppDialog>
{/if}
