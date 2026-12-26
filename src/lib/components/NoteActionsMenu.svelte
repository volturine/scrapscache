<script lang="ts">
	import type { MoveTargets } from '#lib/kanbanMove.js';
	// Every action a card offers, behind one visible "…" on the card. A right-click
	// or long-press opens the same menu. The card owns when it opens; this owns
	// what the actions do and when they close.
	import {
		noteActionsStyles as styles,
		pickerDialogStyles as picker,
		popover
	} from '$panda/styles';
	import { css, cx } from 'styled-system/css';
	import { iconButton, menuItem } from 'styled-system/recipes';
	import { Menu } from '@ark-ui/svelte/menu';
	import { getAppOverlayHost, portalToAppOverlay } from '#lib/appViewport.js';
	import { onPressOutside } from '#lib/pressOutside.js';
	import AppDialog from './AppDialog.svelte';
	import { holdCardFocus } from '#lib/cardFocus.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { selectionStore } from '#lib/stores/selection.svelte.js';
	import type { Note, NoteColor } from '#lib/types.js';
	import { writeClipboardText } from '#lib/utils.js';
	import { noteToPlainText } from '#lib/checklistBody.js';
	import ReminderPicker from './ReminderPicker.svelte';
	import LabelMenu from './LabelMenu.svelte';
	import MenuBackLayer from './MenuBackLayer.svelte';
	import MenuColorSwatches from './MenuColorSwatches.svelte';
	import {
		Archive,
		ArchiveRestore,
		Bell,
		Check,
		Copy,
		Ellipsis,
		Pin,
		PinOff,
		RotateCcw,
		SquareCheck,
		Tag,
		Trash2
	} from '@lucide/svelte';
	import { onMount } from 'svelte';

	let {
		note,
		open = $bindable(false),
		moveTo
	}: {
		note: Note;
		open?: boolean;
		/** On a board: the columns the card can move to without a drag. */
		moveTo?: MoveTargets;
	} = $props();

	let trigger = $state<HTMLElement | null>(null);
	let content = $state<HTMLElement | null>(null);
	let copied = $state(false);
	let copyTimer: ReturnType<typeof setTimeout> | null = null;
	let reminderDialogOpen = $state(false);
	let reminderPicker = $state<ReminderPicker | undefined>();
	let labelDialogOpen = $state(false);
	let labelMenu = $state<LabelMenu | undefined>();
	const itemClass = cx(menuItem({ density: 'compact' }), styles.item);

	function close() {
		open = false;
	}

	/** A press on the "…" is the menu's, not the card's: no swipe, drag or open. */
	function keepToMenu(event: Event) {
		event.stopPropagation();
	}

	/** Start, or add to, a selection: the top bar then acts on every picked note. */
	function select() {
		close();
		if (!selectionStore.has(note.id)) selectionStore.toggle(note.id);
	}

	/** An action that takes the card out of this list, or elsewhere in it. */
	async function move(action: (id: string) => unknown) {
		const refocus = holdCardFocus([note.id]);
		close();
		// A note deleted for good stays in the list until that is stored.
		await action(note.id);
		refocus();
	}

	const trash = () =>
		move((id) => (note.trashed ? notesStore.deleteNotesForever([id]) : notesStore.trashNote(id)));
	const restore = () => move((id) => notesStore.restoreNote(id));
	const restoreToArchive = () => move((id) => notesStore.restoreToArchive(id));
	const archive = () => move((id) => notesStore.toggleArchive(id));
	const pin = () => move((id) => notesStore.togglePin(id));

	async function copy() {
		if (await writeClipboardText(noteToPlainText(note))) {
			copied = true;
			if (copyTimer) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => {
				copied = false;
				copyTimer = null;
				close();
			}, 800);
		} else {
			close();
		}
	}

	function remind() {
		close();
		reminderDialogOpen = true;
	}

	function label() {
		close();
		labelDialogOpen = true;
	}

	function recolor(color: NoteColor) {
		notesStore.updateNote(note.id, { color });
	}

	// Any press outside closes the menu; one by touch does nothing else.
	$effect(() => {
		if (open) return onPressOutside(() => [content, trigger], close);
	});

	onMount(() => () => {
		if (copyTimer) clearTimeout(copyTimer);
	});
</script>

<Menu.Root
	bind:open
	positioning={{ placement: 'bottom-end', boundary: getAppOverlayHost }}
	lazyMount
	unmountOnExit
