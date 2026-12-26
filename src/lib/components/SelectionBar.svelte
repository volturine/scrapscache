<script lang="ts">
	// The top bar while cards are picked: how many, and one action for all of them.
	// Active notes can be pinned, reminded, labelled, coloured, archived and trashed;
	// archived ones restored or trashed; trashed ones restored or deleted for good. Notes
	// picked from a search can be of all three kinds: Restore then brings every one to
	// Notes, Move to trash puts every one in the trash, and the rest wait for one kind.
	import { Menu } from '@ark-ui/svelte/menu';
	import {
		Archive,
		Bell,
		Check,
		Palette,
		Pin,
		PinOff,
		RotateCcw,
		Tag,
		Trash2,
		X
	} from '@lucide/svelte';
	import { css, cx } from 'styled-system/css';
	import { button, iconButton, menuItem, noteSurface } from 'styled-system/recipes';
	import {
		iconSizeMd as iconMd,
		noteSelectStyles as styles,
		pickerDialogStyles as picker,
		popover
	} from '$panda/styles';
	import { getAppOverlayHost, portalToAppOverlay } from '#lib/appViewport.js';
	import { holdCardFocus, keyboardFocused } from '#lib/cardFocus.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { selectionStore } from '#lib/stores/selection.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { NOTE_COLOR_NAMES, NOTE_COLOR_ORDER, type NoteColor } from '#lib/types.js';
	import { tick } from 'svelte';
	import AppDialog from './AppDialog.svelte';
	import MenuBackLayer from './MenuBackLayer.svelte';
	import ReminderPicker from './ReminderPicker.svelte';
	import Tooltip from './Tooltip.svelte';

	const view = $derived(uiStore.view);
	const activeLabelId = $derived(uiStore.activeLabelId);
	/** Whether a note is still where it was picked: a card's own action may have moved it on. */
	function inPlace(note: {
		trashed: boolean;
		archived: boolean;
		labels: readonly string[];
		reminder: number | null;
	}): boolean {
		if (view === 'trash') return note.trashed;
		if (note.trashed) return false;
		if (view === 'archive') return note.archived;
		if (view === 'label') {
			return !note.archived && activeLabelId !== null && note.labels.includes(activeLabelId);
		}
		if (view === 'reminders') return !note.archived && note.reminder != null;
		return !note.archived;
	}
	const picked = $derived(notesStore.notes.filter((note) => selectionStore.has(note.id)));
	/** A search shows notes from everywhere, so a picked one stays for as long as it is found. */
	const notes = $derived(
		uiStore.searching
			? notesStore.search(uiStore.search, picked, uiStore.searchFilters)
			: picked.filter(inPlace)
	);
	const allActive = $derived(notes.every((note) => !note.archived && !note.trashed));
	const allTrashed = $derived(notes.length > 0 && notes.every((note) => note.trashed));
	const ids = $derived(notes.map((note) => note.id));
	const count = $derived(ids.length);
	// A note that left the feed leaves the selection, so no action reaches it later.
	$effect(() => {
		if (ids.length !== selectionStore.ids.length) selectionStore.ids = ids;
	});
	const allPinned = $derived(notes.length > 0 && notes.every((note) => note.pinned));
	const labels = $derived(
		notesStore.labels.toSorted((a, b) =>
			a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
		)
	);
	/** A label every picked note carries is on; one some carry is off, and a pick puts it on all. */
	function labelOn(labelId: string): boolean {
		return notes.length > 0 && notes.every((note) => note.labels.includes(labelId));
	}

	let reminderOpen = $state(false);
	let reminderPicker = $state<ReminderPicker | undefined>();
	let confirmingDelete = $state(false);
	let deleteButton = $state<HTMLButtonElement | null>(null);
	let keepButton = $state<HTMLButtonElement | null>(null);
	const itemClass = cx(menuItem({ density: 'compact' }), styles.item);
	const action = iconButton({ variant: 'ghost', size: { base: 'compact', sm: 'standard' } });

	/** Let the selection go after `action` on it; the bar goes too, so the keyboard returns to the cards. */
	async function finish(action?: (picked: string[]) => void | Promise<void>) {
		const refocus = holdCardFocus(ids);
		const applied = action?.(ids);
		selectionStore.clear();
		// Notes deleted for good stay in the list until that is stored.
		await applied;
		refocus();
	}

	function pin() {
		notesStore.pinNotes(ids, !allPinned);
	}

	const archive = () => finish((picked) => notesStore.archiveNotes(picked));
	const trash = () => finish((picked) => notesStore.trashNotes(picked));
	const restore = () => finish((picked) => notesStore.restoreNotes(picked));
	const deleteForever = () => finish((picked) => notesStore.deleteNotesForever(picked));

	/** Ask, or take the question back; the keyboard goes on with what replaced the pressed button. */
	async function askDelete(open: boolean) {
		const refocus = keyboardFocused();
		confirmingDelete = open;
		await tick();
		if (refocus) (open ? keepButton : deleteButton)?.focus({ preventScroll: true });
	}

	function recolor(value: string) {
		if (NOTE_COLOR_ORDER.includes(value as NoteColor))
			notesStore.setColorMany(ids, value as NoteColor);
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || event.defaultPrevented || reminderOpen) return;
		// An open note lies over the cards, so this Escape is for it.
		if (document.documentElement.classList.contains('editor-open')) return;
		event.preventDefault();
		if (confirmingDelete) void askDelete(false);
		else void finish();
	}
