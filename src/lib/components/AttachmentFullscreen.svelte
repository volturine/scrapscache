<script lang="ts">
	import { css, cx } from 'styled-system/css';
	import { button, iconButton } from 'styled-system/recipes';
	import type { NoteImage } from '#lib/types.js';
	import { dataUrlToBlob } from '#lib/imageBlob.js';
	import { ChevronLeft, Download } from '@lucide/svelte';
	import { openAttachment, saveAttachment } from '#lib/noteImages.js';
	import { canFramePdf } from '#lib/platform.js';
	import { portalToAppOverlay } from '#lib/appViewport.js';
	import { layerWhile } from '#lib/backLayers.svelte.js';
	import { modalLayer } from '#lib/modalLayer.js';
	import { onDestroy, onMount } from 'svelte';
	import { fullscreen } from '$panda/styles';

	let {
		attachment = null,
		onClose
	}: {
		attachment?: NoteImage | null;
		onClose: () => void;
	} = $props();

	let sourceUrl = $state<string | null>(null);
	let textContent = $state<string | null>(null);
	let loading = $state(false);
	let failed = $state(false);
	let actionError = $state('');

	const mime = $derived(attachment?.mime || 'application/octet-stream');
	const isAudio = $derived(mime.startsWith('audio/'));
	const isVideo = $derived(mime.startsWith('video/'));
	const isText = $derived(
		mime.startsWith('text/') ||
			mime === 'application/json' ||
			mime === 'application/yaml' ||
			mime === 'application/x-yaml'
	);
	const isPdf = $derived(mime === 'application/pdf');

	const portal = portalToAppOverlay;
	let previewUrl: string | null = null;

	function revokePreview() {
		if (previewUrl) URL.revokeObjectURL(previewUrl);
		previewUrl = null;
	}

	onMount(() => {
		const dataUrl = attachment?.dataUrl;
		const textFile = isText;
		const previewMime = mime;
		if (!dataUrl) {
			failed = true;
			return;
		}
		let current = true;
		loading = true;
		failed = false;
		sourceUrl = null;
		textContent = null;
		void dataUrlToBlob(dataUrl)
			.then(async (blob) => {
				if (textFile) {
					const text = await blob.text();
					if (current) textContent = text;
				} else if (current) {
					revokePreview();
					const typed = blob.type === previewMime ? blob : new Blob([blob], { type: previewMime });
					previewUrl = URL.createObjectURL(typed);
					sourceUrl = previewUrl;
				}
			})
			.catch(() => {
				if (current) failed = true;
			})
			.finally(() => {
				if (current) loading = false;
			});
		return () => {
			current = false;
		};
	});

	onDestroy(revokePreview);

	/** Hand the file to the device, by a download or its share sheet. */
	async function handOn(action: (file: NoteImage) => Promise<void>, file: NoteImage) {
		actionError = '';
		try {
			await action(file);
		} catch (err) {
			actionError = err instanceof Error ? err.message : 'Could not save this file.';
		}
	}

	function close() {
		onClose();
	}

	layerWhile(() => !!attachment, 'dialog', close);

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') close();
	}

	const fs = fullscreen.attachment;

	const headerBtn = iconButton({ variant: 'ghost', size: 'standard' });
</script>

<svelte:window onkeydown={attachment ? onKeydown : undefined} />

{#if attachment}
	<div
		{@attach portal}
		{@attach modalLayer}
		role="dialog"
		tabindex="-1"
		aria-modal="true"
		aria-label={attachment.name || 'Attachment'}
	>
		<div class={fs.shell}>
			<header class={fs.header}>
				<button type="button" class={headerBtn} onclick={close} aria-label="Close file">
					<ChevronLeft class={css({ h: '1.5rem', w: '1.5rem' })} aria-hidden="true" />
				</button>
				<div class={fs.title}>
					{attachment.name || 'Attachment'}
				</div>
				{#if attachment.dataUrl}
					<button
						type="button"
						class={headerBtn}
						onclick={() => void handOn(saveAttachment, attachment)}
						aria-label="Download file"
						title="Download file"
					>
						<Download class={css({ h: '1.25rem', w: '1.25rem' })} aria-hidden="true" />
					</button>
				{/if}
			</header>
			{#if actionError}
				<p class={fs.actionError} role="alert">{actionError}</p>
			{/if}

			{#if loading}
				<div class={fs.notice}>Opening file…</div>
			{:else if failed}
				<div class={fs.notice}>Could not open this attachment.</div>
			{:else if isText}
				<!-- The text keeps its own spaces and breaks, so the markup may add none. -->
				<!-- prettier-ignore -->
				<pre
					class={`scrollable ${css({
						minH: 0,
						flex: '1',
						overflow: 'auto',
						whiteSpace: 'pre-wrap',
						wordBreak: 'break-word',
						p: 'lg',
						fontFamily: 'mono',
						lineHeight: 'relaxed'
					})}`}>{textContent ?? ''}</pre>
			{:else if isAudio && sourceUrl}
				<div class={css({ display: 'grid', flex: '1', placeItems: 'center', p: '2xl' })}>
					<audio class={css({ w: 'full', maxW: '32rem' })} controls src={sourceUrl}></audio>
				</div>
			{:else if isVideo && sourceUrl}
				<!-- svelte-ignore a11y_media_has_caption -->
				<div
					class={css({
						display: 'flex',
						flex: '1',
						alignItems: 'center',
						justifyContent: 'center',
						bg: 'scrapscache.mediaSurface'
					})}
				>
					<video class={css({ maxH: 'full', maxW: 'full' })} controls playsinline src={sourceUrl}
					></video>
				</div>
			{:else if isPdf && !canFramePdf()}
				<div class={fs.notice}>
					<div class={css({ display: 'grid', justifyItems: 'center', gap: 'md' })}>
						<p>This browser cannot show a PDF here.</p>
						<button
							type="button"
							class={button({ variant: 'secondary' })}
							onclick={() => void handOn(openAttachment, attachment)}
						>
							Open PDF
						</button>
					</div>
				</div>
			{:else if isPdf && sourceUrl}
				<iframe
					class={css({
						h: 'full',
						w: 'full',
						flex: '1',
						borderWidth: 0,
						bg: 'scrapscache.documentSurface'
					})}
					title={attachment.name || 'Attachment'}
					src={sourceUrl}
				></iframe>
			{/if}
		</div>
	</div>
{/if}
