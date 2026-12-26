<script lang="ts">
	import {
		canvasPreview,
		filePreview,
		iconSizeMd as iconMd,
		noteEditorStyles,
		photoPreview,
		pickerDialogStyles,
		popover
	} from '$panda/styles';
	import { css, cx } from 'styled-system/css';
	import {
		button,
		choiceCard,
		dialog,
		iconButton,
		menuItem,
		noteSurface
	} from 'styled-system/recipes';
	import { hstack, grid, flex } from 'styled-system/patterns';
	import { Dialog } from '@ark-ui/svelte/dialog';
	import { Menu } from '@ark-ui/svelte/menu';
	import { onDestroy, untrack, type Snippet } from 'svelte';
	import { slide } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import AttachmentFullscreen from '#lib/components/AttachmentFullscreen.svelte';
	import CanvasEditor from '#lib/components/CanvasEditor.svelte';
	import LinkBadge from '#lib/components/LinkBadge.svelte';
	import PhotoFullscreen from '#lib/components/PhotoFullscreen.svelte';
	import AppDialog from './AppDialog.svelte';
	import Tooltip from './Tooltip.svelte';
	import type { NoteColor, NoteImage } from '#lib/types.js';
	import {
		fileToNoteImage,
		isImageAttachment,
		isInlinePreviewable,
		fileIconLabel,
		formatBytes,
		dataUrlByteLength,
		openAttachment,
		looksLikePhoto,
		MAX_ATTACHMENT_BYTES
	} from '#lib/noteImages.js';
	import { isAnimated } from '#lib/animatedImage.js';
	import { keepFiles, type KeptFiles } from '#lib/unfinishedAttachments.js';
	import { displayImageSrc } from '#lib/imageThumb.js';
	import { holdKeyboardFrame, isKeyboardField } from '#lib/appViewport.js';
	import { pressOnTouchRelease } from '#lib/touchPress.js';
	import type { ImageQuality } from '#lib/imageOptimize.js';
	import {
		bodyHasPhotoMarker,
		retitlePhotoMarkers,
		type PhotoPlacement
	} from '#lib/photoMarker.js';
	import { extractHttpUrls, localLinkCard } from '#lib/linkPreview.js';
	import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { syncStore } from '#lib/stores/sync.svelte.js';
	import { sha256 } from '#lib/syncHash.js';
	import { formatStorageError } from '#lib/imageBlob.js';
	import { isCanvasAttachment, mergeCanvasEdit } from '#lib/canvasAttachment.js';
	import { mergeHydratedImages } from '#lib/noteAttachmentHydration.js';
	import {
		Archive,
		ArchiveRestore,
		Check,
		ChevronDown,
		ChevronUp,
		Copy,
		Download,
		Image,
		Link,
		Palette,
		Paperclip,
		PenLine,
		RotateCcw,
		Share2,
		Tag,
		Trash2,
		X
	} from '@lucide/svelte';

	let {
		images = $bindable<NoteImage[]>([]),
		body = $bindable(''),
		noteId = null as string | null,
		hasLabels = false,
		showShare = false,
		showArchive = false,
		showDelete = false,
		archived = false,
		trashed = false,
		copyFlash = false,
		saveFailed = false,
		fillPhotos = false,
		inlinePreviews = false,
		color = 'default' as NoteColor,
		onOpenColor,
		onOpenTags,
		onCopy,
		onShare,
		onExport,
		onRestore,
		onArchive,
		onDelete,
		onImagesChange,
		onBeforeRemove,
		onBeforeQueueAttach,
		onPhotosAdded,
		trailing
	}: {
		images?: NoteImage[];
		body?: string;
		noteId?: string | null;
		hasLabels?: boolean;
		showShare?: boolean;
		showArchive?: boolean;
		showDelete?: boolean;
		archived?: boolean;
		trashed?: boolean;
		copyFlash?: boolean;
		/** The note itself could not be stored; it is tried again. */
		saveFailed?: boolean;
		/** Grow the photo strip to the editor's free height (for notes with no body text). */
		fillPhotos?: boolean;
		/** The short composer reserves space for previews instead of covering its text. */
		inlinePreviews?: boolean;
		/** Note surface colour, so the preview toggle matches the sheet it sits on. */
		color?: NoteColor;
		onOpenColor?: () => void;
		onOpenTags?: () => void;
		onCopy?: () => void;
		/** Shares a link to the note: the system share sheet, or the clipboard without one. */
		onShare?: () => void;
		/** Saves the note as a Markdown file; rejects when it could not. */
		onExport?: () => Promise<void>;
		onRestore?: () => void;
		onArchive?: () => void;
		onDelete?: () => void;
		onImagesChange?: (images: NoteImage[]) => void;
		/** Commit pending editor text before the store removes its photo marker. */
		onBeforeRemove?: () => void;
		/** Ensure an unsaved draft note exists before queueing an accepted attachment import. */
		onBeforeQueueAttach?: () => string | null;
		/** Photos just attached by the writer, so the body can mark their place. */
		/** New photos and the caret they were pasted or dropped at, if any. */
		onPhotosAdded?: (photos: NoteImage[], at: PhotoPlacement | null) => void;
		/** Controls after Color, at the end of the footer: the composer's own. */
		trailing?: Snippet;
	} = $props();

	// Phones and most desktop browsers have a system share sheet; others copy the link.
	const canShareSheet = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

	let focusedImageIndex = $state<number | null>(null);
	let focusedAttachment = $state<NoteImage | null>(null);
	let canvasEditorOpen = $state(false);
	let focusedCanvas = $state<NoteImage | null>(null);
	let attachError = $state('');
	/** Counts what was asked to open: bytes that arrive late never replace what was opened since. */
	let openings = 0;
	let filesAwaitingQuality = $state<File[] | null>(null);
	let placementAwaitingQuality: PhotoPlacement | null = null;
	let focusBeforeQuality: Element | null = null;
	let footerEl = $state<HTMLElement | null>(null);
	let qualityProfileId: string | null = null;
	let previewsExpanded = $state(false);
	let disposed = false;
	let acceptingAttachments = true;
	const pickerCleanups = new Set<() => void>();
	let attachmentQueue: Promise<void> = Promise.resolve();
	let pendingAttachmentCount = $state(0);
	/** Picks not in the note yet, for the line that says so; saving them goes on without it. */
	let arrivingCount = $state(0);

	function ownsProfile(profileId: string): boolean {
		return !disposed && syncStore.activePid === profileId;
	}

	onDestroy(() => {
		disposed = true;
		acceptingAttachments = false;
		for (const cleanup of [...pickerCleanups]) cleanup();
	});

	const imageAttachments = $derived(images.filter(isImageAttachment));
	const canvases = $derived(images.filter(isCanvasAttachment));
	const photos = $derived(imageAttachments.filter((attachment) => !!displayImageSrc(attachment)));
	const pendingPhotos = $derived(
		imageAttachments.filter((attachment) => !displayImageSrc(attachment))
	);
	const files = $derived(images.filter((a) => !isImageAttachment(a) && !isCanvasAttachment(a)));
	const links = $derived(
		extractHttpUrls(body).flatMap((url) => {
			const card = localLinkCard(url);
			return card ? [card] : [];
		})
	);
	/** Shapes of loaded photos stored before their size was. */
	let loadedRatios = $state<Record<string, string>>({});
	/**
	 * In the filled strip a photo's box takes its width from its height and this. Left to
	 * the picture, WebKit makes the box as wide as the picture's own pixels.
	 */
	function photoRatio(photo: NoteImage): string | undefined {
		if (!fillPhotos) return undefined;
		const ratio =
			photo.width && photo.height ? `${photo.width} / ${photo.height}` : loadedRatios[photo.id];
		return ratio && `aspect-ratio: ${ratio}`;
	}
	const photoIndexById = $derived(new Map(photos.map((p, i) => [p.id, i])));
	const hasPreviews = $derived(
		canvases.length + files.length + links.length + photos.length + pendingPhotos.length > 0
	);
	// Fill mode keeps the panel open on its own; latch it so typing one character
	// (which ends fill mode) does not hide photos the user was just looking at.
	const showPreviews = $derived(hasPreviews && (previewsExpanded || fillPhotos));
	const showPreviewToggle = $derived(hasPreviews && !fillPhotos);
	// What the collapsed toggle is hiding, so it says more than "something".
	const previewCounts = $derived(
		[
			{ icon: Link, count: links.length },
			{ icon: Paperclip, count: files.length },
			{ icon: Image, count: canvases.length + photos.length + pendingPhotos.length }
		].filter((entry) => entry.count > 0)
	);

	$effect(() => {
		if (fillPhotos) previewsExpanded = true;
	});

	/**
	 * Normal button: each press creates a one-shot file input in this gesture,
	 * opens the system picker, then discards the input so cancel cannot stick.
	 * The picker drops the keyboard on its own; the keyboard frame is held
	 * until it closes, so the footer and the picker an iPad anchors to the
	 * pressed button stay where the press was.
	 */
	export function openAttach(anchor?: Element, options: { accept?: string } = {}) {
		if (!acceptingAttachments || disposed) return;
		attachError = '';
		const pickerProfileId = syncStore.activePid;
		const input = document.createElement('input');
		input.type = 'file';
		input.multiple = true;
		// A photo note asks for photos: iOS then offers the camera without video.
		if (options.accept) input.accept = options.accept;
		// Invisible but not display:none (iOS blocks programmatic open on those).
		input.setAttribute('aria-hidden', 'true');
		const box = anchor?.getBoundingClientRect();
		Object.assign(input.style, {
			position: 'fixed',
			left: `${box?.left ?? 0}px`,
			top: `${box?.top ?? 0}px`,
			width: `${box?.width || 1}px`,
			height: `${box?.height || 1}px`,
			opacity: '0',
			pointerEvents: 'none',
			zIndex: '-1'
		});
		document.body.appendChild(input);

		let done = false;
		let armTimer: ReturnType<typeof setTimeout> | null = null;
		const openedAt = Date.now();
		const releaseKeyboardFrame = holdKeyboardFrame();
		const onPageInteraction = () => cleanup();
		const cleanup = () => {
			if (done) return;
			done = true;
			if (armTimer !== null) {
				clearTimeout(armTimer);
				armTimer = null;
			}
			pickerCleanups.delete(cleanup);
			releaseKeyboardFrame();
			window.removeEventListener('focus', onFocus);
			document.removeEventListener('visibilitychange', onVis);
			document.removeEventListener('pointerdown', onPageInteraction, true);
			document.removeEventListener('keydown', onPageInteraction, true);
			queueMicrotask(() => {
				try {
					input.remove();
				} catch {
					/* ignore */
				}
			});
		};
		pickerCleanups.add(cleanup);

		// Ignore focus blips while the sheet is still opening.
		const onFocus = () => {
			if (Date.now() - openedAt < 400) return;
			cleanup();
		};
		const onVis = () => {
			if (document.visibilityState !== 'visible') return;
			if (Date.now() - openedAt < 400) return;
			cleanup();
		};

		input.addEventListener(
			'change',
			() => {
				const picked = Array.from(input.files ?? []);
				cleanup();
				if (picked.length > 0) handlePickedFiles(picked, null, pickerProfileId);
			},
			{ once: true }
		);
		input.addEventListener('cancel', cleanup, { once: true });

		window.addEventListener('focus', onFocus);
		document.addEventListener('visibilitychange', onVis);

		input.click();
		// If iOS WKWebView cancels the action sheet silently (or within the 400ms focus
		// window), release the frame hold as soon as the user interacts with the page again.
		armTimer = setTimeout(() => {
			armTimer = null;
			if (done) return;
			document.addEventListener('pointerdown', onPageInteraction, true);
			document.addEventListener('keydown', onPageInteraction, true);
		}, 0);
	}

	// A menu stays open when the same tap opens a dialog (the dialog blocks the
	// outside press that would dismiss it), so every footer action closes it.
	let shareOpen = $state(false);
	/**
	 * The menu takes focus as it opens and gives it to its button as it closes, and either
	 * would lower a software keyboard. While one is up, the field typed in keeps focus.
	 */
	function fieldWithKeyboard(): HTMLElement | null {
		const active = document.activeElement;
		return document.documentElement.classList.contains('keyboard-open') &&
			active instanceof HTMLElement &&
			isKeyboardField(active)
			? active
			: null;
	}
	export function closeMenus() {
		shareOpen = false;
	}

	async function exportNote() {
		attachError = '';
		try {
			await onExport?.();
		} catch (err) {
			attachError = err instanceof Error ? err.message : 'Could not export the note.';
		}
	}

	/** The placement travels with the files, so a pick that adds nothing leaves no stale caret. */
	export function handlePickedFiles(
		picked: File[],
		at: PhotoPlacement | null = null,
		profileId: string = syncStore.activePid
	) {
		if (!acceptingAttachments || disposed || picked.length === 0 || !ownsProfile(profileId)) return;
		if (picked.some(looksLikePhoto)) {
			// Files picked from the closed bar leave the focus nowhere to go back to.
			focusBeforeQuality = document.activeElement === document.body ? null : document.activeElement;
			filesAwaitingQuality = picked;
			placementAwaitingQuality = at;
			qualityProfileId = profileId;
			return;
		}
		queueAddFiles(picked, 'compressed', at, profileId);
	}

	function chooseImageQuality(quality: ImageQuality) {
		const picked = filesAwaitingQuality;
		const profileId = qualityProfileId;
		filesAwaitingQuality = null;
		qualityProfileId = null;
		if (picked && profileId && acceptingAttachments && ownsProfile(profileId)) {
			queueAddFiles(picked, quality, placementAwaitingQuality, profileId);
		}
	}

	/** The note attachments go into; the composer makes its note for the first one. */
	function ownerNote(): string | null {
		return noteId ?? onBeforeQueueAttach?.() ?? null;
	}

	function queueAddFiles(
		picked: File[],
		imageQuality: ImageQuality,
		at: PhotoPlacement | null,
		profileId: string
	) {
		pendingAttachmentCount += 1;
		arrivingCount += 1;
		let arrived = () => {
			arrivingCount -= 1;
			arrived = () => {};
		};
		const destination = ownerNote();
		const kept = destination
			? keepFiles(profileId, destination, picked.filter(fitsNote), imageQuality)
			: null;
		const work = attachmentQueue
			.then(() => addFiles(picked, imageQuality, at, profileId, destination, kept, () => arrived()))
			// Before whoever waits for this asks if a blank note still has something to come.
			.then((failed) => kept?.release(failed))
			.finally(() => {
				arrived();
				pendingAttachmentCount -= 1;
			});
		attachmentQueue = work.then(
			() => undefined,
			() => undefined
		);
		notesStore.trackAttachmentWork(work);
	}

	/**
	 * A photo shrinks on the way in; anything else goes in as it is, and past the
	 * cap it could never sync (a video from the camera sheet, most of all).
	 */
	function fitsNote(file: File): boolean {
		return looksLikePhoto(file) || file.size <= MAX_ATTACHMENT_BYTES;
	}

	export function hasPendingAttachments(): boolean {
		return pendingAttachmentCount > 0;
	}

	/** Stop new picks and let every quality-approved import finish before its owner closes. */
	export async function waitForPendingAttachments(): Promise<void> {
		acceptingAttachments = false;
		filesAwaitingQuality = null;
		qualityProfileId = null;
		for (const cleanup of [...pickerCleanups]) cleanup();
		let waitingFor: Promise<void>;
		do {
			waitingFor = attachmentQueue;
			await waitingFor;
		} while (waitingFor !== attachmentQueue);
	}

	/** Resolves to the files that did not get into the note. */
	async function addFiles(
		picked: File[],
		imageQuality: ImageQuality,
		at: PhotoPlacement | null,
		profileId: string,
		destination: string | null | undefined,
		kept: KeptFiles | null,
		arrived: () => void
	): Promise<File[]> {
		if (syncStore.activePid !== profileId || (disposed && !destination)) return picked;
		attachError = '';
		const notices: string[] = [];
		const tooBig = (file: { name: string; size: number }) => file.size > MAX_ATTACHMENT_BYTES;
		const within = picked.filter(fitsNote);
		for (const file of picked) {
			if (!within.includes(file))
				notices.push(
					`${file.name} is ${formatBytes(file.size)}; a file over ${formatBytes(MAX_ATTACHMENT_BYTES)} cannot sync, so it was not added.`
				);
		}
		if (within.length === 0) {
			attachError = notices.join(' ');
			return [];
		}
		const failed: File[] = [];
		/** False when the note went to the trash meanwhile: its files are then kept for it. */
		const intoClosedNote = async (added: NoteImage[]) =>
			!destination || (await notesStore.appendAttachments(profileId, destination, added));
		try {
			const animated = await Promise.all(
				// One that cannot be read fails below, on its own, and says so.
				within.map((file) => isAnimated(file).catch(() => false))
			);
			const converted = await Promise.allSettled(
				within.map((file) => fileToNoteImage(file, imageQuality))
			);
			// No note lists a photo before the device holds what a start would restore it from.
			await kept?.saved;
			if (syncStore.activePid !== profileId) return within;
			const added: NoteImage[] = [];
			converted.forEach((result, index) => {
				const file = within[index];
				if (result.status === 'rejected') {
					failed.push(file);
					notices.push(`${file.name} could not be processed: ${formatStorageError(result.reason)}`);
					return;
				}
				const att = { ...result.value, id: kept?.idOf(file) ?? result.value.id };
				const convertedBytes = att.byteSize ?? dataUrlByteLength(att.dataUrl);
				if (tooBig({ name: file.name, size: convertedBytes })) {
					notices.push(
						`${file.name} is ${formatBytes(convertedBytes)} after processing; a file over ${formatBytes(MAX_ATTACHMENT_BYTES)} cannot sync, so it was not added.`
					);
					return;
				}
				if (looksLikePhoto(file) && !isImageAttachment(att)) {
					// This browser could not read it as a photo (HEIC off Safari, an SVG).
					if (tooBig({ name: file.name, size: att.byteSize ?? file.size })) {
						notices.push(
							`${file.name} could not be read as a photo, and at ${formatBytes(file.size)} it cannot sync as a file, so it was not added.`
						);
						return;
					}
					notices.push(`${file.name} could not be read as a photo, so it was kept as a file.`);
				}
				if (animated[index] && isImageAttachment(att) && att.mime !== 'image/gif')
					notices.push(`${file.name} was added as a still picture.`);
				added.push(att);
			});
			if (notices.length) attachError = notices.join(' ');
			if (added.length === 0) return failed;
			// A queued conversion outlives its sheet. Once disposed, use the
			// destination's current attachments and body, never its old bindings.
			if (disposed) {
				return (await intoClosedNote(added)) ? failed : within;
			}
			const existing = new Map(
				await Promise.all(
					images.map(
						async (image) => [image.contentHash || (await sha256(image.dataUrl)), image] as const
					)
				)
			);
			const knownHashes = new Set(existing.keys());
			if (syncStore.activePid !== profileId) return within;
			const unique: NoteImage[] = [];
			// Already in the note: a photo whose chip was deleted gets it back, for the rest the
			// writer is told why nothing was added.
			const unplaced: NoteImage[] = [];
			// Store merges sort by creation time, then id. Distinct times preserve
			// picker order when parallel conversions finish in the same millisecond.
			let addedAt = images.reduce((time, image) => Math.max(time, image.createdAt + 1), Date.now());
			for (const att of added) {
				const hash = att.contentHash || (await sha256(att.dataUrl));
				if (knownHashes.has(hash)) {
					const image = existing.get(hash);
					if (!image) continue;
					existing.delete(hash);
					if (isImageAttachment(image) && !bodyHasPhotoMarker(body, image.id)) unplaced.push(image);
					else notices.push(`${image.name || 'This file'} is already in the note.`);
					continue;
				}
				knownHashes.add(hash);
				unique.push({ ...att, createdAt: addedAt++ });
			}
			if (syncStore.activePid !== profileId) return within;
			if (disposed) {
				return (await intoClosedNote(added)) ? failed : within;
			}
			attachError = notices.join(' ');
			const photos = [...unplaced, ...unique.filter(isImageAttachment)];
			if (unique.length === 0) {
				if (photos.length > 0) onPhotosAdded?.(photos, at);
				return failed;
			}
			previewsExpanded = true;
			const next = [...images, ...unique];
			images = next;
			arrived();
			onImagesChange?.(next);
			if (photos.length > 0) onPhotosAdded?.(photos, at);
			if (noteId) {
				try {
					await notesStore.flushNote(noteId, { images: next });
				} catch (err) {
					console.error('[footer] attachment flush:', err);
					attachError = `Could not save attachment: ${formatStorageError(err)}`;
					// The rest is in the note already. These stay kept until they are found in it too.
					const unsaved = new Set(unique.map((att) => att.id));
					return within.filter(
						(file) => failed.includes(file) || unsaved.has(kept?.idOf(file) ?? '')
					);
				}
			}
			return failed;
		} catch (err) {
			if (ownsProfile(profileId))
				attachError = err instanceof Error ? err.message : 'Could not add file';
			return within;
		}
	}

	const PHOTO_CHANGED = 'This photo was changed elsewhere since, so it was left as it is.';

	/**
	 * Undo of a crop, and its redo: the photo as it was takes its own place again. Only in the
	 * place of what the step left there: another window or device may have cropped it since.
	 */
	function putPhotoBack(id: string, from: NoteImage, to: NoteImage) {
		const stored = notesStore.notes.find((note) => note.id === id);
		const current = stored?.images?.find((image) => image.id === to.id);
		if (!stored?.images || !current) return;
		if (current.contentHash !== from.contentHash) {
			attachError = PHOTO_CHANGED;
			return;
		}
		const text = stored.body ?? '';
		const retitled = retitlePhotoMarkers(text, from, to);
		notesStore.updateNote(id, {
			images: stored.images.map((image) => (image.id === to.id ? to : image)),
			...(retitled !== text ? { body: retitled } : {})
		});
	}

	async function saveCroppedPhoto(cropped: NoteImage, cutFrom: NoteImage) {
		attachError = '';
		const cutHash = cutFrom.contentHash || (await sha256(cutFrom.dataUrl));
		const note = notesStore.notes.find((note) => note.id === noteId);
		const found = images.find((image) => image.id === cropped.id);
		// Another window or device may have cropped it since; bytes, a preview or a hash that
		// only arrived meanwhile are the same photo.
		const latest = note?.images?.find((image) => image.id === cropped.id) ?? found;
		if (latest?.contentHash && latest.contentHash !== cutHash) throw new Error(PHOTO_CHANGED);
		// The crop takes the place of the only full copy, so the undo step keeps that. With its
		// hash: put back without one it may get it from a sync, and a redo would not know it.
		const source = found ? { ...found, contentHash: found.contentHash || cutHash } : null;
		const next = images.map((image) => (image.id === cropped.id ? cropped : image));
		images = next;
		onImagesChange?.(next);
		if (noteId) {
			// A crop can change the file type and with it the photo's name; its chip follows.
			const stored = notesStore.notes.find((note) => note.id === noteId)?.body ?? '';
			const retitled = source ? retitlePhotoMarkers(stored, source, cropped) : stored;
			if (source?.dataUrl) {
				const id = noteId;
				actionUndo.push({
					message: 'Photo cropped',
					noteIds: [id],
					undo: () => putPhotoBack(id, cropped, source),
					redo: () => putPhotoBack(id, source, cropped)
				});
			}
			try {
				await notesStore.flushNote(noteId, {
					images: next,
					...(retitled !== stored ? { body: retitled } : {})
				});
			} catch (err) {
				console.error('[footer] crop flush:', err);
				attachError = `Could not save crop: ${formatStorageError(err)}`;
			}
		}
	}

	async function removeAttachment(id: string): Promise<boolean> {
		onBeforeRemove?.();
		const removed = images.find((image) => image.id === id);
		try {
			if (noteId && removed) await notesStore.removeAttachment(noteId, removed);
			const next = images.filter((image) => image.id !== id);
			images = next;
			onImagesChange?.(next);
			return true;
		} catch (err) {
			attachError = `Could not remove attachment: ${formatStorageError(err)}`;
			return false;
		}
	}

	function openTags(e: MouseEvent) {
		e.stopPropagation();
		closeMenus();
		// A host that can make the note first (the composer) handles the unsaved case.
		if (!noteId && !onOpenTags) {
			attachError = 'Save the note first to add labels';
			return;
		}
		onOpenTags?.();
	}

	export async function openPhoto(id: string) {
		const opening = ++openings;
		if (noteId) {
			await notesStore.ensureNoteAttachments(noteId);
			const hydratedNote = notesStore.notes.find((note) => note.id === noteId);
			if (hydratedNote?.images) {
				images = mergeHydratedImages(images, hydratedNote.images);
			}
		}
		if (opening !== openings) return;
		const idx = photoIndexById.get(id) ?? photos.findIndex((photo) => photo.id === id);
		if (idx >= 0) focusedImageIndex = idx;
	}

	async function openFile(file: NoteImage) {
		const opening = ++openings;
		attachError = '';
		let source = file;
		if (!source.dataUrl && noteId) {
			await notesStore.ensureNoteAttachments(noteId);
			const hydratedNote = notesStore.notes.find((note) => note.id === noteId);
			if (hydratedNote?.images) {
				images = mergeHydratedImages(images, hydratedNote.images);
				source = images.find((item) => item.id === file.id) ?? source;
			}
		}
		if (opening !== openings) return;
		if (!source.dataUrl) {
			attachError = 'File is not available on this device.';
			return;
		}
		if (isInlinePreviewable(source)) {
			focusedAttachment = { ...source };
			return;
		}
		try {
			await openAttachment(source);
		} catch (err) {
			attachError = err instanceof Error ? err.message : 'Could not open this file.';
		}
	}

	export async function openCanvas(attachment?: NoteImage) {
		const opening = ++openings;
		attachError = '';
		if (!attachment) {
			focusedCanvas = null;
			triedCanvas = null;
			canvasEditorOpen = true;
			return;
		}
		let source = attachment;
		if (!source.dataUrl && noteId) {
			await notesStore.ensureNoteAttachments(noteId);
			const hydratedNote = notesStore.notes.find((note) => note.id === noteId);
			source = hydratedNote?.images?.find((item) => item.id === attachment.id) ?? source;
		}
		if (opening !== openings) return;
		if (!source.dataUrl) {
			attachError = 'Canvas data is not available on this device.';
			return;
		}
		focusedCanvas = { ...source };
		triedCanvas = null;
		canvasEditorOpen = true;
	}

	/** What a Done whose save failed has put in the note already: pressed again, it goes on from that. */
	let triedCanvas: NoteImage | null = null;

	async function saveCanvas(saved: NoteImage, sourceHash?: string) {
		const storeNote = noteId ? notesStore.notes.find((note) => note.id === noteId) : undefined;
		const currentImages = storeNote?.images ?? images;
		const merged = triedCanvas
			? mergeCanvasEdit(
					currentImages,
					{
						...saved,
						id: triedCanvas.id,
						name: triedCanvas.name,
						createdAt: triedCanvas.createdAt
					},
					triedCanvas.contentHash
				)
			: mergeCanvasEdit(currentImages, saved, sourceHash);
		triedCanvas = merged.saved;
		if (merged.conflict) {
			attachError = 'The synced canvas changed while you were drawing, so both versions were kept.';
		}
		const next = merged.attachments;
		previewsExpanded = true;
		images = next;
		onImagesChange?.(next);
		if (noteId) await notesStore.flushNote(noteId, { images: next });
	}

	const c = canvasPreview.editor;
	const f = filePreview.editor;
	const p = $derived(fillPhotos ? photoPreview.editorFill : photoPreview.editor);
	const d = dialog({ size: 'sm' });

	const qualityCompressedCard = choiceCard({ kind: 'compressed', stacked: true });
	const qualityHdCard = choiceCard({ stacked: true });
	const MIN_PANEL_HEIGHT = 100;
	let panelHeight = $state<number | null>(null);
	let maxPanelHeight = $state<number | null>(null);
	let dragging = $state(false);
	let dragStartY = 0;
	let dragStartHeight = 0;
	let panelEl = $state<HTMLElement | null>(null);

	function getMaxPanelHeight(): number {
		if (typeof window === 'undefined') return 600;
		const editor = panelEl?.closest<HTMLElement>('[role="dialog"]');
		if (editor && editor.clientHeight > 0) {
			const header = editor.querySelector<HTMLElement>(':scope > header');
			const footer = editor.querySelector<HTMLElement>(':scope > footer');
			// Leave room for the header, footer, and the toggle pill that straddles the top edge.
			const chrome = (header?.offsetHeight ?? 0) + (footer?.offsetHeight ?? 0) + 20;
			return Math.max(0, editor.clientHeight - chrome);
		}
		const fallbackH = window.innerHeight > 0 ? window.innerHeight * 0.7 : 600;
		return Math.max(MIN_PANEL_HEIGHT, fallbackH);
	}

	// Re-clamp the overlay preview panel whenever the sheet shrinks (keyboard up, resize).
	$effect(() => {
		if (!panelEl || fillPhotos || inlinePreviews) {
			maxPanelHeight = null;
			return;
		}
		const editor = panelEl.closest<HTMLElement>('[role="dialog"]');
		const update = () => {
			const maxH = getMaxPanelHeight();
			maxPanelHeight = maxH;
			if (panelHeight != null && panelHeight > maxH) {
				panelHeight = Math.round(maxH);
			}
		};
		untrack(update);
		if (!editor || typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(update);
		observer.observe(editor);
		return () => observer.disconnect();
	});

	const panelStyle = $derived.by(() => {
		if (fillPhotos) return undefined;
		const parts: string[] = [];
		if (panelHeight != null) {
			const clamped = maxPanelHeight != null ? Math.min(panelHeight, maxPanelHeight) : panelHeight;
			parts.push(`height: ${clamped}px`);
			parts.push(`max-height: ${maxPanelHeight != null ? `${maxPanelHeight}px` : 'none'}`);
			if (dragging) {
				parts.push('transition: none', 'user-select: none', '-webkit-user-select: none');
			}
		} else if (!inlinePreviews && maxPanelHeight != null) {
			parts.push(`max-height: min(20rem, ${maxPanelHeight}px)`);
		}
		return parts.length > 0 ? parts.join('; ') : undefined;
	});

	function onResizePointerDown(e: PointerEvent) {
		if (e.button !== 0 && e.pointerType === 'mouse') return;
		if (!panelEl) return;
		dragStartY = e.clientY;
		dragStartHeight = panelEl.getBoundingClientRect().height;
		dragging = true;
		try {
			(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		} catch {
			/* ignore */
		}
	}

	function onResizePointerMove(e: PointerEvent) {
		if (!dragging || !panelEl) return;
		const deltaY = dragStartY - e.clientY;
		const maxH = getMaxPanelHeight();
		const minH = Math.min(MIN_PANEL_HEIGHT, maxH);
		const next = Math.max(minH, Math.min(maxH, dragStartHeight + deltaY));
		panelHeight = Math.round(next);
	}

	function onResizePointerUp() {
		dragging = false;
	}

	function resetPanelHeight() {
		panelHeight = null;
	}

	function onResizeKeydown(e: KeyboardEvent) {
		const current =
			panelHeight ??
			(panelEl && panelEl.getBoundingClientRect().height > 0
				? panelEl.getBoundingClientRect().height
				: 240);
		const maxH = getMaxPanelHeight();
		const minH = Math.min(MIN_PANEL_HEIGHT, maxH);
		if (e.key === 'ArrowUp') {
			e.preventDefault();
			panelHeight = Math.min(maxH, current + 24);
		} else if (e.key === 'ArrowDown') {
			e.preventDefault();
			panelHeight = Math.max(minH, current - 24);
		} else if (e.key === 'Home') {
			e.preventDefault();
			panelHeight = minH;
		} else if (e.key === 'End') {
			e.preventDefault();
			panelHeight = maxH;
		} else if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			resetPanelHeight();
		}
	}
</script>

{#if hasPreviews}
	<div
		data-preview-dock
		class={fillPhotos
			? noteEditorStyles.previewDockFill
			: inlinePreviews
				? noteEditorStyles.previewDockInline
				: noteEditorStyles.previewDock}
	>
		{#if !showPreviews}
			{@render previewToggle()}
		{/if}
		{#if showPreviews}
			<div
				bind:this={panelEl}
				id="note-preview-panel"
				data-preview-panel
				class={fillPhotos
					? noteEditorStyles.previewPanelFill
					: cx(
							inlinePreviews ? noteEditorStyles.previewPanelInline : noteEditorStyles.previewPanel,
							noteSurface({ color })
						)}
				style={panelStyle}
				transition:slide={{
					duration: prefersReducedMotion.current ? 0 : 200,
					easing: cubicOut
				}}
			>
				{@render previewToggle()}
				{#if !fillPhotos}
					{@const resolvedMaxH = Math.round(maxPanelHeight ?? getMaxPanelHeight())}
					<div
						role="slider"
						aria-orientation="vertical"
						aria-label="Resize preview panel"
						aria-valuenow={panelHeight ?? 240}
						aria-valuemin={Math.min(MIN_PANEL_HEIGHT, resolvedMaxH)}
						aria-valuemax={resolvedMaxH}
						tabindex="0"
						class={noteEditorStyles.previewResizeHandle}
						onpointerdown={onResizePointerDown}
						onpointermove={onResizePointerMove}
						onpointerup={onResizePointerUp}
						onpointercancel={onResizePointerUp}
						ondblclick={resetPanelHeight}
						onkeydown={onResizeKeydown}
					></div>
				{/if}
				<div
					class={fillPhotos
						? noteEditorStyles.previewPanelFill
						: cx('note-scrollbar-hidden scrollable', noteEditorStyles.previewPanelBody)}
				>
					{#if canvases.length > 0}
						<div class={c.strip} aria-label="Canvases">
							{#each canvases as canvas (canvas.id)}
								<div class={c.wrap}>
									<button
										type="button"
										class={c.btn}
										onclick={() => void openCanvas(canvas)}
										aria-label={`${trashed ? 'View' : 'Edit'} ${canvas.name ?? 'canvas'}`}
									>
										{#if displayImageSrc(canvas)}
											<img
												src={displayImageSrc(canvas)}
												alt={canvas.name ?? 'Canvas'}
												class={c.img}
												loading="lazy"
												decoding="async"
												draggable="false"
											/>
										{:else}
											<div class={c.loading}>Loading canvas…</div>
										{/if}
										<span class={c.caption}>
											{canvas.name ?? 'Canvas'}
										</span>
									</button>
									{#if !trashed}
										<button
											type="button"
											class={c.delBtn}
											onclick={() => removeAttachment(canvas.id)}
											aria-label="Remove canvas"
										>
											<X size={12} aria-hidden="true" />
										</button>
									{/if}
								</div>
							{/each}
						</div>
					{/if}

					{#if files.length > 0 || links.length > 0}
						<ul class={`note-scrollbar-hidden scrollable ${f.list}`} aria-label="Files and links">
							{#each files as file (file.id)}
								<li class={f.row}>
									<span class={f.badge} aria-hidden="true">
										{fileIconLabel(file.mime, file.name)}
									</span>
									<button
										type="button"
										class={f.openBtn}
										onclick={() => void openFile(file)}
										aria-label={`Open ${file.name ?? 'file'}`}
									>
										<div class={f.title}>
											{file.name || 'Attachment'}
										</div>
										<div class={f.size}>
											{formatBytes(file.byteSize ?? dataUrlByteLength(file.dataUrl))}
										</div>
									</button>
									{#if !trashed}
										<button
											type="button"
											class={f.removeBtn}
											onclick={() => removeAttachment(file.id)}
											aria-label="Remove file"
										>
											<X size={14} aria-hidden="true" />
										</button>
									{/if}
								</li>
							{/each}
							{#each links as card (card.url)}
								<li class={f.row}>
									<LinkBadge {card} size="editor" />
									<a
										href={card.url}
										target="_blank"
										rel="noreferrer noopener"
										class={f.openBtn}
										aria-label={`Open ${card.title}`}
									>
										<div class={f.title}>{card.title}</div>
										<div class={f.address}>{card.address}</div>
									</a>
								</li>
							{/each}
						</ul>
					{/if}

					{#if photos.length > 0 || pendingPhotos.length > 0}
						<div class={p.strip} aria-label="Photos">
							{#each photos as img (img.id)}
								<div class={p.wrap} style={photoRatio(img)}>
									<button
										type="button"
										class={p.btn}
										style={photoRatio(img)}
										onclick={() => void openPhoto(img.id)}
										aria-label={`Open ${img.name ?? 'photo'}`}
									>
										<img
											src={fillPhotos ? img.dataUrl || displayImageSrc(img) : displayImageSrc(img)}
											alt={img.name ?? 'Photo'}
											class={p.img}
											width={img.width}
											height={img.height}
											onload={(event) => {
												if (img.width && img.height) return;
												const { naturalWidth, naturalHeight } =
													event.currentTarget as HTMLImageElement;
												loadedRatios[img.id] = `${naturalWidth} / ${naturalHeight}`;
											}}
											loading="lazy"
											decoding="async"
											draggable="false"
										/>
									</button>
									{#if !trashed}
										<button
											type="button"
											class={p.delBtn}
											onclick={() => removeAttachment(img.id)}
											aria-label="Remove photo"
										>
											<X size={14} aria-hidden="true" />
										</button>
									{/if}
								</div>
							{/each}
							{#each pendingPhotos as img (img.id)}
								<div
									class={p.skeleton}
									role="img"
									aria-label={`Loading ${img.name ?? 'photo'}`}
								></div>
							{/each}
						</div>
					{/if}
				</div>
			</div>
		{/if}
	</div>
{/if}

<!-- Under the previews: the open panel draws over what stands above it. -->
{#if arrivingCount > 0}
	<p
		role="status"
		class={css({ px: 'md', pb: '2xs', textStyle: 'label', color: 'scrapscache.textMuted' })}
	>
		Adding attachments…
	</p>
{/if}

{#if saveFailed}
	<div role="alert" class={noteEditorStyles.attachError}>
		<p class={noteEditorStyles.attachErrorText}>
			Could not save this note on your device. Retrying… Keep this window open or copy your text.
		</p>
	</div>
{/if}

{#if attachError}
	<div role="alert" class={noteEditorStyles.attachError}>
		<p class={noteEditorStyles.attachErrorText}>{attachError}</p>
		<button
			type="button"
			class={iconButton({ variant: 'ghost', size: 'xs' })}
			aria-label="Dismiss error"
			onclick={() => (attachError = '')}
		>
			<X size={14} aria-hidden="true" />
		</button>
	</div>
{/if}

<PhotoFullscreen
	images={photos}
	bind:activeIndex={focusedImageIndex}
	onCrop={trashed ? undefined : saveCroppedPhoto}
	onDelete={trashed ? undefined : removeAttachment}
/>
{#if canvasEditorOpen}
	<CanvasEditor
		attachment={focusedCanvas}
		readOnly={trashed}
		{ownerNote}
		onSave={saveCanvas}
		onClose={() => {
			canvasEditorOpen = false;
			focusedCanvas = null;
		}}
	/>
{/if}
{#if focusedAttachment}
	<AttachmentFullscreen
		attachment={focusedAttachment}
		onClose={() => {
			focusedAttachment = null;
		}}
	/>
{/if}

{#if filesAwaitingQuality}
	<AppDialog
		open
		onClose={() => (filesAwaitingQuality = null)}
		finalFocusEl={() =>
			(focusBeforeQuality ??
				footerEl?.querySelector('[aria-label="Attach"]') ??
				null) as HTMLElement | null}
		classes={{
			portal: pickerDialogStyles.layer,
			backdrop: d.backdrop,
			positioner: css({
				position: 'fixed',
				inset: 0,
				zIndex: 101,
				display: 'grid',
				placeItems: 'center',
				p: 'lg'
			}),
			panel: cx(d.panel, css({ w: 'full', maxW: 'sm', p: 'lg' }))
		}}
	>
		<div
			class={flex({
				mb: 'md',
				align: 'flex-start',
				justify: 'space-between',
				gap: 'md'
			})}
		>
			<div>
				<Dialog.Title
					id="photo-quality-title"
					class={cx(d.title, css({ textStyle: 'subtitleStrong' }))}
				>
					Photo quality
				</Dialog.Title>
				<p class={cx(d.description, css({ mt: '3xs', textStyle: 'caption' }))}>
					Choose once for {filesAwaitingQuality.length === 1
						? 'this attachment'
						: `these ${filesAwaitingQuality.length} attachments`}.
				</p>
			</div>
			<Dialog.CloseTrigger
				type="button"
				class={iconButton({ variant: 'ghost', size: 'compact' })}
				aria-label="Cancel attachments"
			>
				<X size={16} aria-hidden="true" />
			</Dialog.CloseTrigger>
		</div>
		<!-- Larger App text needs more lines than a button is high, so these grow with their words. -->
		<div class={grid({ columns: 2, gap: 'sm' })}>
			<button
				type="button"
				class={cx(
					button({ variant: 'primary' }),
					qualityCompressedCard.root,
					css({ h: 'auto', py: 'xs', justifyContent: 'flex-start' })
				)}
				onclick={() => chooseImageQuality('compressed')}
			>
				<span class={qualityCompressedCard.title}>Compressed</span>
				<span class={qualityCompressedCard.description}> Small file · A4 text stays readable </span>
			</button>
			<button
				type="button"
				class={cx(
					button({ variant: 'secondary' }),
					qualityHdCard.root,
					css({ h: 'auto', py: 'xs', justifyContent: 'flex-start' })
				)}
				onclick={() => chooseImageQuality('hd')}
			>
				<span class={qualityHdCard.title}>HD</span>
				<span class={qualityHdCard.description}> Sharper image · larger file </span>
			</button>
		</div>
	</AppDialog>
{/if}

{#snippet footerButton(
	content: string,
	label: string,
	icon: typeof RotateCcw,
	variant: 'ghost' | 'danger' = 'ghost',
	action: (button: HTMLElement) => void
)}
	{@const Icon = icon}
	<Tooltip {content}>
		<button
			type="button"
			class={iconButton({ variant, size: { base: 'compact', sm: 'standard' } })}
			aria-label={label}
			onclick={(event) => {
				closeMenus();
				action(event.currentTarget);
			}}
		>
			<Icon class={iconMd} aria-hidden="true" />
		</button>
	</Tooltip>
{/snippet}

{#snippet previewToggle()}
	{#if showPreviewToggle}
		{@const label = previewsExpanded ? 'Hide previews' : 'Show previews'}
		<Tooltip content={label} class={noteEditorStyles.previewToggleAnchor}>
			<button
				{@attach pressOnTouchRelease}
				type="button"
				class={cx(noteEditorStyles.previewToggle, noteSurface({ color }))}
				aria-label={label}
				aria-expanded={previewsExpanded}
				onclick={() => (previewsExpanded = !previewsExpanded)}
			>
				{#if previewsExpanded}
					<ChevronDown size={14} aria-hidden="true" />
				{:else}
					<ChevronUp size={14} aria-hidden="true" />
					{#each previewCounts as { icon: Icon, count } (Icon)}
						<span class={noteEditorStyles.previewToggleCount} aria-hidden="true">
							<Icon size={12} />{count}
						</span>
					{/each}
				{/if}
			</button>
		</Tooltip>
	{/if}
{/snippet}

{#if trashed}
	<footer
		{@attach pressOnTouchRelease}
		class={cx(hstack({ justify: 'flex-end', gap: 'xs' }), noteEditorStyles.footer)}
	>
		{@render footerButton('Restore', 'Restore', RotateCcw, 'ghost', () => onRestore?.())}
		{@render footerButton('Archive', 'Archive', Archive, 'ghost', () => onArchive?.())}
		{@render footerButton('Delete forever', 'Delete forever', Trash2, 'danger', () => onDelete?.())}
	</footer>
{:else if archived}
	<footer
		{@attach pressOnTouchRelease}
		class={cx(hstack({ justify: 'flex-end', gap: 'xs' }), noteEditorStyles.footer)}
	>
		{@render footerButton('Restore', 'Restore', ArchiveRestore, 'ghost', () => onArchive?.())}
		{@render footerButton('Move to trash', 'Move to trash', Trash2, 'danger', () => onDelete?.())}
	</footer>
{:else}
	<footer
		bind:this={footerEl}
		{@attach pressOnTouchRelease}
		class={cx(
			hstack({
				justify: 'space-between',
				gap: { base: 'xs', sm: 'sm' },
				// Buttons grow with the app's text and a sheet can be narrow at any window
				// width: what does not fit beside the rest goes under it, never past the edge.
				flexWrap: 'wrap'
			}),
			noteEditorStyles.footer
		)}
	>
		<div class={hstack({ gap: 'xs', flexShrink: 0 })}>
			{@render footerButton('Attach', 'Attach', Paperclip, 'ghost', openAttach)}
			{@render footerButton(
				'New drawing',
				'New drawing',
				PenLine,
				'ghost',
				() => void openCanvas()
			)}
			<Tooltip content="Labels">
				<button
					type="button"
					class={iconButton({ variant: 'ghost', size: { base: 'compact', sm: 'standard' } })}
					onclick={openTags}
					aria-label="Labels"
				>
					<Tag class={iconMd} fill={hasLabels ? 'currentColor' : 'none'} aria-hidden="true" />
				</button>
			</Tooltip>
		</div>
		<div
			class={hstack({
				gap: 'xs',
				flexWrap: 'wrap',
				ml: 'auto',
				justify: 'flex-end'
			})}
		>
			{@render footerButton('Colour', 'Colour', Palette, 'ghost', () => onOpenColor?.())}
			{#if trailing}
				{@render trailing()}
			{/if}
			{#if showShare}
				<Menu.Root
					bind:open={shareOpen}
					positioning={{ placement: 'top-end' }}
					initialFocusEl={fieldWithKeyboard}
					finalFocusEl={fieldWithKeyboard}
				>
					<Tooltip content="Share">
						<Menu.Trigger
							class={iconButton({ variant: 'ghost', size: { base: 'compact', sm: 'standard' } })}
							aria-label="Share"
						>
							{#if copyFlash}<Check class={iconMd} aria-hidden="true" />{:else}<Share2
									class={iconMd}
									aria-hidden="true"
								/>{/if}
						</Menu.Trigger>
					</Tooltip>
					<Menu.Positioner class={noteEditorStyles.shareMenuPositioner}>
						<!-- Pressing a choice leaves focus where it is, with the keyboard that belongs to it. -->
						<Menu.Content
							class={cx(popover, noteEditorStyles.shareMenu)}
							aria-label="Share"
							onmousedown={(event) => event.preventDefault()}
						>
							<Menu.Item value="copy" class={menuItem()} onSelect={() => onCopy?.()}>
								<Copy class={iconMd} aria-hidden="true" />Copy note
							</Menu.Item>
							<Menu.Item value="share" class={menuItem()} onSelect={() => onShare?.()}>
								{#if canShareSheet}
									<Share2 class={iconMd} aria-hidden="true" />Share note
								{:else}
									<Link class={iconMd} aria-hidden="true" />Copy link
								{/if}
							</Menu.Item>
							<Menu.Item value="export" class={menuItem()} onSelect={() => void exportNote()}>
								<Download class={iconMd} aria-hidden="true" />Export as Markdown
							</Menu.Item>
						</Menu.Content>
					</Menu.Positioner>
				</Menu.Root>
			{/if}
			{#if showArchive}
				{@render footerButton(
					archived ? 'Unarchive' : 'Archive',
					archived ? 'Unarchive' : 'Archive',
					Archive,
					'ghost',
					() => onArchive?.()
				)}
			{/if}
			{#if showDelete}
				{@render footerButton('Move to trash', 'Move to trash', Trash2, 'danger', () =>
					onDelete?.()
				)}
			{/if}
		</div>
	</footer>
{/if}