</script>

<svelte:window onkeydown={onKeydown} />

<div class={styles.bar} role="toolbar" aria-label="Selected notes" data-selection-bar>
	<Tooltip content="Clear selection">
		<button type="button" class={action} aria-label="Clear selection" onclick={() => finish()}>
			<X class={iconMd} aria-hidden="true" />
		</button>
	</Tooltip>
	<!-- The delete question says the number too, and needs the room. -->
	<span
		class={cx(styles.count, confirmingDelete && styles.countAsked)}
		aria-live="polite"
		aria-atomic="true"
	>
		{count}<span class={styles.countWord}>{' selected'}</span>
	</span>
	<div class={styles.actions}>
		{#if allActive}
			<Tooltip content={allPinned ? 'Unpin' : 'Pin to top'}>
				<button
					type="button"
					class={action}
					aria-label={allPinned ? 'Unpin' : 'Pin to top'}
					onclick={pin}
				>
					{#if allPinned}<PinOff class={iconMd} aria-hidden="true" />{:else}<Pin
							class={iconMd}
							aria-hidden="true"
						/>{/if}
				</button>
			</Tooltip>
			<Tooltip content="Remind me…">
				<button
					type="button"
					class={action}
					aria-label="Remind me…"
					onclick={() => (reminderOpen = true)}
				>
					<Bell class={iconMd} aria-hidden="true" />
				</button>
			</Tooltip>
			<Menu.Root
				positioning={{ placement: 'bottom-end', boundary: getAppOverlayHost }}
				lazyMount
				unmountOnExit
				closeOnSelect={false}
			>
				<MenuBackLayer />
				<Tooltip content="Labels">
					<Menu.Trigger class={action} aria-label="Labels">
						<Tag class={iconMd} aria-hidden="true" />
					</Menu.Trigger>
				</Tooltip>
				<div {@attach portalToAppOverlay}>
					<Menu.Positioner>
						<Menu.Content class={cx(popover, styles.menu)} aria-label="Labels">
							{#if labels.length === 0}
								<p class={cx(itemClass, css({ cursor: 'default' }))}>No labels yet</p>
							{/if}
							{#each labels as label (label.id)}
								<Menu.CheckboxItem
									value={label.id}
									checked={labelOn(label.id)}
									onCheckedChange={(checked) => notesStore.setLabelMany(ids, label.id, checked)}
									class={itemClass}
								>
									<span class={styles.indicator}>
										<Menu.ItemIndicator><Check size={14} aria-hidden="true" /></Menu.ItemIndicator>
									</span>
									<Menu.ItemText>{label.name}</Menu.ItemText>
								</Menu.CheckboxItem>
							{/each}
						</Menu.Content>
					</Menu.Positioner>
				</div>
			</Menu.Root>
			<Menu.Root
				positioning={{ placement: 'bottom-end', boundary: getAppOverlayHost }}
				lazyMount
				unmountOnExit
				closeOnSelect={false}
			>
				<MenuBackLayer />
				<Tooltip content="Colour">
					<Menu.Trigger class={action} aria-label="Colour">
						<Palette class={iconMd} aria-hidden="true" />
					</Menu.Trigger>
				</Tooltip>
				<div {@attach portalToAppOverlay}>
					<Menu.Positioner>
						<Menu.Content class={cx(popover, styles.menu)} aria-label="Colour">
							<Menu.RadioItemGroup
								value={notes.every((note) => note.color === notes[0]?.color)
									? (notes[0]?.color ?? '')
									: ''}
								onValueChange={(details) => recolor(details.value)}
							>
								{#each NOTE_COLOR_ORDER as color (color)}
									<Menu.RadioItem value={color} class={itemClass}>
										<span class={styles.indicator}>
											<Menu.ItemIndicator>
												<Check size={14} aria-hidden="true" />
											</Menu.ItemIndicator>
										</span>
										<span class={cx(styles.swatch, noteSurface({ color }))} aria-hidden="true"
										></span>
										<Menu.ItemText>{NOTE_COLOR_NAMES[color]}</Menu.ItemText>
									</Menu.RadioItem>
								{/each}
							</Menu.RadioItemGroup>
						</Menu.Content>
					</Menu.Positioner>
				</div>
			</Menu.Root>
			<Tooltip content="Archive">
				<button type="button" class={action} aria-label="Archive" onclick={archive}>
					<Archive class={iconMd} aria-hidden="true" />
				</button>
			</Tooltip>
		{:else}
			<Tooltip content="Restore">
				<button type="button" class={action} aria-label="Restore" onclick={restore}>
					<RotateCcw class={iconMd} aria-hidden="true" />
				</button>
			</Tooltip>
		{/if}
		{#if !allTrashed}
			<Tooltip content="Move to trash">
				<button type="button" class={action} aria-label="Move to trash" onclick={trash}>
					<Trash2 class={iconMd} aria-hidden="true" />
				</button>
			</Tooltip>
		{:else if confirmingDelete}
			<span class={styles.confirm}>
				Delete {count} forever?
				<button
					type="button"
					class={button({ variant: 'danger', size: 'xs' })}
					onclick={deleteForever}
				>
					Delete
				</button>
				<button
					type="button"
					class={button({ variant: 'ghost', size: 'xs' })}
					bind:this={keepButton}
					onclick={() => void askDelete(false)}
				>
					Keep
				</button>
			</span>
		{:else}
			<Tooltip content="Delete forever">
				<button
					type="button"
					class={action}
					aria-label="Delete forever"
					bind:this={deleteButton}
					onclick={() => void askDelete(true)}
				>
					<Trash2 class={iconMd} aria-hidden="true" />
				</button>
			</Tooltip>
		{/if}
	</div>
</div>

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
		panel={{ onclick: (e) => e.stopPropagation() }}
		initialFocusEl={() => reminderPicker?.initialFocus() ?? null}
	>
		<ReminderPicker
			bind:this={reminderPicker}
			reminder={null}
			onApply={(reminder, repeat) => {
				notesStore.setReminderMany(ids, reminder, repeat);
				reminderOpen = false;
			}}
			onClose={() => (reminderOpen = false)}
		/>
	</AppDialog>
{/if}
