<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { css, cx } from 'styled-system/css';
	import { button, iconButton } from 'styled-system/recipes';
	import { center, hstack } from 'styled-system/patterns';
	import { LoaderCircle, X } from '@lucide/svelte';
	import {
		createCanvasAttachment,
		decodeCanvasAttachment,
		type CanvasScene
	} from '#lib/canvasAttachment.js';
	import type { ExcalidrawHost } from '#lib/excalidrawHost.js';
	import { loadLazyModule, STALE_MODULE_MESSAGE } from '#lib/staleModuleReload.js';
	import type { NoteImage } from '#lib/types.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { canvasLibraryStore } from '#lib/stores/canvasLibrary.js';
	import { portalToAppOverlay } from '#lib/appViewport.js';
	import { layerWhile } from '#lib/backLayers.svelte.js';
	import { modalLayer } from '#lib/modalLayer.js';
	import { keepDrawing } from '#lib/unfinishedAttachments.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { syncStore } from '#lib/stores/sync.svelte.js';

	/** How long a change may be only on screen before the device holds it. */
	const KEEP_AFTER_MS = 500;

	let {
		attachment = null,
		readOnly = false,
		ownerNote,
		onSave,
		onClose
	}: {
		attachment?: NoteImage | null;
		readOnly?: boolean;
		/** The note the drawing goes into, made now if there is none yet. */
		ownerNote?: () => string | null;
		onSave?: (attachment: NoteImage, sourceHash?: string) => void | Promise<void>;
		onClose: () => void;
	} = $props();

	let shell = $state<HTMLDivElement | null>(null);
	let hostNode = $state<HTMLDivElement | null>(null);
	let host: ExcalidrawHost | null = null;
	let stopLibrary: (() => void) | null = null;
	let loading = $state(true);
	let saving = $state(false);
	let dirty = $state(false);
	let error = $state('');
	let staleModule = $state(false);
	let sourceHash: string | undefined;
	/** The device's copy of the drawing while it is neither saved nor thrown away. */
	let kept: ReturnType<typeof keepDrawing> | null = null;
	let keepTimer: ReturnType<typeof setTimeout> | null = null;
	/** The last press of Done, and the content hash it gave the drawing, while nothing is drawn after it. */
	let tried: { savedAs?: string } | null = null;

	function keepNow() {
		if (!keepTimer) return;
		clearTimeout(keepTimer);
		keepTimer = null;
		if (!host) return;
		const noteId = kept ? null : ownerNote?.();
		// What is kept of an edit comes back beside the canvas it was made on: nobody
		// has said yet that it replaces it.
		if (noteId)
			kept = keepDrawing(
				syncStore.activePid,
				noteId,
				attachment ? 'Canvas (edited copy)' : 'Canvas'
			);
		void kept?.save(host.snapshot());
	}

	function onDrawingChange(differs: boolean) {
		if (readOnly) return;
		dirty = differs;
		tried = null;
		if (!staleModule) error = '';
		// Undone back to the drawing that was opened: a copy of it would come back as an edit.
		if (!differs) return stopKeeping();
		keepTimer ??= setTimeout(keepNow, KEEP_AFTER_MS);
	}

	/** The drawing is in the note, was let go of, or has no change left in it: the device's copy has no more use. */
	function stopKeeping() {
		if (keepTimer) clearTimeout(keepTimer);
		keepTimer = null;
		void kept?.clear();
		kept = null;
	}

	onMount(() => {
		let cancelled = false;
		sourceHash = attachment?.contentHash;
		void (async () => {
			try {
				let initialScene: CanvasScene | undefined;
				if (attachment) initialScene = await decodeCanvasAttachment(attachment);
				if (cancelled || !hostNode) return;
				(window as Window & { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = '/';
				const { mountExcalidraw } = await loadLazyModule(() => import('#lib/excalidrawHost.js'));
				if (cancelled || !hostNode) return;
				const mounted = await mountExcalidraw(hostNode, {
					initialScene,
					dark: uiStore.effectiveDark,
					readOnly,
					library: canvasLibraryStore.items(),
					onLibraryChange: (previous, next) => canvasLibraryStore.applyEditorChange(previous, next),
					onDrawingChange
				});
				if (cancelled) {
					mounted.destroy();
					return;
				}
				host = mounted;
				// Another device's library changes land while the editor is open.
				stopLibrary = canvasLibraryStore.subscribe((items) => mounted.showLibrary(items));
				mounted.showLibrary(canvasLibraryStore.items());
			} catch (cause) {
				staleModule = cause instanceof Error && cause.message === STALE_MODULE_MESSAGE;
				error = cause instanceof Error ? cause.message : 'Could not open this canvas.';
			} finally {
				if (!cancelled) loading = false;
			}
		})();
		return () => {
			cancelled = true;
		};
	});

	onDestroy(() => {
		keepNow();
		// Going back in the browser takes the canvas down with its note, past every question.
		// A save under way puts it there itself.
		if (kept && host && !saving)
			void kept
				.leave(host.snapshot(), tried?.savedAs)
				.then(() => notesStore.finishAbandonedAttachments());
		stopLibrary?.();
		host?.destroy();
	});

	function close(): void | 'kept' {
		if (saving) return;
		if (dirty && !confirm('Discard your unsaved canvas changes?')) return 'kept';
		stopKeeping();
		onClose();
	}

	layerWhile(() => true, 'dialog', close);

	/**
	 * Escape first puts down what the drawing holds, then closes the canvas as its X does.
	 * Taken on the way in: Excalidraw stops every key it hears, so none comes back out.
	 */
	function onWindowKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || event.isComposing || !shell || shell.closest('[inert]')) return;
		if (event.target instanceof Element && event.target.matches('input, textarea')) return;
		if (host?.wantsEscape()) return;
		event.preventDefault();
		event.stopPropagation();
		close();
	}

	async function save() {
		if (!host || saving || readOnly) return;
		error = '';
		saving = true;
		try {
			keepNow();
			const preview = await host.thumbnail();
			const scene = host.snapshot();
			const attempt: { savedAs?: string } = (tried = {});
			const saved = await createCanvasAttachment(scene, preview.dataUrl, attachment ?? undefined);
			attempt.savedAs = saved.contentHash;
			// Said before the note has it: stopped after that, the next start does not add it again.
			await kept?.save(scene, attempt.savedAs);
			await onSave?.({ ...saved, width: preview.width, height: preview.height }, sourceHash);
			dirty = false;
			stopKeeping();
			onClose();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not save this canvas.';
		} finally {
			saving = false;
		}
	}
