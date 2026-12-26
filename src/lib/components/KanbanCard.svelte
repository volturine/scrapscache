<script lang="ts">
	import { kanbanDrag, type KanbanDropTarget } from '#lib/kanbanDrag.svelte.js';
	import type { Note } from '#lib/types.js';
	import KanbanCardBody from './KanbanCardBody.svelte';
	import NoteActionsMenu from './NoteActionsMenu.svelte';
	import type { MoveTargets } from '#lib/kanbanMove.js';
	import { appClock } from '#lib/appClock.svelte.js';
	import { openNoteLabel } from '#lib/noteName.js';
	import { css, cx } from 'styled-system/css';
	import { cardOpenControl } from '$panda/styles';

	let {
		note,
		columnId,
		columnLabelId = null,
		index,
		onOpen,
		onDrop,
		moveTo
	}: {
		note: Note;
		columnId: string;
		/** The column's label, left off the card's chips. */
		columnLabelId?: string | null;
		/** Slot this card occupies now, so a pick-up opens the gap where it stood. */
		index: number;
		onOpen: (id: string) => void;
		onDrop: (noteId: string, columnId: string, target: KanbanDropTarget | null) => void;
		/** The other columns, for the "…" menu's Move to; a drag is not the only way. */
		moveTo?: MoveTargets;
	} = $props();

	let card = $state<HTMLElement | null>(null);
	let openButton = $state<HTMLButtonElement | null>(null);
	/** The "…" menu; a right-click or long-press opens the same one. */
	let actionsOpen = $state(false);

	function press(event: PointerEvent) {
		if (!card) return;
		kanbanDrag.press(event, { noteId: note.id, columnId, card, index, onDrop });
	}

	function open() {
		// Releasing a drag still raises a click; that one must not open the note.
		if (kanbanDrag.suppressedClick) return;
		// The open control holds focus while the note is open, so closing it returns here.
		openButton?.focus({ preventScroll: true });
		onOpen(note.id);
	}

	function showActions(event: MouseEvent) {
		event.preventDefault();
		event.stopPropagation();
		actionsOpen = true;
	}
</script>

<!-- A press anywhere on the card opens or drags it; the open button is the keyboard and
     assistive-technology control, a sibling of the quick actions. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<article
	bind:this={card}
	class={cx(
		'group',
		css({
			position: 'relative',
			cursor: 'grab',
			rounded: 'card',
			transition: 'box-shadow 150ms ease, transform 150ms ease',
			_hoverable: { boxShadow: 'md', transform: 'translateY(-1px)' },
			_active: { cursor: 'grabbing' }
		})
	)}
	onpointerdown={press}
	ondragstart={(event) => event.preventDefault()}
	onclick={open}
	oncontextmenu={showActions}
>
	<KanbanCardBody {note} shield hideLabelId={columnLabelId} />
	<button
		bind:this={openButton}
		type="button"
		data-note-open={note.id}
		class={cardOpenControl}
		aria-label={openNoteLabel(note, appClock.now)}
	></button>
	<NoteActionsMenu {note} bind:open={actionsOpen} {moveTo} />
</article>
