<script lang="ts">
	import { css, cx } from 'styled-system/css';
	import { badge, noteCard, noteSurface } from 'styled-system/recipes';
	import {
		cardOpenControl,
		iconSizeXs,
		noteActionsStyles,
		trashCountdownRow,
		secretPreviewCaption,
		noteSelectStyles,
		searchStyles
	} from '$panda/styles';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { selectionStore } from '#lib/stores/selection.svelte.js';
	import { matchSegments } from '#lib/search.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import type { Note } from '#lib/types.js';
	import { trashCountdown } from '#lib/utils.js';
	import { appClock } from '#lib/appClock.svelte.js';
	import { cardsRiseIn } from '#lib/cardEntrance.js';
	import { cardSwipeStyle, createCardSwipe } from '#lib/cardSwipe.js';
	import { noteName, openNoteLabel } from '#lib/noteName.js';
	import { overflowingTable } from '#lib/tableScroll.js';
	import NoteBodyDisplay from './NoteBodyDisplay.svelte';
	import NoteActionsMenu from './NoteActionsMenu.svelte';
	import ReminderLabel from './ReminderLabel.svelte';
	import { Archive, ArchiveRestore, Check, Clock, EyeOff, RotateCcw, Trash2 } from '@lucide/svelte';
	import { onDestroy, onMount } from 'svelte';

	let {
		note,
		onOpen
	}: {
		note: Note;
		onOpen: (id: string) => void;
	} = $props();

	let cardEl = $state<HTMLElement | null>(null);
	let openButton = $state<HTMLButtonElement | null>(null);
	/** The "…" menu; a right-click or long-press opens the same one. */
	let actionsOpen = $state(false);

	function handleContextMenu(e: MouseEvent) {
		e.preventDefault();
		e.stopPropagation();
		// The press was a hold: moving on to the menu must not swipe the card under it.
		swipe.cancel();
		tableGesture = null;
		actionsOpen = true;
	}

	const selected = $derived(selectionStore.has(note.id));

	/** The check at the corner: a press on it is the selection's, not the card's. */
	function keepToCheck(event: Event) {
		event.stopPropagation();
	}

	function toggleSelected(event: MouseEvent) {
		event.stopPropagation();
		selectionStore.toggle(note.id);
	}

	function openUnlessDrag(e: MouseEvent) {
		if (e.button !== 0) return;
		if (swipe.wasDrag() || suppressClick) {
			e.stopPropagation();
			return;
		}
		// While a selection is open, a card is picked or let go rather than opened.
		if (selectionStore.active) {
			selectionStore.toggle(note.id);
			return;
		}
		// The open control holds focus while the note is open, so closing it returns here.
		openButton?.focus({ preventScroll: true });
		onOpen(note.id);
	}

	// The card shield owns every press, including one over a wide table, its
	// scrollbar, a wide code block, or an overflowing photo/canvas strip.
	// A sideways drag there pans that surface; a tap still opens the note.
	type HorizontalSurface =
		{ kind: 'scrollbar'; el: HTMLElement; bar: HTMLElement } | { kind: 'pan'; el: HTMLElement };

	function findHorizontalSurface(
		root: HTMLElement,
		x: number,
		y: number
	): HorizontalSurface | null {
		// What a hidden preview covers cannot be seen to scroll.
		if (note.secret) return null;
		const table = overflowingTable(root, x, y);
		if (table) return { kind: 'pan', el: table };
		if (typeof document.elementsFromPoint !== 'function') return null;
		const stack = document.elementsFromPoint(x, y);
		for (const el of stack) {
			if (!root.contains(el)) continue;
			const bar = el.closest('.markdown-table-hscroll');
			if (bar instanceof HTMLElement && root.contains(bar)) {
				const sibling = bar.previousElementSibling;
				const target =
					sibling instanceof HTMLElement && sibling.matches('[data-markdown-table-container]')
						? sibling
						: bar.parentElement?.querySelector('[data-markdown-table-container]');
				if (target instanceof HTMLElement && target.scrollWidth > target.clientWidth + 1) {
					return { kind: 'scrollbar', el: target, bar };
				}
			}
			const scroller = el.closest('[data-markdown-code-block], [data-card-hscroll]');
			if (
				scroller instanceof HTMLElement &&
				root.contains(scroller) &&
				scroller.scrollWidth > scroller.clientWidth + 1
			) {
				return { kind: 'pan', el: scroller };
			}
		}
		return null;
	}

	let tableGesture: {
		kind: 'pan' | 'scrollbar';
		el: HTMLElement;
		bar?: HTMLElement;
		barOrigin?: number;
		barTrack?: number;
		barOffset?: number;
		startX: number;
		startY: number;
		startScroll: number;
		horizontal: boolean | null;
		moved: boolean;
		pointerId: number;
	} | null = null;
	let suppressClick = false;
	let suppressTimer: ReturnType<typeof setTimeout> | null = null;

	function onCardPointerDown(event: PointerEvent) {
		const surface = cardEl ? findHorizontalSurface(cardEl, event.clientX, event.clientY) : null;
		if (!surface || (event.pointerType === 'mouse' && event.button !== 0)) {
			swipe.onPointerDown(event);
			return;
		}
		if (surface.kind === 'scrollbar') {
			const { el, bar } = surface;
			const thumb = bar.firstElementChild as HTMLElement | null;
			const overflow = el.scrollWidth - el.clientWidth;
			const thumbWidth = thumb?.offsetWidth || 28;
			const track = Math.max(1, bar.clientWidth - thumbWidth);
			const origin = bar.getBoundingClientRect().left;
			const thumbRect = thumb?.getBoundingClientRect();
			const grabbed =
				thumbRect !== undefined &&
				event.clientX >= thumbRect.left &&
				event.clientX <= thumbRect.right;
			const offset = grabbed && thumbRect ? event.clientX - thumbRect.left : thumbWidth / 2;
			const ratio = Math.min(1, Math.max(0, (event.clientX - origin - offset) / track));
			el.scrollLeft = ratio * overflow;
			tableGesture = {
				kind: 'scrollbar',
				el,
				bar,
				barOrigin: origin,
				barTrack: track,
				barOffset: offset,
				startX: event.clientX,
				startY: event.clientY,
				startScroll: el.scrollLeft,
				horizontal: true,
				moved: true,
				pointerId: event.pointerId
			};
			event.preventDefault();
			(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
			return;
		}
		tableGesture = {
			kind: 'pan',
			el: surface.el,
			startX: event.clientX,
			startY: event.clientY,
			startScroll: surface.el.scrollLeft,
			horizontal: null,
			moved: false,
			pointerId: event.pointerId
		};
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
	}

	function onCardPointerMove(event: PointerEvent) {
		if (!tableGesture || event.pointerId !== tableGesture.pointerId) {
			swipe.onPointerMove(event);
			return;
		}
		if (tableGesture.kind === 'scrollbar') {
			event.preventDefault();
			const overflow = tableGesture.el.scrollWidth - tableGesture.el.clientWidth;
			const track = tableGesture.barTrack ?? 1;
			const origin = tableGesture.barOrigin ?? 0;
			const offset = tableGesture.barOffset ?? 0;
			const ratio = Math.min(1, Math.max(0, (event.clientX - origin - offset) / track));
			tableGesture.el.scrollLeft = ratio * overflow;
			return;
		}
		const dx = event.clientX - tableGesture.startX;
		const dy = event.clientY - tableGesture.startY;
		if (tableGesture.horizontal === null) {
			if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
			tableGesture.horizontal = Math.abs(dx) > Math.abs(dy);
			if (!tableGesture.horizontal) {
				(event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
				tableGesture = null;
				return;
			}
		}
		event.preventDefault();
		tableGesture.moved = true;
		tableGesture.el.scrollLeft = tableGesture.startScroll - dx;
	}

	function onCardPointerUp(event: PointerEvent) {
		if (!tableGesture || event.pointerId !== tableGesture.pointerId) {
			swipe.onPointerUp(event);
			return;
		}
		if (tableGesture.moved) {
			suppressClick = true;
			event.stopPropagation();
			if (suppressTimer) clearTimeout(suppressTimer);
			suppressTimer = setTimeout(() => {
				suppressClick = false;
			}, 50);
		}
		tableGesture = null;
	}

	function onCardPointerCancel(event: PointerEvent) {
		if (!tableGesture || event.pointerId !== tableGesture.pointerId) {
			swipe.onPointerCancel(event);
			return;
		}
		tableGesture = null;
	}

	// Tags live on the swipe surface. When they overflow, keep the press here so
	// the card does not start a swipe; touch/trackpad then use native overflow-x,
	// and a mouse drag pans the row by hand.
	let labelsScrolling = false;
	let labelsScrollMoved = false;
	let labelsStartX = 0;
	let labelsStartY = 0;
	let labelsStartScroll = 0;
	let labelsPointerId: number | null = null;
	let labelsPointerType: string | null = null;

	function labelsOverflowing(el: HTMLElement): boolean {
		return el.scrollWidth > el.clientWidth + 1;
	}

	function onLabelsPointerDown(event: PointerEvent) {
		const el = event.currentTarget as HTMLElement;
		if (!labelsOverflowing(el) || (event.pointerType === 'mouse' && event.button !== 0)) return;
		event.stopPropagation();
		labelsScrolling = true;
		labelsScrollMoved = false;
		labelsStartX = event.clientX;
		labelsStartY = event.clientY;
		labelsStartScroll = el.scrollLeft;
		labelsPointerId = event.pointerId;
		labelsPointerType = event.pointerType;
		if (event.pointerType === 'mouse') {
			el.setPointerCapture(event.pointerId);
		}
	}

	function onLabelsPointerMove(event: PointerEvent) {
		if (!labelsScrolling || event.pointerId !== labelsPointerId) return;
		event.stopPropagation();
		// Touch pans natively via overflow-x; only a mouse drag drives scrollLeft.
		if (labelsPointerType !== 'mouse') return;
		const el = event.currentTarget as HTMLElement;
		const dx = event.clientX - labelsStartX;
		const dy = event.clientY - labelsStartY;
		if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
		if (Math.abs(dy) > Math.abs(dx)) {
			labelsScrolling = false;
			labelsPointerId = null;
			return;
		}
		labelsScrollMoved = true;
		el.scrollLeft = labelsStartScroll - dx;
	}

	function onLabelsPointerUp(event: PointerEvent) {
		if (!labelsScrolling || event.pointerId !== labelsPointerId) {
			labelsPointerId = null;
			return;
		}
		labelsScrolling = false;
		labelsPointerId = null;
		event.stopPropagation();
		if (labelsScrollMoved) {
			suppressClick = true;
			if (suppressTimer) clearTimeout(suppressTimer);
			suppressTimer = setTimeout(() => {
				suppressClick = false;
			}, 50);
		}
	}

	// Enter and Space reach the open button as a click, which bubbles to the card.
	const labelsForNote = $derived(
		note.labels
			.map((id) => notesStore.labelsById.get(id))
			.filter((l): l is NonNullable<typeof l> => !!l)
	);

	const countdown = $derived(note.trashed ? trashCountdown(note.trashedAt, appClock.now) : null);

	let offsetX = $state(0);
	let dragging = $state(false);
	let entering = $state(cardsRiseIn());
	// Safari and Firefox hold the animation of a card that is off the screen until it is
	// scrolled to, and it would come into view see-through: past its time, it is dropped.
	onMount(() => {
		if (!entering) return;
		const timer = setTimeout(() => (entering = false), 400);
		return () => clearTimeout(timer);
	});

	const swipe = createCardSwipe({
		onSwipeLeft: () => {
			if (note.trashed) notesStore.restoreNote(note.id);
			else notesStore.toggleArchive(note.id);
		},
		onSwipeRight: () => {
			if (note.trashed) return;
			notesStore.trashNote(note.id);
		},
		canSwipeLeft: () => !selectionStore.active,
		canSwipeRight: () => !selectionStore.active && !note.trashed,
		setVisual: (s) => {
			offsetX = s.offsetX;
			dragging = s.dragging;
		}
	});

	onDestroy(() => {
		swipe.dispose();
		if (suppressTimer) clearTimeout(suppressTimer);
	});

	const card = $derived(noteCard({ pinned: note.pinned }));
	const hasBodyContent = $derived(
		Boolean((note.body ?? '').trim()) || (note.images?.length ?? 0) > 0
	);
	const titleOnly = $derived(note.title.trim().length > 0 && !hasBodyContent);
	let bodyClipEl = $state<HTMLDivElement | null>(null);
	let bodyInnerEl = $state<HTMLDivElement | null>(null);
	let clipped = $state(false);

	function checkClipped() {
		if (!bodyClipEl || note.secret) {
			clipped = false;
			return;
		}
		clipped =
			bodyClipEl.scrollHeight > bodyClipEl.clientHeight + 1 ||
			bodyClipEl.querySelector('[data-body-truncated]') !== null;
	}

	$effect(() => {
		void note.title;
		void note.body;
		void note.images;
		void note.secret;
		const clip = bodyClipEl;
		const inner = bodyInnerEl;
		checkClipped();
		if (!clip || note.secret || typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver(checkClipped);
		ro.observe(clip);
		if (inner) ro.observe(inner);
		return () => ro.disconnect();
	});
</script>

<!-- The committed search, marked where the card matched it. -->
{#snippet marked(text: string)}
	{#each matchSegments(text, uiStore.search) as segment, index (index)}
		{#if segment.match}<mark class={searchStyles.mark}>
				{segment.text}
			</mark>{:else}{segment.text}{/if}
	{/each}
{/snippet}

<!-- The select check sits astride the card's corner, outside the frame that clips the
     card, so it overlays nothing on the card and moves nothing in it. -->
<div class={noteSelectStyles.cardWrap}>
	<div
		class={cx(card.cardOuter, entering && css({ _motionSafe: { animation: 'cardIn' } }))}
		onanimationend={() => (entering = false)}
	>
		{#if offsetX < 0}
			<div class={card.swipeRestore}>
				{#if note.trashed}
					<RotateCcw size={24} aria-hidden="true" />
				{:else if note.archived}
					<ArchiveRestore size={24} aria-hidden="true" />
				{:else}
					<Archive size={24} aria-hidden="true" />
				{/if}
			</div>
		{:else if offsetX > 0 && !note.trashed}
			<div class={card.swipeTrash}>
				<Trash2 size={24} aria-hidden="true" />
			</div>
		{/if}

		<!-- A press anywhere on the card opens, swipes or drags it; the open button is the
	     keyboard and assistive-technology control, a sibling of the quick actions. -->
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
		<article
			bind:this={cardEl}
			class={cx(
				card.cardBody,
				'group',
				noteSurface({ color: note.color }),
				selected && noteSelectStyles.selected
			)}
			data-selected={selected ? '' : undefined}
			style={cardSwipeStyle(offsetX, dragging)}
			onpointerdown={onCardPointerDown}
			onpointermove={onCardPointerMove}
			onpointerup={onCardPointerUp}
			onpointercancel={onCardPointerCancel}
			onclick={openUnlessDrag}
			oncontextmenu={handleContextMenu}
		>
			<button
				bind:this={openButton}
				type="button"
				class={cardOpenControl}
				aria-label={openNoteLabel(note, appClock.now)}
				data-note-open={note.id}
			></button>

			{#if note.reminder != null}
				<div class={css({ flexShrink: 0 })}>
					<ReminderLabel
						reminder={note.reminder}
						repeat={note.repeat}
						class={noteActionsStyles.topRoom}
					/>
				</div>
			{/if}

			<div class={card.bodyFrame}>
				<!-- A clipped preview fades quietly at its bottom edge; it never traps vertical
			     pan or wheel scrolling meant for the feed. -->
				<div
					bind:this={bodyClipEl}
					class={cx(
						css({
							minH: 0,
							flex: '1',
							overflowX: 'hidden',
							overflowY: 'hidden',
							touchAction: 'pan-y pinch-zoom'
						}),
						clipped &&
							css({
								maskImage: 'linear-gradient(to bottom, black calc(100% - 2.25rem), transparent)',
								WebkitMaskImage:
									'linear-gradient(to bottom, black calc(100% - 2.25rem), transparent)'
							}),
						note.secret && css({ display: 'flex', flexDirection: 'column' })
					)}
					data-card-body-clip
					data-card-clipped={clipped ? '' : undefined}
					data-secret-body={note.secret ? '' : undefined}
				>
					<div
						bind:this={bodyInnerEl}
						class={cx(
							css({ position: 'relative' }),
							note.secret && css({ flex: '1', minH: 0, display: 'flex', flexDirection: 'column' })
						)}
					>
						<div
							class={cx(
								note.secret
									? css({ flex: '1', minH: 0, display: 'flex', flexDirection: 'column' })
									: card.contentPad,
								titleOnly &&
									!note.secret &&
									!labelsForNote.length &&
									!countdown &&
									css({ pb: 'md' })
							)}
						>
							{#if note.title}
								<h3
									class={cx(
										card.title,
										noteActionsStyles.topRoom,
										css({ flexShrink: 0 }),
										titleOnly && !note.secret && css({ mb: 0 }),
										note.secret && css({ px: 'md', pt: 'md', pb: 'sm' })
									)}
								>
									{@render marked(note.title)}
								</h3>
							{/if}
							{#if !titleOnly || note.secret}
								<div
									class={cx(
										css({ position: 'relative' }),
										note.secret &&
											css({
												minH: titleOnly ? 'calc(3rem + 2px)' : '3rem',
												flex: '1',
												overflow: 'hidden'
											})
									)}
								>
									<!-- Hidden for a screen reader, the keyboard and find in page too: they get
									     the caption over it. -->
									<div
										class={note.secret
											? css({
													filter: 'blur(4px)',
													userSelect: 'none',
													h: 'full',
													overflow: 'hidden',
													px: 'md',
													pb: 'md',
													pt: !note.title ? 'sm' : 0
												})
											: undefined}
										data-secret-content={note.secret ? '' : undefined}
										inert={note.secret}
									>
										<NoteBodyDisplay {note} topRoom={!note.title && note.reminder == null} />
									</div>
									{#if note.secret}
										<div
											class={cx(card.hazeOverlay, css({ pointerEvents: 'none', zIndex: 10 }))}
											data-secret-overlay
										>
											<EyeOff
												aria-hidden="true"
												class={css({
													w: '1.5rem',
													h: '1.5rem',
													color: 'scrapscache.textMuted',
													_dark: { filter: 'drop-shadow(0 1px 2px rgb(0 0 0 / 0.35))' }
												})}
											/>
											<span class={secretPreviewCaption}>Preview hidden</span>
										</div>
									{/if}
								</div>
							{/if}
						</div>
						<!-- Every press lands here, so links, photos, canvases and files can
					     never swallow a swipe or start a drag of their own. -->
						<div class={card.shield} data-card-shield aria-hidden="true"></div>
					</div>
				</div>
			</div>

			{#if labelsForNote.length}
				<!-- Gesture strip: when tags overflow, a sideways pan scrolls them instead of swiping the card. -->
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<div
					class={cx(card.labelsRow, 'note-scrollbar-hidden')}
					data-card-hscroll
					onpointerdown={onLabelsPointerDown}
					onpointermove={onLabelsPointerMove}
					onpointerup={onLabelsPointerUp}
					onpointercancel={onLabelsPointerUp}
				>
					{#each labelsForNote as label (label.id)}
						<span class={badge()}>
							{@render marked(label.name)}
						</span>
					{/each}
				</div>
			{/if}

			{#if countdown}
				<p class={trashCountdownRow({ soon: countdown.soon })} data-trash-countdown>
					<Clock class={iconSizeXs} aria-hidden="true" />{countdown.label}
				</p>
			{/if}

			<NoteActionsMenu {note} bind:open={actionsOpen} />
		</article>
	</div>
	<button
		type="button"
		role="checkbox"
		aria-checked={selected}
		aria-label={`Select ${noteName(note)}`}
		class={noteSelectStyles.check}
		data-selecting={selectionStore.active ? '' : undefined}
		data-note-select
		onpointerdown={keepToCheck}
		onclick={toggleSelected}
	>
		{#if selected}<Check size={14} strokeWidth={3} aria-hidden="true" />{/if}
	</button>
</div>