>
	<MenuBackLayer />
	<Menu.Trigger
		bind:ref={trigger}
		class={cx(iconButton({ variant: 'ghost', size: 'compact' }), styles.trigger)}
		title="Actions"
		aria-label="Note actions"
		data-note-actions-trigger
		onpointerdown={keepToMenu}
		onclick={keepToMenu}
	>
		<Ellipsis size={18} aria-hidden="true" />
	</Menu.Trigger>
	<!-- Portalled out of the card, whose frame clips its own overflow. The frame spans
	     the app, so it must not take hits: inline, because `.app-overlay > *` turns
	     pointer events back on for every overlay child. -->
	{#if open}
		<div {@attach portalToAppOverlay} class={styles.portal} style="pointer-events: none">
			<Menu.Positioner class={styles.positioner}>
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<Menu.Content
					bind:ref={content}
					class={cx(popover, styles.menu)}
					aria-label="Note actions"
					data-note-actions
					onpointerdown={keepToMenu}
					onclick={keepToMenu}
					oncontextmenu={(e) => {
						e.preventDefault();
						e.stopPropagation();
					}}
				>
					{#if note.trashed}
						<Menu.Item value="select" onSelect={select} class={itemClass}>
							<SquareCheck size={16} aria-hidden="true" />Select
						</Menu.Item>
						<Menu.Item value="restore" onSelect={restore} class={itemClass}>
							<RotateCcw size={16} aria-hidden="true" />Restore
						</Menu.Item>
						<Menu.Item value="archive" onSelect={restoreToArchive} class={itemClass}>
							<Archive size={16} aria-hidden="true" />Archive
						</Menu.Item>
						<Menu.Separator class={styles.separator} />
						<Menu.Item value="delete" onSelect={trash} class={cx(itemClass, styles.danger)}>
							<Trash2 size={16} aria-hidden="true" />Delete forever
						</Menu.Item>
					{:else if note.archived}
						<Menu.Item value="select" onSelect={select} class={itemClass}>
							<SquareCheck size={16} aria-hidden="true" />Select
						</Menu.Item>
						<Menu.Item value="restore" onSelect={archive} class={itemClass}>
							<ArchiveRestore size={16} aria-hidden="true" />Restore
						</Menu.Item>
						<Menu.Separator class={styles.separator} />
						<Menu.Item value="delete" onSelect={trash} class={cx(itemClass, styles.danger)}>
							<Trash2 size={16} aria-hidden="true" />Move to trash
						</Menu.Item>
					{:else}
						<Menu.Item value="select" onSelect={select} class={itemClass}>
							<SquareCheck size={16} aria-hidden="true" />Select
						</Menu.Item>
						<Menu.Item value="pin" onSelect={pin} class={itemClass}>
							{#if note.pinned}
								<PinOff size={16} aria-hidden="true" />Unpin
							{:else}
								<Pin size={16} aria-hidden="true" />Pin to top
							{/if}
						</Menu.Item>
						<Menu.Item value="remind" onSelect={remind} class={itemClass}>
							<Bell size={16} aria-hidden="true" />{note.reminder != null
								? 'Edit reminder…'
								: 'Remind me…'}
						</Menu.Item>
						<Menu.Item value="label" onSelect={label} class={itemClass}>
							<Tag size={16} aria-hidden="true" />Add label…
						</Menu.Item>
						<Menu.ItemGroup class={styles.colorGroup}>
							<Menu.ItemGroupLabel class={styles.colorLabel}>Colour</Menu.ItemGroupLabel>
							<MenuColorSwatches value={note.color} onChange={recolor} />
						</Menu.ItemGroup>
						{#if moveTo}
							<Menu.ItemGroup class={styles.colorGroup}>
								<Menu.ItemGroupLabel class={styles.colorLabel}>Move to</Menu.ItemGroupLabel>
								<Menu.RadioItemGroup
									value={moveTo.current}
									onValueChange={(details) => {
										if (details.value !== moveTo.current) moveTo.onMove(details.value);
									}}
								>
									{#each moveTo.columns as column (column.id)}
										<Menu.RadioItem value={column.id} class={itemClass}>
											<!-- The tick's room is there in every row, so the names line up. -->
											<span class={styles.check}>
												<Menu.ItemIndicator>
													<Check size={16} aria-hidden="true" />
												</Menu.ItemIndicator>
											</span>
											<Menu.ItemText>{column.name}</Menu.ItemText>
										</Menu.RadioItem>
									{/each}
								</Menu.RadioItemGroup>
							</Menu.ItemGroup>
						{/if}
						<Menu.Item
							value="copy"
							closeOnSelect={false}
							onSelect={() => void copy()}
							class={itemClass}
						>
							{#if copied}
								<Check size={16} aria-hidden="true" />Copied
							{:else}
								<Copy size={16} aria-hidden="true" />Copy as text
							{/if}
						</Menu.Item>
						<Menu.Item value="archive" onSelect={archive} class={itemClass}>
							<Archive size={16} aria-hidden="true" />Archive
						</Menu.Item>
						<Menu.Separator class={styles.separator} />
						<Menu.Item value="delete" onSelect={trash} class={cx(itemClass, styles.danger)}>
							<Trash2 size={16} aria-hidden="true" />Move to trash
						</Menu.Item>
					{/if}
				</Menu.Content>
			</Menu.Positioner>
		</div>
	{/if}
</Menu.Root>

{#if labelDialogOpen}
	<AppDialog
		open
		onClose={() => (labelDialogOpen = false)}
		label="Labels"
		classes={{
			portal: picker.layer,
			backdrop: picker.backdrop,
			positioner: picker.positioner,
			panel: css({ outline: 'none' })
		}}
		panel={{ onclick: (e) => e.stopPropagation() }}
		initialFocusEl={() => labelMenu?.initialFocus() ?? null}
		onEscapeKeyDown={(event) => labelMenu?.onEscapeKeyDown(event)}
	>
		<LabelMenu
			bind:this={labelMenu}
			noteId={note.id}
			onClose={() => {
				labelDialogOpen = false;
			}}
		/>
	</AppDialog>
{/if}

{#if reminderDialogOpen}
	<AppDialog
		open
		onClose={() => (reminderDialogOpen = false)}
		label="Reminder"
		classes={{
			portal: picker.layer,
			backdrop: picker.backdrop,
			positioner: picker.positioner,
			panel: css({ outline: 'none' })
		}}
		panel={{ onclick: (e) => e.stopPropagation() }}
		initialFocusEl={() => reminderPicker?.initialFocus() ?? null}
	>
		<ReminderPicker
			bind:this={reminderPicker}
			reminder={note.reminder}
			repeat={note.repeat}
			onApply={(r, repeat) => {
				notesStore.setReminder(note.id, r, repeat);
				reminderDialogOpen = false;
			}}
			onClose={() => {
				reminderDialogOpen = false;
			}}
		/>
	</AppDialog>
{/if}
