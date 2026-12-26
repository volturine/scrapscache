<script lang="ts">
	import {
		photoStyles,
		photoCropKnob as cropKnob,
		photoRatioMobileBtn as ratioMobileBtn,
		photoNavArrow as navArrow,
		photoThumbBtn as thumbBtn,
		fullscreen
	} from '$panda/styles';
	import type { NoteImage } from '#lib/types.js';
	import { onDestroy, tick, untrack } from 'svelte';
	import {
		Check,
		ChevronLeft,
		ChevronRight,
		Crop,
		Download,
		RotateCw,
		Trash2,
		Undo2,
		X
	} from '@lucide/svelte';
	import { ImageCropper, type UseImageCropperContext } from '@ark-ui/svelte/image-cropper';
	import { SegmentGroup } from '@ark-ui/svelte/segment-group';
	import Tooltip from './Tooltip.svelte';
	import { portalToAppOverlay } from '#lib/appViewport.js';
	import { layerWhile } from '#lib/backLayers.svelte.js';
	import { modalLayer } from '#lib/modalLayer.js';
	import { cx } from 'styled-system/css';
	import { button, iconButton } from 'styled-system/recipes';
	import { center, hstack } from 'styled-system/patterns';
	import { displayImageSrc } from '#lib/imageThumb.js';
	import { cropNoteImage, saveAttachment } from '#lib/noteImages.js';
	import { dataUrlToBlob } from '#lib/imageBlob.js';
	import { loadDrawable } from '#lib/imageOptimize.js';
	import {
		isWholePhoto,
		regionFromView,
		regionInView,
		turnedSize,
		turnRegion,
		WHOLE_PHOTO,
		type CropRect
	} from '#lib/photoCrop.js';

	let {
		images,
		activeIndex = $bindable<number | null>(null),
		onCrop,
		onDelete
	}: {
		images: NoteImage[];
		activeIndex?: number | null;
		/** The crop, and the photo it was cut from. A throw keeps the crop open and says why. */
		onCrop?: (cropped: NoteImage, source: NoteImage) => void | Promise<void>;
		onDelete?: (id: string) => void | boolean | Promise<void | boolean>;
	} = $props();

	/** Where a one-finger touch began; null while there is none that can still be a swipe. */
	let swipeStart: { x: number; y: number } | null = null;
	let shell = $state<HTMLElement | null>(null);
	let cropping = $state(false);
	let cropBusy = $state(false);
	let cropError = $state('');
	/** What went wrong with a photo; shown only over that one. */
	type PhotoError = { id: string; message: string };
	let saveError = $state<PhotoError | null>(null);
	let deleteError = $state<PhotoError | null>(null);
	let deleteBusy = $state(false);
	let cropOperation = 0;
	let cropCommitStarted = false;

	onDestroy(() => {
		cropOperation += 1;
	});

	/** The full photo goes to the device; the thumbnail that stands in while it loads does not. */
	async function savePhoto() {
		if (!current?.dataUrl) return;
		const photo = current;
		saveError = null;
		try {
			await saveAttachment(photo);
		} catch (err) {
			const message = err instanceof Error ? err.message : 'Could not save the photo.';
			saveError = { id: photo.id, message };
		}
	}
	type CropRatio = 'free' | '1:1' | '4:3' | '16:9';
	const CROP_RATIOS: { id: CropRatio; label: string; value?: number }[] = [
		{ id: 'free', label: 'Free' },
		{ id: '1:1', label: '1:1', value: 1 },
		{ id: '4:3', label: '4:3', value: 4 / 3 },
		{ id: '16:9', label: '16:9', value: 16 / 9 }
	];
	let selectedRatio = $state<CropRatio>('free');
	/**
	 * The photo being cropped, as it was when the crop was opened, and its own size: the
	 * frame and the crop take their shape from it.
	 */
	let cropPhoto = $state.raw<{ photo: NoteImage; width: number; height: number } | null>(null);
	let cropContainerW = $state(0);
	let cropContainerH = $state(0);
	/** Quarter turns clockwise. */
	let turns = $state(0);

	type CropStep = { turns: number; ratio: CropRatio; region: CropRect };
	let historyStack = $state<CropStep[]>([]);
	/** The crop as it was when a press or key on it began; a step once that changes it. */
	let adjusting: { step: CropStep; crop: CropRect } | null = null;
	/** The part of the photo to select once the frame has the turned photo's shape. */
	let regionToShow = $state.raw<CropRect | null>(null);

	const viewportDimensions = $derived.by(() => {
		const { width: nw, height: nh } = turnedSize(cropPhoto ?? { width: 4, height: 3 }, turns);
		const pad = cropContainerW < 640 ? 16 : 48;
		const maxW = Math.max(40, (cropContainerW || 800) - pad);
		const maxH = Math.max(40, (cropContainerH || 600) - pad);
		const scale = Math.min(1, maxW / nw, maxH / nh);
		return {
			width: Math.max(40, Math.round(nw * scale)),
			height: Math.max(40, Math.round(nh * scale))
		};
	});

	const portal = portalToAppOverlay;
	/** Where the viewer is. The last photo gone, the one before it takes its place at once. */
	const shownIndex = $derived(
		activeIndex === null ? null : Math.min(activeIndex, images.length - 1)
	);
	const current = $derived(shownIndex === null ? null : (images[shownIndex] ?? null));
	const currentSrc = $derived(current ? current.dataUrl || displayImageSrc(current) : '');
	// A GIF is kept as one only when it moves, and a crop would leave a still picture of it.
	const canCrop = $derived(!!onCrop && !!current?.dataUrl && current.mime !== 'image/gif');
	const canDelete = $derived(!!onDelete && !!current);

	const currentAspectRatio = $derived(CROP_RATIOS.find(({ id }) => id === selectedRatio)?.value);

	function close() {
		leaveCrop();
		saveError = null;
		deleteError = null;
		activeIndex = null;
	}

	function leaveCrop() {
		cropOperation += 1;
		cropCommitStarted = false;
		cropping = false;
		cropBusy = false;
		cropError = '';
		cropPhoto = null;
	}

	/** Back to the photo, on the button that opened the crop: the one pressed is gone. */
	function cancelCrop() {
		leaveCrop();
		void tick().then(() => {
			const button = shell?.querySelector<HTMLElement>('[data-crop-button]') ?? shell;
			button?.focus({ preventScroll: true });
		});
	}

	async function startCrop() {
		if (!canCrop || !current) return;
		const photo = current;
		const operation = ++cropOperation;
		saveError = null;
		let size = { width: photo.width ?? 0, height: photo.height ?? 0 };
		if (!(size.width > 0 && size.height > 0)) {
			// A photo stored before its size was: the crop needs it to take the right shape.
			try {
				const drawable = await loadDrawable(await dataUrlToBlob(photo.dataUrl));
				size = { width: drawable.width, height: drawable.height };
				drawable.close?.();
			} catch {
				if (operation === cropOperation)
					saveError = { id: photo.id, message: 'Could not open this photo for cropping.' };
				return;
			}
			if (operation !== cropOperation || current?.id !== photo.id) return;
		}
		cropPhoto = { photo, ...size };
		cropCommitStarted = false;
		historyStack = [];
		adjusting = null;
		regionToShow = null;
		turns = 0;
		selectedRatio = 'free';
		cropError = '';
		cropping = true;
	}

	function cropStep(cropper: UseImageCropperContext): CropStep {
		const view = cropper();
		// Until the frame is measured after a turn or an undo, the view still has the old crop.
		const region = regionToShow ?? regionFromView(view.crop, view);
		return { turns, ratio: selectedRatio, region };
	}

	function showCropStep(cropper: UseImageCropperContext, step: CropStep) {
		adjusting = null;
		if (cropper().zoom !== 1) cropper().setZoom(1);
		turns = step.turns;
		selectedRatio = step.ratio;
		regionToShow = step.region;
	}

	/** Select `regionToShow` once the cropper has measured the frame at its new shape. */
	function followFrame(cropper: UseImageCropperContext) {
		return () => {
			const region = regionToShow;
			const { width, height } = cropper().viewportRect;
			if (
				!region ||
				Math.abs(width - viewportDimensions.width) > 1 ||
				Math.abs(height - viewportDimensions.height) > 1
			)
				return;
			untrack(() => {
				regionToShow = null;
				cropper().setCrop(regionInView(region, { width, height }));
			});
		};
	}

	/**
	 * The photo lies in the frame unturned, so on its side it has the frame's height for
	 * its width. The cropper is not told of the turn: it would measure the photo as if
	 * the frame had kept its shape, and let it be moved out of view.
	 */
	function cropImageStyle(cropper: UseImageCropperContext): string {
		const { zoom, offset } = cropper();
		const { width, height } = viewportDimensions;
		const box = turnedSize({ width, height }, turns);
		return [
			`width: ${box.width}px`,
			`height: ${box.height}px`,
			`left: ${(width - box.width) / 2}px`,
			`top: ${(height - box.height) / 2}px`,
			`transform: translate(${offset.x}px, ${offset.y}px) scale(${zoom}) rotate(${turns * 90}deg)`
		].join('; ');
	}

	function rotate(cropper: UseImageCropperContext) {
		const step = cropStep(cropper);
		historyStack.push(step);
		showCropStep(cropper, {
			...step,
			turns: (turns + 1) % 4,
			region: turnRegion(step.region)
		});
	}

	function chooseRatio(cropper: UseImageCropperContext, ratio: CropRatio) {
		if (ratio === selectedRatio) return;
		historyStack.push(cropStep(cropper));
		adjusting = null;
		selectedRatio = ratio;
	}

	function resetCrop(cropper: UseImageCropperContext) {
		const step = cropStep(cropper);
		if (step.turns !== 0 || step.ratio !== 'free' || !isWholePhoto(step.region))
			historyStack.push(step);
		showCropStep(cropper, { turns: 0, ratio: 'free', region: WHOLE_PHOTO });
	}

	function undo(cropper: UseImageCropperContext) {
		const previous = historyStack.pop();
		if (previous) showCropStep(cropper, previous);
	}

	function beginAdjusting(cropper: UseImageCropperContext) {
		adjusting = { step: cropStep(cropper), crop: { ...cropper().crop } };
	}

	function onCropChange({ crop }: { crop: CropRect }) {
		if (!adjusting) return;
		const from = adjusting.crop;
		if (
			from.x === crop.x &&
			from.y === crop.y &&
			from.width === crop.width &&
			from.height === crop.height
		)
			return;
		historyStack.push(adjusting.step);
		adjusting = null;
	}

	function select(index: number) {
		if (cropping) return;
		activeIndex = index;
	}

	function move(offset: number) {
		if (cropping || shownIndex === null || images.length < 2) return;
		activeIndex = (shownIndex + offset + images.length) % images.length;
	}

	async function deleteCurrent() {
		if (!current || !onDelete || deleteBusy) return;
		const id = current.id;
		const selectedIndex = activeIndex ?? 0;
		deleteBusy = true;
		deleteError = null;
		try {
			const result = await onDelete(id);
			if (result === false) throw new Error('Could not delete this photo.');
			const remainingCount = images.filter((image) => image.id !== id).length;
			if (remainingCount === 0) close();
			else activeIndex = Math.min(selectedIndex, remainingCount - 1);
		} catch (err) {
			const message = err instanceof Error ? err.message : 'Could not delete this photo.';
			deleteError = { id, message };
		} finally {
			deleteBusy = false;
		}
	}

	/** Escape and Back put the crop away first, then the photo. */
	function dismiss() {
		if (!cropping) close();
		else if (!cropCommitStarted) cancelCrop();
	}

	layerWhile(() => current !== null, 'dialog', dismiss);

	function handleKey(event: KeyboardEvent) {
		if (activeIndex === null) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopImmediatePropagation();
			dismiss();
			return;
		}
		if (cropping) return;
		if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
			event.preventDefault();
			event.stopImmediatePropagation();
			move(event.key === 'ArrowLeft' ? -1 : 1);
		}
	}

	function trapKeys(node: HTMLElement) {
		const onKey = (event: KeyboardEvent) => handleKey(event);
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	}

	function swipeArea(node: HTMLElement) {
		// A second finger is a pinch, and a zoomed photo is being looked around in.
		const zoomed = () => (window.visualViewport?.scale ?? 1) > 1.01;
		const onTouchStart = (event: TouchEvent) => {
			const [touch] = event.touches;
			swipeStart =
				event.touches.length === 1 && !zoomed() ? { x: touch.clientX, y: touch.clientY } : null;
		};
		const onTouchEnd = (event: TouchEvent) => {
			const start = swipeStart;
			swipeStart = null;
			const [touch] = event.changedTouches;
			if (!start || !touch || zoomed()) return;
			if (cropping || activeIndex === null || images.length < 2) return;
			const deltaX = touch.clientX - start.x;
			if (Math.abs(deltaX) < 48 || Math.abs(deltaX) < Math.abs(touch.clientY - start.y)) return;
			move(deltaX < 0 ? 1 : -1);
		};
		const onTouchCancel = () => {
			swipeStart = null;
		};
		node.addEventListener('touchstart', onTouchStart, { passive: true });
		node.addEventListener('touchend', onTouchEnd, { passive: true });
		node.addEventListener('touchcancel', onTouchCancel, { passive: true });
		return () => {
			node.removeEventListener('touchstart', onTouchStart);
			node.removeEventListener('touchend', onTouchEnd);
			node.removeEventListener('touchcancel', onTouchCancel);
		};
	}

	async function applyCrop(cropper: UseImageCropperContext) {
		const source = cropPhoto?.photo;
		if (!source || !onCrop || cropBusy) return;
		const { region } = cropStep(cropper);
		// Nothing cut or turned: saving it again would only wear the photo down. And a
		// sync can put another photo at this place: that one was never cropped.
		if ((turns === 0 && isWholePhoto(region)) || source.id !== current?.id) {
			cancelCrop();
			return;
		}
		const operation = ++cropOperation;
		cropBusy = true;
		cropCommitStarted = false;
		cropError = '';
		try {
			const cropped = await cropNoteImage(source, { turns, region });
			if (operation !== cropOperation || !cropping) return;
			cropCommitStarted = true;
			await onCrop(cropped, source);
			if (operation === cropOperation) {
				// Saving can reorder a tied attachment list. Keep showing the photo
				// the writer cropped, rather than whichever now occupies its index.
				const index = images.findIndex((image) => image.id === source.id);
				if (index < 0) close();
				else {
					activeIndex = index;
					cancelCrop();
				}
			}
		} catch (err) {
			if (operation !== cropOperation) return;
			cropError = err instanceof Error ? err.message : 'Could not crop this photo';
			cropBusy = false;
			cropCommitStarted = false;
		}
	}

	const fs = fullscreen.photo;
	const styles = photoStyles;
	const cropBtnRound = iconButton({ variant: 'haze', size: 'sm' });
	const cropToolBtn = cx(iconButton({ variant: 'haze' }), styles.cropTool);
	const topBarBtn = iconButton({ variant: 'haze' });
	const topBarTrashBtn = iconButton({ variant: 'hazeRose' });
