<script lang="ts">
	import type { Note } from '#lib/types.js';
	import type { Snippet } from 'svelte';
	import { flushSync, onMount } from 'svelte';
	import NoteCard from './NoteCard.svelte';
	import { css } from 'styled-system/css';
	import { masonryItem } from '$panda/styles';
	import { displayImageSrc } from '#lib/imageThumb.js';
	import { TEXT_SIZE, uiStore } from '#lib/stores/ui.svelte.js';

	let {
		notes,
		onOpen,
		class: className = '',
		children
	}: {
		notes: Note[];
		onOpen: (id: string) => void;
		class?: string;
		children?: Snippet<[Note]>;
	} = $props();

	/** Column count tracks the grid's own width, so cards keep a consistent size
	 *  even when a lead item (calendar) shrinks the columns area. The width is
	 *  counted at the default text size: larger text makes fewer, wider columns,
	 *  down to one when two would be narrower than a 320 px phone's. */
	function colsFor(width: number): number {
		return width >= 1700
			? 7
			: width >= 1400
				? 6
				: width >= 1100
					? 5
					: width >= 768
						? 4
						: width >= 600
							? 3
							: width >= 280
								? 2
								: 1;
	}

	/** Estimate the grid width before its first layout measurement, accounting for
	 *  the desktop sidebar and feed horizontal padding so first paint avoids a
	 *  column-count jump. */
	function fallbackGridWidth(): number {
		if (typeof window === 'undefined') return 1024;
		const scale = uiStore.textSize / TEXT_SIZE.default;
		const sidebar = uiStore.sidebarOpen && window.innerWidth >= 768 ? 256 * scale : 0;
		const feedPad = 32 * scale;
		return Math.max(0, window.innerWidth - sidebar - feedPad);
	}

	let containerWidth = $state(0);
	const textScale = $derived(uiStore.textSize / TEXT_SIZE.default);
	const colCount = $derived(colsFor((containerWidth || fallbackGridWidth()) / textScale));
	const gapPx = $derived(10 * textScale);

	/** Rough height for shortest-column packing before first measurement (cards clip at max-h 320px). */
	function estimateHeight(note: Note): number {
		let h = 24;
		if (note.reminder != null) h += 26;
		if (note.title) h += 24;
		const body = note.body ?? '';
		if (body.trim()) {
			const lineEstimate = (body.split('\n').length + 1) * 18;
			h += Math.min(280, Math.max(24, lineEstimate));
		}
		if (note.images?.length) h += 120;
		if (note.labels?.length) h += 26;
		return Math.min(h, 320);
	}

	/** Revision string that changes on content edits AND attachment hydration. */
	function noteRevision(note: Note): string {
		let hydrated = 0;
		for (const img of note.images ?? []) {
			if (displayImageSrc(img)) hydrated += 1;
		}
		return `${note.updatedAt}:${note.images?.length ?? 0}:${hydrated}`;
	}

	// Measured card heights replace estimates as soon as they exist, so packing
	// tracks real layout instead of drifting heuristics (photos, wrapped lines
	// and previews make estimates diverge wildly). Card heights do not depend on
	// which column holds them — all columns share one width — so a remeasure
	// settles instead of oscillating.
	let measuredHeights = $state(new Map<string, { h: number; rev: string }>());
	let gridEl = $state<HTMLDivElement | null>(null);

	// One flat keyed list of positioned items: adding, removing, or pinning a note
	// moves cards into new columns without unmounting/remounting their DOM nodes.
	const layout = $derived.by(() => {
		const heights = Array.from({ length: colCount }, () => 0);
		const items: Array<{ note: Note; col: number; top: number; rev: string }> = [];
		for (const note of notes) {
			let minIdx = 0;
			for (let i = 1; i < colCount; i++) {
				if (heights[i] < heights[minIdx]) minIdx = i;
			}
			const top = heights[minIdx];
			const rev = noteRevision(note);
			items.push({ note, col: minIdx, top, rev });
			const h = measuredHeights.get(note.id)?.h ?? estimateHeight(note);
			heights[minIdx] += h + gapPx;
		}
		const maxCol = heights.length ? Math.max(...heights) : 0;
		const totalHeight = maxCol > 0 ? Math.max(0, maxCol - gapPx) : 0;
		return { items, totalHeight };
	});

	/** Container width at which every rendered card was last measured; 0 while
	 *  that measurement is pending. */
	let settledWidth = $state(0);
	/** Offscreen cards skip style, layout and paint once their height is known,
	 *  so a page-wide restyle (the theme switch) only touches the cards in view.
	 *  Measured heights stand in for the skipped content, which keeps the
	 *  columns exactly where they were. A card is skipped only at the revision
	 *  it was measured at: a note edited or hydrated offscreen lays out again first. */
	const skipOffscreen = $derived(settledWidth > 0);
	/** Measure every card again, offscreen ones included; set once mounted. */
	let relayoutAll: (() => void) | undefined;
	/** Measure current cards on the next frame; set once mounted. */
	let scheduleMeasure: (() => void) | undefined;
	/** Per-card ResizeObserver so height changes in shorter columns also re-pack. */
	let cardObserver: ResizeObserver | null = null;
	const observedCards = new Set<HTMLElement>();

	function observeCard(el: HTMLElement) {
		observedCards.add(el);
		cardObserver?.observe(el);
		return () => {
			observedCards.delete(el);
			cardObserver?.unobserve(el);
		};
	}

	// The text settings rewrap every card without changing the grid's width.
	const textLayout = $derived(
		`${uiStore.textSize}:${uiStore.titleSize}:${uiStore.codeSize}:${uiStore.codeWrap}`
	);
	/** The text settings the cards were last measured at; mounting measures them first. */
	let laidOutText: string | undefined;
	$effect(() => {
		const previous = laidOutText;
		laidOutText = textLayout;
		if (previous !== undefined && previous !== textLayout) relayoutAll?.();
	});

	// Re-measure when notes are added, removed, edited, or have photos hydrate.
	// The per-card ResizeObserver alone does not fire for same-height edits,
	// same-height photo hydration (skeleton -> image), or card removal, all of
	// which must refresh each card's revision/entry in measuredHeights.
	const notesSignature = $derived(notes.map((n) => `${n.id}:${noteRevision(n)}`).join('|'));
	let laidOutNotes: string | undefined;
	$effect(() => {
		const previous = laidOutNotes;
		laidOutNotes = notesSignature;
		if (previous !== undefined && previous !== notesSignature) scheduleMeasure?.();
	});

	onMount(() => {
		const root = gridEl;
		if (!root || typeof ResizeObserver === 'undefined') return;
		let relayoutFrame: number | undefined;
		let measureFrame: number | undefined;
		const cancelMeasureFrame = () => {
			if (measureFrame !== undefined) {
				cancelAnimationFrame(measureFrame);
				measureFrame = undefined;
			}
		};
		const measure = () => {
			cancelMeasureFrame();
			// Never measure while hidden (display: none reports 0 height -> -12px).
			if (root.clientWidth <= 0) return;
			const revisions = new Map(notes.map((note) => [note.id, noteRevision(note)]));
			const cards = root.querySelectorAll<HTMLElement>('[data-note-height]');
			// A slot's top padding is room for a card's select check, not card: the
			// heights below are the cards', for packing and for a skipped slot to stand at.
			const room = cards.length ? Number.parseFloat(getComputedStyle(cards[0]).paddingTop) || 0 : 0;
			let changed = measuredHeights.size !== cards.length;
			const next = new Map<string, { h: number; rev: string }>();
			for (const el of cards) {
				const id = el.dataset.noteHeight!;
				const rectHeight = el.getBoundingClientRect().height;
				const previous = measuredHeights.get(id);
				if (rectHeight <= 0) {
					if (previous) next.set(id, previous);
					continue;
				}
				// Exact, not rounded: a skipped card stands at this height, and
				// rounding would drift the column by a pixel per card.
				const h = Math.max(0, rectHeight - room);
				const rev = revisions.get(id) ?? '0:0:0';
				next.set(id, { h, rev });
				if (previous?.h !== h || previous.rev !== rev) changed = true;
			}
			if (changed) measuredHeights = next;
		};
		// A skipped card still reports the height it had, so whenever every
		// card's height may have changed, render them all once before measuring.
		const relayout = () => {
			if (root.clientWidth <= 0) return;
			settledWidth = 0;
			cancelMeasureFrame();
			if (relayoutFrame !== undefined) cancelAnimationFrame(relayoutFrame);
			relayoutFrame = requestAnimationFrame(() => {
				relayoutFrame = undefined;
				const width = root.clientWidth;
				if (width <= 0) return;
				containerWidth = width;
				measure();
				settledWidth = width;
			});
		};
		relayoutAll = relayout;
		scheduleMeasure = () => {
			if (root.clientWidth <= 0) return;
			if (measureFrame !== undefined) return;
			measureFrame = requestAnimationFrame(() => {
				measureFrame = undefined;
				measure();
			});
		};
		const settle = (sync = false) => {
			const width = root.clientWidth;
			if (width <= 0) return;
			if (width === settledWidth) {
				containerWidth = width;
				measure();
				return;
			}
			if (sync) {
				cancelMeasureFrame();
				if (relayoutFrame !== undefined) {
					cancelAnimationFrame(relayoutFrame);
					relayoutFrame = undefined;
				}
				// Flush the new column count / card widths and un-skip offscreen cards so
				// we measure real heights in this same ResizeObserver turn (no overlap frame).
				flushSync(() => {
					containerWidth = width;
					settledWidth = 0;
				});
				measure();
				settledWidth = width;
				return;
			}
			containerWidth = width;
			relayout();
		};
		if (root.clientWidth > 0) {
			containerWidth = root.clientWidth;
			measure();
		}
		settle();
		const observer = new ResizeObserver(() => settle(true));
		observer.observe(root);
		cardObserver = new ResizeObserver(() => {
			if (root.clientWidth <= 0) return;
			if (root.clientWidth === settledWidth) measure();
		});
		for (const el of observedCards) cardObserver.observe(el);
		// A web font arriving after the first measure rewraps every card. A script the text
		// needs loads its own file once the cards are laid out; WebKit tells when that
		// starts, but does not always send the 'loadingdone' that should end it.
		const fonts = document.fonts;
		const onFontsLoading = () => void fonts.ready.then(relayout);
		fonts?.addEventListener('loading', onFontsLoading);
		if (fonts?.status === 'loading') onFontsLoading();
		return () => {
			relayoutAll = undefined;
			scheduleMeasure = undefined;
			observer.disconnect();
			cardObserver?.disconnect();
			cardObserver = null;
			fonts?.removeEventListener('loading', onFontsLoading);
			if (relayoutFrame !== undefined) cancelAnimationFrame(relayoutFrame);
			cancelMeasureFrame();
		};
	});
</script>

<div bind:this={gridEl} class={[css({ position: 'relative' }), className]}>
	<div
		class={css({
			position: 'relative',
			w: 'full',
			minW: 0
		})}
		style:height={`${layout.totalHeight}px`}
	>
		{#each layout.items as item (item.note.id)}
			{@const measured = measuredHeights.get(item.note.id)}
			{@const skipHeight = skipOffscreen && measured?.rev === item.rev ? measured.h : undefined}
			<div
				{@attach observeCard}
				data-note-height={item.note.id}
				class={masonryItem}
				style:position="absolute"
				style:top={`${item.top}px`}
				style:left={`calc(${item.col} * (100% + var(--spacing-list, 0.625rem)) / ${colCount})`}
				style:width={`calc((100% - ${colCount - 1} * var(--spacing-list, 0.625rem)) / ${colCount} + 0.75rem)`}
				style:content-visibility={skipHeight === undefined ? undefined : 'auto'}
				style:contain-intrinsic-size={skipHeight === undefined ? undefined : `auto ${skipHeight}px`}
			>
				{#if children}
					{@render children(item.note)}
				{:else}
					<NoteCard note={item.note} {onOpen} />
				{/if}
			</div>
		{/each}
	</div>
</div>