</script>

<!-- A phone can end a hidden page without another word. -->
<svelte:document onvisibilitychange={() => document.visibilityState === 'hidden' && keepNow()} />
<svelte:window onpagehide={keepNow} onkeydowncapture={onWindowKeydown} />

<div
	bind:this={shell}
	{@attach portalToAppOverlay}
	{@attach modalLayer}
	class={[
		'canvas-editor-shell',
		css({
			position: 'absolute',
			inset: 0,
			zIndex: 90,
			display: 'flex',
			flexDirection: 'column',
			bg: 'scrapscache.bg'
		})
	]}
	role="dialog"
	tabindex="-1"
	aria-modal="true"
	aria-label={readOnly ? 'View drawing' : attachment ? 'Edit drawing' : 'New drawing'}
>
	<header
		class={hstack({
			position: 'relative',
			zIndex: 10,
			h: '3rem',
			flexShrink: 0,
			justify: 'space-between',
			px: 'md'
		})}
	>
		<button
			type="button"
			class={iconButton({ variant: 'ghost', size: 'sm' })}
			onclick={close}
			aria-label={readOnly ? 'Close canvas' : 'Cancel canvas editing'}
		>
			<X class={css({ h: '1.375rem', w: '1.375rem' })} aria-hidden="true" />
		</button>

		{#if !readOnly}
			<button
				type="button"
				class={[
					'canvas-done',
					cx(
						button({ variant: 'primary', size: 'md' }),
						css({ rounded: 'pill', fontWeight: 'heading', flexShrink: 0 })
					)
				]}
				disabled={loading || saving}
				onclick={() => void save()}
			>
				{#if saving}
					<LoaderCircle
						class={css({ h: '1rem', w: '1rem', animation: 'spin' })}
						aria-hidden="true"
					/>
				{/if}
				<span>{saving ? 'Saving' : 'Done'}</span>
			</button>
		{/if}
	</header>

	<div class={css({ position: 'relative', minH: 0, flex: '1' })}>
		{#if error}
			<!-- Below the tools and above the zoom and undo bar: over the drawing, which stays in reach. -->
			<div
				role="alert"
				class={hstack({
					position: 'absolute',
					bottom: '5.5rem',
					insetX: 0,
					zIndex: 30,
					w: 'fit-content',
					maxW: 'calc(100% - 2rem)',
					mx: 'auto',
					gap: 'md',
					pointerEvents: 'none',
					rounded: 'control',
					borderWidth: 'hairline',
					borderColor: 'scrapscache.danger',
					bg: 'scrapscache.dangerSubtle',
					px: 'lg',
					py: 'sm',
					color: 'scrapscache.danger'
				})}
			>
				<span>{error}</span>
				{#if staleModule}
					<button
						type="button"
						class={css({
							flexShrink: 0,
							pointerEvents: 'auto',
							fontWeight: 'heading',
							textDecoration: 'underline',
							textDecorationColor: 'scrapscache.danger',
							textUnderlineOffset: '2px',
							cursor: 'pointer'
						})}
						onclick={() => location.reload()}
					>
						Reload
					</button>
				{/if}
			</div>
		{/if}
		<div
			bind:this={hostNode}
			class={[
				'scrapscache-canvas',
				css({ position: 'absolute', inset: 0 }),
				// What is saved is the drawing as it was at Done; a stroke after that would be lost.
				saving && css({ pointerEvents: 'none' })
			]}
		></div>
		{#if loading}
			<div
				class={center({
					position: 'absolute',
					inset: 0,
					zIndex: 20,
					bg: 'scrapscache.bg'
				})}
			>
				<div class={hstack({ gap: 'sm', color: 'scrapscache.textMuted' })}>
					<LoaderCircle
						class={css({ h: '1.25rem', w: '1.25rem', animation: 'spin' })}
						aria-hidden="true"
					/>
					Loading canvas…
				</div>
			</div>
		{/if}
	</div>
</div>