</script>

{#if current}
	<div
		{@attach portal}
		{@attach modalLayer}
		{@attach trapKeys}
		bind:this={shell}
		data-photo-viewer={cropping ? undefined : ''}
		class={fs.shell}
		role="dialog"
		tabindex="-1"
		aria-modal="true"
		aria-label="Photo"
	>
		{#if cropping}
			<div class={`crop-root ${styles.cropRoot}`}>
				<ImageCropper.Root
					aspectRatio={currentAspectRatio}
					initialCrop={{
						x: 0,
						y: 0,
						width: viewportDimensions.width,
						height: viewportDimensions.height
					}}
					{onCropChange}
					class={styles.cropCol}
				>
					<ImageCropper.Context>
						{#snippet render(cropper)}
							<header class={styles.cropHeader}>
								<!-- Left: Cancel, Rotate, Undo -->
								<div class={hstack({ gap: { base: '2xs', sm: 'xs' } })}>
									<Tooltip content="Cancel">
										<button
											type="button"
											class={cropBtnRound}
											onclick={cancelCrop}
											disabled={cropBusy}
											aria-label="Cancel crop"
										>
											<X size={20} aria-hidden="true" />
										</button>
									</Tooltip>

									<div class={styles.cropSep} aria-hidden="true"></div>

									<Tooltip content="Rotate 90°">
										<button
											type="button"
											class={cropToolBtn}
											onclick={() => rotate(cropper)}
											disabled={cropBusy}
											aria-label="Rotate 90 degrees"
										>
											<RotateCw size={16} aria-hidden="true" />
										</button>
									</Tooltip>
									<Tooltip content="Undo">
										<button
											type="button"
											class={cropToolBtn}
											onclick={() => undo(cropper)}
											disabled={cropBusy || historyStack.length === 0}
											aria-label="Undo crop adjustment"
										>
											<Undo2 size={16} aria-hidden="true" />
										</button>
									</Tooltip>
								</div>

								<!-- Center: Crop ratio presets -->
								<div class={styles.cropRatioDesktop}>
									<SegmentGroup.Root
										value={selectedRatio}
										onValueChange={(details) => {
											if (details.value) chooseRatio(cropper, details.value as CropRatio);
										}}
										disabled={cropBusy}
										class={styles.cropRadioRoot}
										aria-label="Aspect ratio presets"
									>
										{#each CROP_RATIOS as opt (opt.id)}
											<SegmentGroup.Item value={opt.id} class={styles.cropRadioItem}>
												<SegmentGroup.ItemText>{opt.label}</SegmentGroup.ItemText>
												<SegmentGroup.ItemHiddenInput />
											</SegmentGroup.Item>
										{/each}
									</SegmentGroup.Root>
								</div>

								<!-- Right: Reset & Apply -->
								<div class={hstack({ gap: 'sm' })}>
									<button
										type="button"
										class={styles.cropReset}
										onclick={() => resetCrop(cropper)}
										disabled={cropBusy}
										aria-label="Reset crop"
										title="Reset crop"
									>
										Reset
									</button>

									<button
										type="button"
										class={`${button({ variant: 'primary', size: 'sm' })} ${styles.cropSave}`}
										onclick={() => void applyCrop(cropper)}
										disabled={cropBusy}
										aria-label="Apply crop"
									>
										{#if cropBusy}
											<span>Saving…</span>
										{:else}
											<div class={hstack({ gap: 'xs' })}>
												<Check size={16} aria-hidden="true" />
												<span>Apply</span>
											</div>
										{/if}
									</button>
								</div>
							</header>

							<div class={styles.cropRatioMobile} aria-label="Aspect ratio presets mobile">
								{#each CROP_RATIOS as opt (opt.id)}
									<button
										type="button"
										class={ratioMobileBtn[selectedRatio === opt.id ? 'active' : 'inactive']}
										onclick={() => chooseRatio(cropper, opt.id)}
										disabled={cropBusy}
									>
										{opt.label}
									</button>
								{/each}
							</div>

							<div
								bind:clientWidth={cropContainerW}
								bind:clientHeight={cropContainerH}
								class={styles.cropViewport}
							>
								<!-- Overflow stays visible, against the cropper's own style: the handles stand
								     half outside the photo's edge and must take a press there too. -->
								<ImageCropper.Viewport
									style="width: {viewportDimensions.width}px; height: {viewportDimensions.height}px; overflow: visible;"
									class={styles.cropImgWrap}
								>
									<div {@attach followFrame(cropper)} class={styles.cropImgClip}>
										<ImageCropper.Image
											src={cropPhoto?.photo.dataUrl}
											style={cropImageStyle(cropper)}
											class={styles.cropImg}
										/>
									</div>
									<ImageCropper.Selection
										onpointerdown={() => beginAdjusting(cropper)}
										onkeydown={(event: KeyboardEvent) => {
											if (event.key.startsWith('Arrow') && !event.repeat) beginAdjusting(cropper);
										}}
									>
										{#each ImageCropper.handles as position (position)}
											<ImageCropper.Handle {position}>
												{@const knobShape =
													position.length === 2
														? 'corner'
														: position === 'n' || position === 's'
															? 'edgeH'
															: 'edgeV'}
												<div class={`crop-knob ${cropKnob[knobShape]}`}></div>
											</ImageCropper.Handle>
										{/each}
										<ImageCropper.Grid axis="horizontal" />
										<ImageCropper.Grid axis="vertical" />
									</ImageCropper.Selection>
								</ImageCropper.Viewport>
							</div>
						{/snippet}
					</ImageCropper.Context>
				</ImageCropper.Root>
				{#if cropError}
					<p class={fs.notice}>{cropError}</p>
				{/if}
			</div>
		{:else}
			<header class={fs.header}>
				<div class={hstack({ gap: 'sm', minW: 0 })}>
					<button type="button" class={topBarBtn} onclick={close} aria-label="Close photo">
						<X size={24} aria-hidden="true" />
					</button>
					<div class={fs.title}>
						{current.name || `Photo ${(shownIndex ?? 0) + 1}`}
						{#if images.length > 1}
							<span class={styles.viewerTitleSize}>
								({(shownIndex ?? 0) + 1} of {images.length})
							</span>
						{/if}
					</div>
				</div>

				<div class={hstack({ gap: '2xs' })}>
					<Tooltip content={current.dataUrl ? 'Download photo' : 'The photo is still loading'}>
						<button
							type="button"
							class={topBarBtn}
							onclick={() => void savePhoto()}
							disabled={!current.dataUrl}
							aria-label="Download photo"
						>
							<Download size={20} aria-hidden="true" />
						</button>
					</Tooltip>

					{#if canCrop}
						<Tooltip content="Crop & rotate">
							<button
								type="button"
								class={topBarBtn}
								data-crop-button
								onclick={() => void startCrop()}
								aria-label="Crop photo"
							>
								<Crop size={20} aria-hidden="true" />
							</button>
						</Tooltip>
					{/if}

					{#if canDelete}
						<!-- Never `disabled`: that would take the focus off the button, and out of the viewer.
						 With the focus still here, a held Enter must not go on to the next photos. -->
						<Tooltip content="Delete photo">
							<button
								type="button"
								class={topBarTrashBtn}
								onclick={() => void deleteCurrent()}
								onkeydown={(event) => event.repeat && event.preventDefault()}
								aria-disabled={deleteBusy}
								aria-label="Delete photo"
							>
								<Trash2 size={20} aria-hidden="true" />
							</button>
						</Tooltip>
					{/if}
				</div>
			</header>
			{#if saveError?.id === current.id}
				<p class={fs.notice} role="alert">{saveError.message}</p>
			{/if}
			{#if deleteError?.id === current.id}
				<p class={fs.notice} role="alert">{deleteError.message}</p>
			{/if}

			<div class={styles.viewerStage}>
				<button type="button" class={styles.viewerBackdrop} onclick={close} aria-label="Close photo"
				></button>

				{#if images.length > 1}
					<Tooltip content="Previous photo" placement="right">
						<button
							type="button"
							class={navArrow.left}
							onclick={() => move(-1)}
							aria-label="Previous photo"
						>
							<ChevronLeft size={24} aria-hidden="true" />
						</button>
					</Tooltip>
					<Tooltip content="Next photo" placement="left">
						<button
							type="button"
							class={navArrow.right}
							onclick={() => move(1)}
							aria-label="Next photo"
						>
							<ChevronRight size={24} aria-hidden="true" />
						</button>
					</Tooltip>
				{/if}

				<div {@attach swipeArea} class={styles.viewerCenter}>
					<img
						src={currentSrc}
						alt={current.name ?? 'Photo'}
						class={styles.viewerImage}
						decoding="async"
						draggable="false"
					/>
				</div>
			</div>

			{#if images.length > 1}
				<div class={styles.viewerThumbStrip} aria-label="Photo thumbnails">
					{#each images as image, index (image.id)}
						<button
							type="button"
							class={thumbBtn[index === shownIndex ? 'active' : 'inactive']}
							onclick={() => select(index)}
							aria-label={image.name ?? `Photo ${index + 1}`}
							aria-current={index === shownIndex ? 'true' : undefined}
						>
							<img
								src={displayImageSrc(image)}
								alt=""
								class={styles.viewerThumbImg}
								draggable="false"
							/>
						</button>
					{/each}
				</div>
			{/if}
		{/if}
	</div>
{/if}
