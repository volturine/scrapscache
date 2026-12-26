<script lang="ts">
	import AppDialog from '../AppDialog.svelte';
	import KanbanCard from '#lib/components/KanbanCard.svelte';
	import KanbanCardBody from '#lib/components/KanbanCardBody.svelte';
	import MenuBackLayer from '#lib/components/MenuBackLayer.svelte';
	import {
		boardNotes,
		BoardNoteFilterAction,
		columnNotes,
		noteFilterLabelIds,
		orderWithCard,
		slotPosition,
		type KanbanColumn
	} from '#lib/kanban.js';
	import { boardColumnStarts, kanbanDrag, type KanbanDropTarget } from '#lib/kanbanDrag.svelte.js';
	import { prefersReducedMotion } from 'svelte/motion';
	import { moveCardToColumn, otherColumnLabels, type MoveTargets } from '#lib/kanbanMove.js';
	import { applyBoardTemplate, BOARD_TEMPLATES, labelNamed } from '#lib/kanbanTemplates.js';
	import { portalToBody } from '#lib/appViewport.js';
	import { layout } from '#lib/layout.svelte.js';
	import { composing } from '#lib/imeEnter.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { kanbanStore } from '#lib/stores/kanban.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { Menu } from '@ark-ui/svelte/menu';
	import { SegmentGroup } from '@ark-ui/svelte/segment-group';
	import { Dialog } from '@ark-ui/svelte/dialog';
	import {
		ArrowLeft,
		ArrowRight,
		Check,
		ChevronDown,
		EllipsisVertical,
		ListFilter,
		Pencil,
		Plus,
		Trash2,
		X
	} from '@lucide/svelte';
	import { flip, type FlipParams } from 'svelte/animate';
	import { onDestroy, tick, untrack } from 'svelte';
	import type { Note } from '#lib/types.js';
	import { css, cx } from 'styled-system/css';
	import { vstack } from 'styled-system/patterns';
	import { iconSizeSm as iconSm, kanbanViewStyles, popover, viewHeading } from '$panda/styles';
	import {
		button,
		dialog,
		iconButton,
		input as inputRecipe,
		menuItem,
		text
	} from 'styled-system/recipes';

	const { openNote } = useEditorActions();
	const k = kanbanViewStyles;
	/**
	 * The board as it is shown. Its note filter leaves out a label deleted since: nothing
	 * would name it, and it would hide every note. The stored board keeps it, so an undone
	 * delete brings the filter back.
	 */
	const board = $derived.by(() => {
		const stored = kanbanStore.activeBoard;
		const labelIds = stored.noteFilter.labelIds.filter((id) => notesStore.labelsById.has(id));
		return { ...stored, noteFilter: { ...stored.noteFilter, labelIds } };
	});
	const unusedTags = $derived(
		notesStore.labels.filter(
			(label) => !board.columns.some((column) => column.labelId === label.id)
		)
	);
	const noteFilter = $derived(kanbanStore.activeBoard.noteFilter);
	/** Names of the labels the note filter acts on; none means the filter is off. */
	const noteFilterNames = $derived(
		noteFilterLabelIds(board).flatMap((id) => notesStore.labelsById.get(id)?.name ?? [])
	);
	const noteFilterActive = $derived(noteFilterNames.length > 0);
	/** How many of the notes on show the filter lets onto the board. */
	const filteredCount = $derived(boardNotes(board, notesStore.activeNotes).length);

	/**
	 * On a phone the board rests on one column at a time, with a tab per column
	 * above it: the lit tab is the column in view, and a tab brings its column up.
	 */
	let activeColumnId = $state<string | null>(null);
	const activeColumn = $derived(
		board.columns.find((column) => column.id === activeColumnId) ?? board.columns[0]
	);
	const tabIds = $props.id();
	const tabId = (column: KanbanColumn) => `${tabIds}-tab-${column.id}`;
	const sectionId = (column: KanbanColumn) => `${tabIds}-column-${column.id}`;
	let boardScroller = $state<HTMLElement>();
	let tabRow = $state<HTMLElement>();

	/** Longest a slide to a column holds the tabs still, should it never arrive. */
	const SLIDE_HOLD_MS = 1000;
	/**
	 * Where a tab sent the board. Until it gets there the lit tab stays on that
	 * column: following the board would light each column it glides past.
	 */
	let slidingTo: number | null = null;
	let slideHold: ReturnType<typeof setTimeout> | undefined;

	/**
	 * Quiet time after the board last moved sideways that counts as it resting. A carried
	 * card turns it column by column, so there it is longer than the pause between two.
	 */
	const REST_MS = 150;
	const REST_CARRYING_MS = 300;
	let restTimer: ReturnType<typeof setTimeout> | undefined;

	function onBoardScroll() {
		followBoard();
		clearTimeout(restTimer);
		restTimer = setTimeout(
			() => {
				// Resting on a column, not held between two by a finger.
				const start = boardScroller && boardColumnStarts(boardScroller)[activeColumnAt()];
				if (start === undefined || !boardScroller) return;
				const max = boardScroller.scrollWidth - boardScroller.clientWidth;
				if (Math.abs(Math.min(start, max) - boardScroller.scrollLeft) <= 2)
					keepColumnInSight(activeColumn);
			},
			kanbanDrag.active ? REST_CARRYING_MS : REST_MS
		);
	}

	const activeColumnAt = () => board.columns.findIndex((column) => column.id === activeColumn?.id);

	/** Less of a column than this at the top of the screen reads as an empty board. */
	const COLUMN_SIGHT_PX = 48;
	/**
	 * The columns share the page's one scroll, so coming from deep in a long column a
	 * short one ends above the screen. Bring the board's top back rather than show nothing.
	 */
	function keepColumnInSight(column: KanbanColumn) {
		if (!layout.narrow || !boardScroller?.clientWidth) return;
		const feed = boardScroller.closest<HTMLElement>('.app-feed');
		const section = document.getElementById(sectionId(column));
		if (!feed || !section || !tabRow) return;
		const top = feed.getBoundingClientRect().top;
		if (section.getBoundingClientRect().bottom >= top + COLUMN_SIGHT_PX) return;
		feed.scrollTop += tabRow.getBoundingClientRect().top - top;
	}

	/** End a slide however it ended — arrived, stopped, or out of time: the tabs follow the board again. */
	function endSlide() {
		clearTimeout(slideHold);
		slidingTo = null;
		followBoard();
	}

	/** Slide the phone board to a column; the tabs then follow the board. */
	function showColumn(column: KanbanColumn, slide = !prefersReducedMotion.current) {
		activeColumnId = column.id;
		const at = board.columns.findIndex((each) => each.id === column.id);
		const left = boardScroller && boardColumnStarts(boardScroller)[at];
		if (left === undefined) return;
		clearTimeout(slideHold);
		slidingTo = left;
		// A slide a swipe interrupts may never arrive, and without a scroll end to
		// say so nothing else would hand the tabs back.
		slideHold = setTimeout(endSlide, SLIDE_HOLD_MS);
		boardScroller?.scrollTo({ left, behavior: slide ? 'smooth' : 'auto' });
		keepColumnInSight(column);
	}

	/** Bring up a column just added, which stands past the end of a phone's screen. */
	async function showNewColumn(column: KanbanColumn | null) {
		if (!column || !layout.narrow) return;
		await tick();
		showColumn(column);
	}

	// A phone turned on its side shows a wide board with less room to scroll. Turned back,
	// the board rests wherever that left it: return to the column whose tab was lit.
	$effect(() => {
		if (!layout.narrow) return;
		untrack(() => {
			if (activeColumnId && boardScroller?.clientWidth) showColumn(activeColumn, false);
		});
	});

	let followFrame = 0;
	/** Light the tab of the column nearest the board's start, wherever a swipe or a drag left it. */
	function followBoard() {
		if (followFrame || !layout.narrow) return;
		followFrame = requestAnimationFrame(() => {
			followFrame = 0;
			// A board out of sight (a search or another view is on show) measures nothing.
			if (!boardScroller?.clientWidth) return;
			const left = boardScroller.scrollLeft;
			const max = boardScroller.scrollWidth - boardScroller.clientWidth;
			if (slidingTo !== null) {
				if (Math.abs(Math.min(slidingTo, max) - left) > 1) return;
				clearTimeout(slideHold);
				slidingTo = null;
			}
			// The last columns cannot reach the start; at the end of the board they count as there.
			const distances = boardColumnStarts(boardScroller).map((start) =>
				Math.abs(Math.min(start, max) - left)
			);
			const nearest = board.columns[distances.indexOf(Math.min(...distances))];
			if (nearest) activeColumnId = nearest.id;
		});
	}
	onDestroy(() => {
		cancelAnimationFrame(followFrame);
		clearTimeout(slideHold);
		clearTimeout(restTimer);
	});

	// Keep the lit tab in sight in its own row, without moving the page around it.
	// A carried card leaves the row to the drag, which runs it along itself.
	$effect(() => {
		const id = activeColumn?.id;
		if (!layout.narrow || !tabRow || !id || kanbanDrag.active) return;
		const tab = tabRow.querySelector<HTMLElement>(`[data-kanban-column="${CSS.escape(id)}"]`);
		if (!tab) return;
		const row = tabRow.getBoundingClientRect();
		const box = tab.getBoundingClientRect();
		if (box.left < row.left) tabRow.scrollLeft -= row.left - box.left;
		else if (box.right > row.right) tabRow.scrollLeft += box.right - row.right;
	});

	/** One tab stop: the arrows, Home and End move between the tabs and bring each column up. */
	function onTabKeydown(event: KeyboardEvent, column: KanbanColumn) {
		const at = board.columns.indexOf(column);
		const last = board.columns.length - 1;
		const to =
			event.key === 'ArrowRight'
				? Math.min(at + 1, last)
				: event.key === 'ArrowLeft'
					? Math.max(at - 1, 0)
					: event.key === 'Home'
						? 0
						: event.key === 'End'
							? last
							: at;
		if (to === at && !['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
		event.preventDefault();
		const next = board.columns[to];
		showColumn(next);
		(event.currentTarget as HTMLElement).parentElement
			?.querySelector<HTMLElement>(`#${CSS.escape(tabId(next))}`)
			?.focus();
	}

	const draggedNote = $derived(
		kanbanDrag.noteId ? notesStore.notes.find((note) => note.id === kanbanDrag.noteId) : undefined
	);

	const draggedFrom = $derived(
		board.columns.find((column) => column.id === kanbanDrag.sourceColumnId)
	);

	onDestroy(() => kanbanDrag.cancel());
	// The board stays mounted out of sight: a card is not carried on over what covers it.
	$effect(() => {
		if (uiStore.view !== 'kanban' || uiStore.searching || uiStore.labelsOpen || uiStore.paletteOpen)
			kanbanDrag.cancel();
	});

	let boardTrigger = $state<HTMLElement | null>(null);
	let deleteCancel = $state<HTMLButtonElement | null>(null);
	let renamingBoard = $state(false);
	let boardName = $state('');
	let boardMenuOpen = $state(false);
	let pendingDelete = $state(false);
	let noteFilterOpen = $state(false);
	let filterPanel = $state<HTMLElement>();
	let tagPickerOpen = $state(false);
	/** The "New label…" prompt from the add-column menu and the starter panel. */
	let newLabelOpen = $state(false);
	let newLabelName = $state('');
	let newLabelInput = $state<HTMLInputElement | null>(null);
	/** Anchored to the top, so a phone keyboard never covers the field or Create. */
	const newLabelDialog = dialog({ presentation: 'appOverlay' });
	/** The column whose label is being renamed from its menu. */
	let renamingColumn = $state<KanbanColumn | null>(null);
	let renameName = $state('');
	/** The name the dialog opened with: left as it was, it is no rename, whatever a sync brought. */
	let renameFrom = '';
	let renameInput = $state<HTMLInputElement | null>(null);
	let renameTaken = $state(false);

	function startRenameLabel(column: KanbanColumn) {
		renameTaken = false;
		renameName = renameFrom = columnName(column);
		renamingColumn = column;
	}

	function commitRenameLabel() {
		const column = renamingColumn;
		const name = (renameInput?.value ?? renameName).trim();
		if (column && column.labelId !== null && name && name !== renameFrom) {
			renameTaken = !notesStore.renameLabel(column.labelId, name);
			if (renameTaken) return;
		}
		renamingColumn = null;
	}

	/** Whether a label column can shift that way: Unsorted stays first, the ends stay ends. */
	function canMoveColumn(column: KanbanColumn, direction: -1 | 1): boolean {
		const at = board.columns.indexOf(column);
		const to = at + direction;
		return (
			column.labelId !== null &&
			to > 0 &&
			to < board.columns.length &&
			board.columns[to].labelId !== null
		);
	}

	/** A column whose label was deleted: it holds nothing and takes nothing. */
	function isDead(column: KanbanColumn): boolean {
		return column.labelId !== null && !notesStore.labelsById.has(column.labelId);
	}

	/** Take a column off the board, handing keyboard focus on to the one that takes its place. */
	async function removeColumn(column: KanbanColumn) {
		const at = board.columns.indexOf(column);
		kanbanStore.removeTagColumn(board.id, column.id);
		await tick();
		const next = board.columns[at] ?? board.columns[at - 1];
		const control =
			document.getElementById(sectionId(next))?.querySelector<HTMLElement>('[data-column-menu]') ??
			document.querySelector<HTMLElement>('[data-add-column]');
		control?.focus({ preventScroll: true });
	}

	/** Move a card to another column, and follow it there on a phone. */
	function moveCard(
		noteId: string,
		source: KanbanColumn,
		destination: KanbanColumn,
		order: string[]
	) {
		const labels = notesStore.notes.find((note) => note.id === noteId)?.labels ?? [];
		// A card that also sits in another column leaves this one without reaching Unsorted.
		const lands =
			destination.labelId !== null ||
			otherColumnLabels(board.id, labels, source, destination).length === 0;
		moveCardToColumn({
			boardId: board.id,
			noteId,
			source,
			destination,
			order,
			message: lands ? `Moved to ${columnName(destination)}` : `Removed from ${columnName(source)}`
		});
		if (layout.narrow && lands) showColumn(destination);
	}

	/** The card's menu lists the board's columns; picking one moves it there, at the end. */
	function moveTargets(column: KanbanColumn, noteId: string): MoveTargets {
		return {
			columns: board.columns
				.filter((candidate) => !isDead(candidate))
				.map((candidate) => ({ id: candidate.id, name: columnName(candidate) })),
			current: column.id,
			onMove: async (columnId) => {
				const destination = board.columns.find((candidate) => candidate.id === columnId);
				if (!destination || destination.id === column.id) return;
				moveCard(
					noteId,
					column,
					destination,
					orderWithCard(board, destination, notesStore.activeNotes, noteId, Infinity)
				);
				// The menu went with the card's old place; keyboard focus follows the card.
				await tick();
				const card = `[data-kanban-card="${CSS.escape(noteId)}"] article > button`;
				(
					document.getElementById(sectionId(destination))?.querySelector<HTMLElement>(card) ??
					boardScroller?.querySelector<HTMLElement>(card)
				)?.focus({ preventScroll: true });
			}
		};
	}
	/** A board with only its Backlog: the first run, where the panel explains and offers a start. */
	const noLabelColumns = $derived(board.columns.every((column) => column.labelId === null));

	function openNewLabel() {
		tagPickerOpen = false;
		newLabelName = '';
		newLabelOpen = true;
	}

	/** Make the typed label and give the board a column for it; an existing name is reused. */
	function createLabelColumn() {
		// The field's own value: a fast tap on Create can land before the binding settles.
		const name = (newLabelInput?.value ?? newLabelName).trim();
		if (!name) return;
		const label = labelNamed(name);
		if (label) void showNewColumn(kanbanStore.addTagColumn(board.id, label.id));
		newLabelOpen = false;
		newLabelName = '';
	}

	const menuItemClass = menuItem({ density: 'compact' });
	const noteFilterActions = [
		{ action: BoardNoteFilterAction.Keep, title: 'Show only' },
		{ action: BoardNoteFilterAction.Remove, title: 'Hide' }
	];
	const d = dialog({ size: 'sm' });

	/** The board that the rename, question, dialog or menu now open is about. */
	let openedFor = untrack(() => board.id);

	function resetBoardUi() {
		openedFor = board.id;
		boardMenuOpen = false;
		renamingBoard = false;
		pendingDelete = false;
		newLabelOpen = false;
		noteFilterOpen = false;
		tagPickerOpen = false;
		activeColumnId = null;
		boardScroller?.scrollTo({ left: 0 });
	}

	// Another window or device can delete the board on show, and another one takes its
	// place. What was open for the first must not go on to act on the second.
	$effect.pre(() => {
		if (board.id === openedFor) return;
		untrack(() => {
			kanbanDrag.cancel();
			// The rename field and the filter panel take the keyboard focus in them along.
			if (renamingBoard || filterPanel?.contains(document.activeElement)) void endRename(false);
			resetBoardUi();
		});
	});

	function selectBoard(id: string) {
		kanbanStore.selectBoard(id);
		resetBoardUi();
	}

	function createBoard() {
		kanbanStore.createBoard();
		resetBoardUi();
		startRename();
	}

	function startRename() {
		boardName = board.name;
		renamingBoard = true;
	}

	/** Focus once the menu has closed and handed focus back, so it cannot steal it. */
	function focusAndSelect(node: HTMLInputElement) {
		const frame = requestAnimationFrame(() => {
			node.focus({ preventScroll: true });
			node.select();
		});
		return () => cancelAnimationFrame(frame);
	}

	function commitBoardName() {
		if (!renamingBoard) return;
		renamingBoard = false;
		const next = boardName.trim();
		if (next && next !== board.name) kanbanStore.renameBoard(board.id, next);
	}

	/** Enter and Escape end the rename with the field in focus: hand it to the board's button. */
	async function endRename(commit: boolean) {
		if (commit) commitBoardName();
		else renamingBoard = false;
		await tick();
		boardTrigger?.focus({ preventScroll: true });
	}

	function confirmDeleteBoard() {
		pendingDelete = false;
		resetBoardUi();
		kanbanStore.deleteBoard(board.id);
	}

	function columnName(column: KanbanColumn): string {
		if (column.labelId === null) return 'Unsorted';
		return notesStore.labels.find((label) => label.id === column.labelId)?.name ?? 'Deleted label';
	}

	function addTagColumn(labelId: string) {
		if (!labelId) return;
		void showNewColumn(kanbanStore.addTagColumn(board.id, labelId));
		tagPickerOpen = false;
	}

	function setNoteFilterAction(action: BoardNoteFilterAction) {
		kanbanStore.setNoteFilter(board.id, { action, labelIds: [...noteFilter.labelIds] });
	}

	function toggleNoteFilterLabel(labelId: string) {
		const labelIds = noteFilter.labelIds.includes(labelId)
			? noteFilter.labelIds.filter((id) => id !== labelId)
			: [...noteFilter.labelIds, labelId];
		kanbanStore.setNoteFilter(board.id, { action: noteFilter.action, labelIds });
	}

	function clearNoteFilter() {
		kanbanStore.setNoteFilter(board.id, { action: noteFilter.action, labelIds: [] });
	}

	function noteFilterSummary(): string {
		if (!noteFilterActive) return 'All notes. Pick labels to filter.';
		const names = noteFilterNames.join(', ');
		return noteFilter.action === BoardNoteFilterAction.Keep
			? `Only notes with ${names}`
			: `All notes except ${names}`;
	}

	/**
	 * The cards a column shows while a drag is in flight, plus the slot the
	 * carried one would drop into. The slot is an item of its own so the whole
	 * column glides as one when the preview moves.
	 *
	 * The carried card stays in the list, only hidden. Touch events are
	 * dispatched at whatever the touch started on for the life of the gesture,
	 * so unmounting that card would cut the drag off from the document: the move
	 * never reaches the guard that keeps the page from scrolling, and the
	 * browser cancels the pointer mid-drag — the note snapping back to where it
	 * came from. Hidden, it keeps no space and no hit area, but stays connected.
	 */
	type ColumnItem = { key: string; note: Note | null; index: number; carried: boolean };

	function columnItems(column: KanbanColumn): ColumnItem[] {
		let index = 0;
		const items: ColumnItem[] = columnNotes(board, column, notesStore.activeNotes).map((note) => {
			// A card in two columns leaves only the one it was picked up from.
			const carried = note.id === kanbanDrag.noteId && column.id === kanbanDrag.sourceColumnId;
			// Only the cards still on show are numbered: that is what a drop aims at.
			return { key: note.id, note, index: carried ? -1 : index++, carried };
		});
		const slot = kanbanDrag.target?.columnId === column.id ? kanbanDrag.target.index : -1;
		if (slot >= 0) {
			const at = slotPosition(
				items.map((item) => item.carried),
				slot
			);
			items.splice(at, 0, { key: 'drop-slot', note: null, index: slot, carried: false });
		}
		return items;
	}

	/**
	 * flip, except on the carried card: it is hidden, so it measures zero and
	 * would animate to a NaN transform. Nothing to move — it is not on show.
	 */
	function cardFlip(node: Element, rects: { from: DOMRect; to: DOMRect }, params: FlipParams) {
		if (!rects.from.width || !rects.to.width) return {};
		return flip(node, rects, params);
	}

	function dropCard(noteId: string, sourceColumnId: string, target: KanbanDropTarget | null) {
		// Reached from the drag controller, never from the card's own list item, so
		// it may only touch board-level state.
		if (!target) return;
		const destination = board.columns.find((column) => column.id === target.columnId);
		if (!destination) return;
		const at = columnNotes(board, destination, notesStore.activeNotes).findIndex(
			(note) => note.id === noteId
		);
		const reorder = target.columnId === sourceColumnId;
		// Put back where it was: storing that would fix the whole column's order by hand.
		if (reorder && at === target.index) return;
		// The slot counts the cards on show. A copy of this card already in the column is
		// one of them, and is not there to count once the card takes its new place.
		const index = !reorder && at !== -1 && at < target.index ? target.index - 1 : target.index;
		const order = orderWithCard(board, destination, notesStore.activeNotes, noteId, index);
		const source = board.columns.find((column) => column.id === sourceColumnId);
		// A reorder within one column changes no label, so it is not recorded.
		if (reorder || !source) {
			kanbanStore.placeCard(board.id, noteId, sourceColumnId, target.columnId, order);
			return;
		}
		// Dropped on a tab or the column peeking at the edge, this brings that column up.
		moveCard(noteId, source, destination, order);
	}
</script>

<!-- The first run: say what columns are, and offer a start. -->
{#snippet starterPanel()}
	<section class={k.starter} aria-labelledby="kanban-starter-title">
		<h2 id="kanban-starter-title" class={k.starterTitle}>Boards group your notes by label</h2>
		<p class={k.starterText}>
			Each column is a label. Moving a card to a column puts that label on the note.
		</p>
		<div class={k.starterChoices}>
			{#each BOARD_TEMPLATES as template (template.id)}
				<button
					type="button"
					class={button({ variant: 'secondary', size: 'md' })}
					onclick={() => applyBoardTemplate(board.id, template.names)}
				>
					{template.names.join(' · ')}
				</button>
			{/each}
			<button
				type="button"
				class={button({ variant: 'ghost', size: 'md' })}
				onclick={() => (tagPickerOpen = true)}
			>
				Choose from my labels…
			</button>
		</div>
	</section>
{/snippet}

<!-- A label column from the labels not yet on the board, or a new one. -->
{#snippet addColumnMenu(compact: boolean)}
	<Menu.Root bind:open={tagPickerOpen} positioning={{ placement: 'bottom-start' }}>
		<MenuBackLayer />
		<Menu.Trigger
			class={compact
				? cx(button({ variant: 'dashed', size: 'md' }), k.addColCompact)
				: button({ variant: 'dashed', size: 'md' })}
			aria-label="Add a label column"
			data-add-column
		>
			{#if compact}
				<Plus size={16} aria-hidden="true" />
			{:else}
				<span>+ Add label column</span>
				<ChevronDown size={14} aria-hidden="true" />
			{/if}
		</Menu.Trigger>
		<Menu.Positioner class={compact ? k.tagPickerPositionerCompact : k.tagPickerPositioner}>
			<Menu.Content
				class={cx(popover, k.tagPickerContent, compact && k.tagPickerContentCompact)}
				aria-label="Add a label column"
			>
				<Menu.Item value="new-label" onSelect={openNewLabel} class={menuItemClass}>
					<Plus class={iconSm} aria-hidden="true" />
					New label…
				</Menu.Item>
				{#each unusedTags as label (label.id)}
					<Menu.Item value={label.id} onSelect={() => addTagColumn(label.id)} class={menuItemClass}>
						<span class={k.boardMenuName}>{label.name}</span>
					</Menu.Item>
				{/each}
			</Menu.Content>
		</Menu.Positioner>
	</Menu.Root>
{/snippet}

<div class={k.page}>
	<h1 class={viewHeading}>Kanban</h1>
	<div class={k.controls}>
		{#if renamingBoard}
			<input
				{@attach focusAndSelect}
				bind:value={boardName}
				type="text"
				aria-label="Board name"
				placeholder="Untitled board"
				enterkeyhint="done"
				class={cx(inputRecipe({ variant: 'unstyled' }), k.boardInput)}
				onblur={commitBoardName}
				onkeydown={(event) => {
					if (event.key === 'Enter' && !composing(event)) {
						// Focus moves on during this key, which must not press the button it lands on.
						event.preventDefault();
						void endRename(true);
					}
					if (event.key === 'Escape') void endRename(false);
				}}
			/>
		{:else}
			<Menu.Root bind:open={boardMenuOpen} positioning={{ placement: 'bottom-start' }}>
				<MenuBackLayer />
				<Menu.Trigger
					bind:ref={boardTrigger}
					class={k.boardTrigger}
					aria-label={`Board: ${board.name}`}
				>
					<span class={k.boardName}>{board.name}</span>
					<ChevronDown class={k.boardChevron} aria-hidden="true" />
				</Menu.Trigger>
				<Menu.Positioner>
					<Menu.Content class={cx(popover, k.boardMenuContent)} aria-label="Boards">
						<Menu.ItemGroup>
							<Menu.ItemGroupLabel class={k.boardMenuGroupLabel}>Boards</Menu.ItemGroupLabel>
							{#each kanbanStore.boards as choice (choice.id)}
								<Menu.Item
									value={`board:${choice.id}`}
									onSelect={() => selectBoard(choice.id)}
									class={menuItemClass}
								>
									<span class={k.boardMenuName}>{choice.name}</span>
									{#if choice.id === board.id}
										<Check class={k.boardMenuCheck} aria-label="Current board" />
									{/if}
								</Menu.Item>
							{/each}
						</Menu.ItemGroup>
						<Menu.Separator class={k.boardMenuSeparator} />
						<Menu.Item value="new" onSelect={createBoard} class={menuItemClass}>
							<Plus class={iconSm} aria-hidden="true" />
							New board
						</Menu.Item>
						<Menu.Item value="rename" onSelect={startRename} class={menuItemClass}>
							<Pencil class={iconSm} aria-hidden="true" />
							Rename board
						</Menu.Item>
						<Menu.Item
							value="delete"
							onSelect={() => (pendingDelete = true)}
							class={cx(menuItemClass, k.boardMenuDanger)}
						>
							<Trash2 class={iconSm} aria-hidden="true" />
							Delete board
						</Menu.Item>
					</Menu.Content>
				</Menu.Positioner>
			</Menu.Root>
		{/if}
		<button
			type="button"
			class={cx(
				iconButton({ variant: 'ghost', size: 'sm' }),
				k.boardFilterTrigger,
				noteFilterActive && k.filterActive
			)}
			onclick={() => (noteFilterOpen = !noteFilterOpen)}
			aria-expanded={noteFilterOpen}
			aria-label={noteFilterActive ? 'Board filter (on)' : 'Board filter'}
			title={noteFilterActive ? 'Board filter (on)' : 'Board filter'}
		>
			<ListFilter class={iconSm} aria-hidden="true" />
		</button>
		{#if layout.narrow && kanbanDrag.active}
			<p class={k.columnTabHint}>Drop on a column to move the note</p>
		{/if}
	</div>

	{#if noteFilterOpen}
		<div
			class={k.boardFilterGroup}
			role="group"
			aria-label="Board filter options"
			bind:this={filterPanel}
		>
			<div class={k.filterHeader}>
				<SegmentGroup.Root
					value={noteFilter.action}
					onValueChange={(details) => {
						if (details.value) setNoteFilterAction(details.value as BoardNoteFilterAction);
					}}
					class={k.actionSegment}
					aria-label="What the selected labels do"
				>
					{#each noteFilterActions as option (option.action)}
						<SegmentGroup.Item value={option.action} class={k.actionSegmentItem}>
							<SegmentGroup.ItemText>{option.title}</SegmentGroup.ItemText>
							<SegmentGroup.ItemHiddenInput />
						</SegmentGroup.Item>
					{/each}
				</SegmentGroup.Root>
				{#if noteFilterActive}
					<button
						type="button"
						class={button({ variant: 'ghost', size: 'xs' })}
						onclick={clearNoteFilter}
					>
						Clear
					</button>
				{/if}
			</div>
			{#if unusedTags.length > 0}
				<div class={k.filterChips} role="group" aria-label="Board filter labels">
					{#each unusedTags as label (label.id)}
						<button
							type="button"
							class={k.filterChip}
							aria-pressed={noteFilter.labelIds.includes(label.id)}
							onclick={() => toggleNoteFilterLabel(label.id)}
						>
							{label.name}
						</button>
					{/each}
				</div>
			{:else}
				<p class={k.explain}>Every label is a column; there is nothing else to filter by.</p>
			{/if}
			<div class={k.filterFoot}>
				<p class={k.filterSummary} title={noteFilterSummary()}>
					{noteFilterSummary()}
				</p>
				<span class={k.filterCount} data-board-filter-count>
					{filteredCount} of {notesStore.activeNotes.length} notes
				</span>
			</div>
		</div>
	{/if}

	{#if layout.narrow}
		<!-- A tab per column: it lights for the column in view, brings its column up, and
		     takes a carried card like a column does, with an empty list to land in. -->
		<div class={k.phoneTabsRow} data-kanban-keep-clear>
			<!-- The add button leads the row: at its end it sat over the chips scrolling under it. -->
			{@render addColumnMenu(true)}
			<div
				class={k.columnTabs}
				role="toolbar"
				aria-label="Columns"
				data-kanban-tabs
				bind:this={tabRow}
			>
				{#each board.columns as column (column.id)}
					<button
						type="button"
						id={tabId(column)}
						class={k.columnTab}
						aria-current={activeColumn?.id === column.id ? 'true' : undefined}
						aria-controls={sectionId(column)}
						tabindex={activeColumn?.id === column.id ? 0 : -1}
						data-kanban-column={column.id}
						data-kanban-tab
						data-drop-target={kanbanDrag.target?.columnId === column.id ? '' : undefined}
						onclick={() => showColumn(column)}
						onkeydown={(event) => onTabKeydown(event, column)}
					>
						{columnName(column)}
						<span class={k.colCount}>
							{columnNotes(board, column, notesStore.activeNotes).length}
						</span>
						{#if !isDead(column)}
							<span data-kanban-list hidden></span>
						{/if}
					</button>
				{/each}
			</div>
		</div>
		{#if noLabelColumns}
			<div class={k.starterPhone}>{@render starterPanel()}</div>
		{/if}
	{/if}

	<div
		class={['kanban-columns', k.columnsContainer]}
		bind:this={boardScroller}
		onscroll={onBoardScroll}
		onscrollend={endSlide}
	>
		<div class={k.columnsTrack}>
			{#each board.columns as column (column.id)}
				{@const items = columnItems(column)}
				<section
					data-kanban-column={column.id}
					class={[k.column, kanbanDrag.target?.columnId === column.id && k.columnTarget]}
					aria-label={`${columnName(column)} ${column.labelId === null ? 'Kanban' : 'label'} column`}
					id={sectionId(column)}
				>
					<div class={k.colHeader}>
						<div class={k.colTitleGroup}>
							<h2 class={k.colTitle}>
								{columnName(column)}
								<span class={k.colCount} data-column-count>
									{items.filter((item) => item.note && !item.carried).length}
								</span>
							</h2>
						</div>
						{#if column.labelId !== null}
							<Menu.Root positioning={{ placement: 'bottom-end' }} lazyMount unmountOnExit>
								<MenuBackLayer />
								<Menu.Trigger
									class={iconButton({ variant: 'ghost', size: 'compact' })}
									aria-label={`${columnName(column)} column actions`}
									title="Column actions"
									data-column-menu
								>
									<EllipsisVertical class={iconSm} aria-hidden="true" />
								</Menu.Trigger>
								<Menu.Positioner>
									<Menu.Content
										class={cx(popover, k.colMenuContent)}
										aria-label={`${columnName(column)} column actions`}
									>
										<Menu.Item
											value="rename"
											onSelect={() => startRenameLabel(column)}
											class={menuItemClass}
										>
											<Pencil class={iconSm} aria-hidden="true" />
											Rename label…
										</Menu.Item>
										<Menu.Item
											value="left"
											disabled={!canMoveColumn(column, -1)}
											onSelect={() => kanbanStore.moveColumn(board.id, column.id, -1)}
											class={menuItemClass}
										>
											<ArrowLeft class={iconSm} aria-hidden="true" />
											Move left
										</Menu.Item>
										<Menu.Item
											value="right"
											disabled={!canMoveColumn(column, 1)}
											onSelect={() => kanbanStore.moveColumn(board.id, column.id, 1)}
											class={menuItemClass}
										>
											<ArrowRight class={iconSm} aria-hidden="true" />
											Move right
										</Menu.Item>
										<Menu.Separator class={k.boardMenuSeparator} />
										<Menu.Item
											value="remove"
											onSelect={() => removeColumn(column)}
											class={menuItemClass}
										>
											<X class={iconSm} aria-hidden="true" />
											Remove column
										</Menu.Item>
										<p class={k.colMenuCaption}>The label and its notes stay.</p>
									</Menu.Content>
								</Menu.Positioner>
							</Menu.Root>
						{/if}
					</div>

					<!-- Positioned: card offsets are measured against this list while dragging. -->
					<div class={k.cardsList} data-kanban-list={isDead(column) ? undefined : ''}>
						{#each items as item (item.key)}
							<!-- Cards and the drop slot share one animated element, so the whole
							     column glides when the preview moves between slots. -->
							<div
								data-kanban-card={item.note?.id}
								data-kanban-carried={item.carried ? '' : undefined}
								data-kanban-slot={item.note ? undefined : ''}
								hidden={item.carried}
								class={item.note ? undefined : k.dropSlot}
								style={item.note ? undefined : `height: ${kanbanDrag.height}px`}
								animate:cardFlip={{ duration: 160 }}
							>
								{#if item.note}
									<KanbanCard
										note={item.note}
										columnId={column.id}
										columnLabelId={column.labelId}
										index={item.index}
										onOpen={openNote}
										onDrop={dropCard}
										moveTo={moveTargets(column, item.note.id)}
									/>
								{/if}
							</div>
						{/each}
						{#if items.every((item) => item.carried) && !isDead(column)}
							<div class={k.emptyDrop}>Drop a note here</div>
						{/if}
					</div>
				</section>
			{/each}

			<!-- On a phone these sit above the board instead (see the tabs). -->
			{#if noLabelColumns && !layout.narrow}
				{@render starterPanel()}
			{/if}
			{#if !layout.narrow}
				<div class={k.addColWrap}>
					{@render addColumnMenu(false)}
				</div>
			{/if}
		</div>
	</div>
</div>

{#if newLabelOpen}
	<AppDialog open onClose={() => (newLabelOpen = false)} classes={newLabelDialog}>
		<form
			onsubmit={(event) => {
				event.preventDefault();
				createLabelColumn();
			}}
		>
			<div class={newLabelDialog.header}>
				<Dialog.Title class={newLabelDialog.title}>New label column</Dialog.Title>
			</div>
			<div class={newLabelDialog.body}>
				<p class={newLabelDialog.description}>
					The label is created and gets a column on this board.
				</p>
				<input
					{@attach focusAndSelect}
					bind:this={newLabelInput}
					bind:value={newLabelName}
					type="text"
					aria-label="Label name"
					placeholder="Label name"
					enterkeyhint="done"
					class={cx(inputRecipe({ variant: 'outline', size: 'md' }), k.newLabelInput)}
				/>
				<div class={newLabelDialog.footer}>
					<button
						type="button"
						onclick={() => (newLabelOpen = false)}
						class={button({ variant: 'quiet', size: 'md' })}
					>
						Cancel
					</button>
					<!-- A touch press must not blur the field: the keyboard would start closing. -->
					<button
						type="submit"
						disabled={!newLabelName.trim()}
						onpointerdown={(event) => {
							if (event.pointerType === 'touch') event.preventDefault();
						}}
						class={button({ variant: 'primary', size: 'md' })}
					>
						Create label
					</button>
				</div>
			</div>
		</form>
	</AppDialog>
{/if}

{#if renamingColumn}
	<AppDialog open onClose={() => (renamingColumn = null)} classes={newLabelDialog}>
		<form
			onsubmit={(event) => {
				event.preventDefault();
				commitRenameLabel();
			}}
		>
			<div class={newLabelDialog.header}>
				<Dialog.Title class={newLabelDialog.title}>Rename label</Dialog.Title>
			</div>
			<div class={newLabelDialog.body}>
				<p class={newLabelDialog.description}>
					The column and every note with this label take the new name.
				</p>
				<input
					{@attach focusAndSelect}
					bind:this={renameInput}
					bind:value={renameName}
					oninput={() => (renameTaken = false)}
					type="text"
					aria-label="Label name"
					placeholder="Label name"
					enterkeyhint="done"
					class={cx(inputRecipe({ variant: 'outline', size: 'md' }), k.newLabelInput)}
				/>
				{#if renameTaken}
					<p class={cx(text({ tone: 'danger' }), k.renameError)} role="alert">
						You already have a label with this name.
					</p>
				{/if}
				<div class={newLabelDialog.footer}>
					<button
						type="button"
						onclick={() => (renamingColumn = null)}
						class={button({ variant: 'quiet', size: 'md' })}
					>
						Cancel
					</button>
					<button
						type="submit"
						disabled={!renameName.trim()}
						onpointerdown={(event) => {
							if (event.pointerType === 'touch') event.preventDefault();
						}}
						class={button({ variant: 'primary', size: 'md' })}
					>
						Rename
					</button>
				</div>
			</div>
		</form>
	</AppDialog>
{/if}

{#if draggedNote}
	<!-- Portalled to the document: clientX/clientY are viewport coordinates, and
	     the app viewport is a transformed containing block that would shift them. -->
	<div
		{@attach portalToBody}
		class={k.dragGhost}
		style="width: {kanbanDrag.width}px; transform: translate3d({kanbanDrag.x}px, {kanbanDrag.y}px, 0);"
		aria-hidden="true"
	>
		<div class={k.dragGhostCard} data-lifted={kanbanDrag.lifted}>
			<KanbanCardBody note={draggedNote} hideLabelId={draggedFrom?.labelId} />
		</div>
	</div>
{/if}

{#if pendingDelete}
	<AppDialog
		open
		onClose={() => (pendingDelete = false)}
		initialFocusEl={() => deleteCancel}
		classes={{
			portal: css({ position: 'absolute', inset: 0, zIndex: 80 }),
			backdrop: d.backdrop,
			positioner: k.deletePositioner,
			panel: d.panel
		}}
	>
		<Dialog.Title class={d.title}>Delete “{board.name}”?</Dialog.Title>
		<p class={d.description}>
			{#if kanbanStore.boards.length === 1}
				Its columns and card order will be removed and a new empty board created. Your notes and
				labels stay as they are.
			{:else}
				Its columns and card order will be removed. Your notes and labels stay as they are.
			{/if}
		</p>
		<div class={vstack({ gap: 'sm', mt: 'lg' })}>
			<button
				type="button"
				onclick={confirmDeleteBoard}
				class={button({ variant: 'destructive', size: 'md' })}
			>
				Delete board
			</button>
			<button
				bind:this={deleteCancel}
				type="button"
				onclick={() => (pendingDelete = false)}
				class={button({ variant: 'ghost', size: 'md' })}
			>
				Cancel
			</button>
		</div>
	</AppDialog>
{/if}
