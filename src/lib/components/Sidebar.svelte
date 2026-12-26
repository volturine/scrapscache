<script lang="ts">
	import {
		iconSizeSm as iconSm,
		labelsScreenStyles,
		noteCardHazeGroup,
		sidebarIcon,
		sidebarRow,
		sidebarStyles
	} from '$panda/styles';
	import { css, cx } from 'styled-system/css';
	import { button, dialog, iconButton, input, menuItem } from 'styled-system/recipes';
	import { hstack, vstack } from 'styled-system/patterns';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { tick } from 'svelte';
	import { prefersReducedMotion } from 'svelte/motion';
	import { fly } from 'svelte/transition';
	import { foldText } from '#lib/search.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { uiStore, type View } from '#lib/stores/ui.svelte.js';
	import type { Label } from '#lib/types.js';
	import {
		AlarmClock,
		Archive,
		Check,
		Kanban,
		Pencil,
		Plus,
		Search,
		StickyNote,
		Tag,
		Trash2,
		X,
		type LucideIcon
	} from '@lucide/svelte';
	import { Dialog } from '@ark-ui/svelte/dialog';
	import AppDialog from './AppDialog.svelte';
	import { backLayers } from '#lib/backLayers.svelte.js';
	import { keyboardFocused } from '#lib/cardFocus.js';
	import { composing } from '#lib/imeEnter.js';
	import {
		createLabelSwipe,
		labelSwipeStyle,
		labelTrayStyle,
		LABEL_TRAY_PX
	} from '#lib/labelSwipe.js';
	import { pathForView } from '#lib/viewRoutes.js';
	import { useEditorActions } from '#lib/editorContext.js';

	const { closeNote } = useEditorActions();

	let {
		onNavigate,
		labelsOnly = false
	}: {
		onNavigate?: () => void;
		/** The phone's Labels screen: its labels to make, rename and delete, then Archive and Trash;
		 * the places the tab bar holds are left out. */
		labelsOnly?: boolean;
	} = $props();

	let query = $state('');

	// Creating a label is its own row, apart from filtering: Enter in the filter
	// field never creates, so a half-typed name cannot become a label by accident.
	const creating = $derived(uiStore.labelDraft !== null);
	let createInput = $state<HTMLInputElement | null>(null);
	let addButton = $state<HTMLButtonElement | null>(null);
	let labelList = $state<HTMLElement | null>(null);
	const createHintId = $props.id();

	let renamingId = $state<string | null>(null);
	let renamingName = $state('');
	/** The name the field opened with: left as it was, it is no rename, whatever a sync brought. */
	let renamedFrom = '';
	/** The typed name is another label's, so the row stays open and says so. */
	let renameTaken = $state(false);
	const renameErrorId = `${createHintId}-rename`;
	let renameInput: HTMLInputElement | null = $state(null);

	let pendingDelete: Label | null = $state(null);
	/** The label whose row takes focus back when the delete question is answered. */
	let focusAfterDelete: string | null = null;
	let hazeLabelId = $state<string | null>(null);

	let swipeLabelId = $state<string | null>(null);
	let swipeOffsetX = $state(0);
	let swipeDragging = $state(false);
	let trayLabelId = $state<string | null>(null);

	// Touch reaches the same actions as a right click: swipe a row to the left
	// and its rename and delete buttons slide in behind it.
	const swipe = createLabelSwipe({
		setVisual: (visual) => {
			swipeLabelId = visual.labelId;
			swipeOffsetX = visual.offsetX;
			swipeDragging = visual.dragging;
		},
		setOpen: (labelId) => {
			trayLabelId = labelId;
		}
	});

	/** How far the row has drawn back for this label, if at all. */
	function swipeOffset(labelId: string): { offsetX: number; dragging: boolean } | null {
		if (swipeLabelId === labelId) return { offsetX: swipeOffsetX, dragging: swipeDragging };
		if (trayLabelId === labelId) return { offsetX: -LABEL_TRAY_PX, dragging: false };
		return null;
	}

	/** How much of the row the tray has taken; the class owns the easing. */
	function swipeStyle(labelId: string): string | undefined {
		const swiped = swipeOffset(labelId);
		return swiped ? labelSwipeStyle(swiped.offsetX, swiped.dragging) : undefined;
	}

	function trayStyle(labelId: string): string | undefined {
		const swiped = swipeOffset(labelId);
		return swiped ? labelTrayStyle(swiped.offsetX, swiped.dragging) : undefined;
	}

	const navItems: { view: View; label: string; icon: LucideIcon }[] = [
		{ view: 'notes', label: 'Notes', icon: StickyNote },
		{ view: 'kanban', label: 'Kanban', icon: Kanban },
		{ view: 'reminders', label: 'Reminders', icon: AlarmClock },
		{ view: 'archive', label: 'Archive', icon: Archive },
		{ view: 'trash', label: 'Trash', icon: Trash2 }
	];

	// One pass over active notes instead of one filter per label.
	const labelCounts = $derived.by(() => {
		const counts = new Map<string, number>();
		for (const note of notesStore.activeNotes) {
			for (const id of note.labels) counts.set(id, (counts.get(id) ?? 0) + 1);
		}
		return counts;
	});

	/** A list this short is scanned by eye; the filter field appears above a longer one. */
	const FILTER_FROM = 8;
	const filterShown = $derived(notesStore.labels.length > FILTER_FROM);
	$effect(() => {
		// A filter typed before the list shrank must not come back once it grows again.
		if (!filterShown) query = '';
	});
	const trimmed = $derived(filterShown ? query.trim() : '');
	const filteredLabels = $derived.by(() => {
		if (!trimmed) return notesStore.labels;
		const q = foldText(trimmed);
		return notesStore.labels.filter((l) => foldText(l.name).includes(q));
	});

	async function navigate(view: View, labelId: string | null = null) {
		const target = pathForView(view, labelId);
		if (!target) return;
		closeNote();
		uiStore.setView(view, labelId);
		onNavigate?.();
		if (target === page.url.pathname) return;

		// pendingPath only covers the highlight until the route's own URL state catches up.
		uiStore.pendingPath = target;
		await backLayers
			.toPage(async () => {
				// Another place may have been picked while a closed layer's entry was going.
				if (uiStore.pendingPath === target) await goto(target);
			})
			.finally(() => {
				if (uiStore.pendingPath === target) uiStore.pendingPath = null;
			});
	}

	function isActive(view: View, labelId: string | null = null): boolean {
		const target = pathForView(view, labelId);
		if (!target) return false;
		return uiStore.pendingPath ? uiStore.pendingPath === target : page.url.pathname === target;
	}

	/** A label's row, or the + where there is none. */
	function rowOf(labelId: string | null): HTMLElement | null {
		const rows = labelList?.querySelectorAll<HTMLElement>('[data-label-row]') ?? [];
		return [...rows].find((row) => row.dataset.labelRow === labelId) ?? addButton;
	}

	/**
	 * The keyboard goes on from this row when what it was in has gone: a name field, or
	 * the row's actions. On-screen keys have no focus to follow; they are only put away.
	 */
	async function focusRow(labelId: string | null) {
		if (document.documentElement.classList.contains('keyboard-open')) return;
		await tick();
		if (document.activeElement && document.activeElement !== document.body) return;
		rowOf(labelId)?.focus({ preventScroll: true });
	}

	/** The + is a toggle: it opens the row, and puts an open one away again. */
	function toggleCreating() {
		if (creating) {
			stopCreating();
			return;
		}
		pendingDelete = null;
		swipe.close();
		closeHaze();
		renamingId = null;
		uiStore.labelDraft = '';
		queueMicrotask(() => createInput?.focus({ preventScroll: true }));
	}

	function stopCreating() {
		uiStore.labelDraft = null;
	}

	/** Create the typed label and open it; a name already in the list opens that label. */
	function createLabel(event: Event) {
		// The field's own value: a fast tap on the tick can land before the binding settles.
		const name = (createInput?.value ?? uiStore.labelDraft ?? '').trim();
		if (!name) return;
		const existing = notesStore.labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
		const label = existing ?? notesStore.createLabel(name);
		stopCreating();
		if (!label) return;
		// A navigation takes focus to the page when it lands, so the row gets it after that.
		void navigate('label', label.id).then(() => {
			if (event instanceof KeyboardEvent) void focusRow(label.id);
		});
	}

	function onCreateKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			if (composing(event)) return;
			event.preventDefault();
			createLabel(event);
		}
	}

	/**
	 * Esc in the create row only cancels the row, whatever else is listening for it.
	 */
	function onWindowKeydownCapture(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !creating) return;
		if (!(event.target instanceof Element) || !event.target.closest('[data-label-create]')) return;
		event.preventDefault();
		event.stopPropagation();
		stopCreating();
		void focusRow(null);
	}

	/** A tap on a button beside the field must not blur it: the keyboard would start closing. */
	function keepKeyboardOpen(event: PointerEvent) {
		if (event.pointerType === 'touch') event.preventDefault();
	}

	function onQueryKeydown(event: KeyboardEvent) {
		// Enter does nothing here: the + above the list is what creates.
		if (event.key === 'Enter' && !composing(event)) event.preventDefault();
		if (event.key === 'Escape' && query !== '') {
			event.preventDefault();
			event.stopPropagation();
			query = '';
		}
	}

	function closeHaze() {
		hazeLabelId = null;
	}

	function openLabel(label: Label) {
		if (swipe.consumeDrag()) return;
		// A row showing its actions takes the next tap to put them away.
		if (trayLabelId === label.id) {
			swipe.close();
			return;
		}
		navigate('label', label.id);
	}

	function handleContextMenu(e: MouseEvent, label: Label) {
		e.preventDefault();
		e.stopPropagation();
		showActions(label);
	}

	/** Rename and Delete over the row; the keyboard, which cannot aim at them, starts on the first. */
	async function showActions(label: Label) {
		const refocus = keyboardFocused();
		swipe.close();
		hazeLabelId = label.id;
		await tick();
		if (refocus) labelList?.querySelector<HTMLElement>('[data-label-haze] button')?.focus();
	}

	/** What the right click and the swipe offer, for a label with keyboard focus. */
	function onRowKeydown(event: KeyboardEvent, label: Label) {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		if (event.key === 'F2') startRename(label);
		// A Mac's Delete key is Backspace. Either only asks.
		else if (event.key === 'Delete' || event.key === 'Backspace') requestDelete(label);
		else if (event.key === 'F10' && event.shiftKey) void showActions(label);
		else return;
		event.preventDefault();
	}

	function startRename(label: Label) {
		pendingDelete = null;
		swipe.close();
		closeHaze();
		renamingId = label.id;
		renameTaken = false;
		renamingName = renamedFrom = label.name;
		queueMicrotask(() => {
			renameInput?.focus({ preventScroll: true });
			renameInput?.setSelectionRange(0, renamingName.length);
		});
	}

	/** False when the name is another label's: nothing is renamed. */
	function saveRename(label: Label): boolean {
		if (renamingId !== label.id) return true;
		const name = renamingName.trim();
		if (name && name !== renamedFrom && !notesStore.renameLabel(label.id, name)) return false;
		renamingId = null;
		return true;
	}

	/** Leaving the field keeps the new name, or drops one that is taken: it must not trap focus. */
	function leaveRename(label: Label) {
		if (!saveRename(label)) renamingId = null;
	}

	function onRenameKeydown(event: KeyboardEvent, label: Label) {
		if (event.key === 'Escape') renamingId = null;
		else if (event.key === 'Enter' && !composing(event)) renameTaken = !saveRename(label);
		else return;
		event.preventDefault();
		if (renamingId === null) void focusRow(label.id);
	}

	function requestDelete(label: Label) {
		renamingId = null;
		swipe.close();
		closeHaze();
		focusAfterDelete = label.id;
		pendingDelete = label;
	}

	/** Every note the delete would touch, archived ones too; those in Trash are on their way out. */
	const pendingNotes = $derived.by(() => {
		const id = pendingDelete?.id;
		return id ? notesStore.notes.filter((note) => !note.trashed && note.labels.includes(id)) : [];
	});

	function taggedNotesText(): string {
		const count = pendingNotes.length;
		if (count === 0) return 'No notes currently use this label.';
		const archived = pendingNotes.filter((note) => note.archived).length;
		const notes = count === 1 ? 'note' : 'notes';
		if (archived === count) return `This label is on ${count} archived ${notes}.`;
		const share = archived > 0 ? `, ${archived} of them archived` : '';
		return `This label is on ${count} ${notes}${share}.`;
	}

	function confirmDelete(deleteNotes: boolean) {
		const label = pendingDelete;
		if (!label) return;
		const id = label.id;
		const at = filteredLabels.findIndex((other) => other.id === id);
		focusAfterDelete = (filteredLabels[at + 1] ?? filteredLabels[at - 1])?.id ?? null;
		pendingDelete = null;
		notesStore.removeLabel(id, { deleteNotes });
		if (!isActive('label', id)) return;
		const draft = uiStore.labelDraft;
		void navigate('notes').then(() => focusRow(focusAfterDelete));
		// On the phone the deleted label's notes only lay under this screen, which stays,
		// with the name half typed on it.
		if (labelsOnly) {
			uiStore.labelsOpen = true;
			uiStore.labelDraft = draft;
		}
	}

	function cancelDelete() {
		pendingDelete = null;
	}

	const menuRow = menuItem({ density: 'sidebar' });
	const labelInputClass = cx(input({ variant: 'unstyled' }), sidebarStyles.labelInput);
	const d = dialog({ size: 'sm' });
</script>

<!-- Only a way in: played on the way out, it kept the sidebar's room until it was over,
     and the feed jumped into it afterwards. -->
<aside
	class={cx(
		css({
			h: 'full',
			overflow: 'hidden',
			display: 'flex',
			flexDirection: 'column',
			px: 'sm',
			pt: 'sm',
			pb: 'md'
		}),
		labelsOnly && labelsScreenStyles.panel
	)}
	in:fly={{ x: -20, duration: labelsOnly || prefersReducedMotion.current ? 0 : 120 }}
>
	{#snippet placeRow(item: (typeof navItems)[number])}
		<button
			type="button"
			aria-current={isActive(item.view) ? 'page' : undefined}
			onclick={() => navigate(item.view)}
			class={[menuRow, sidebarRow({ navigation: true, active: isActive(item.view), wide: true })]}
		>
			<span class={sidebarIcon({ iconTone: 'nav' })} aria-hidden="true">
				<item.icon size={18} strokeWidth={1.75} />
			</span>
			<span class={sidebarStyles.navLabel}>{item.label}</span>
		</button>
	{/snippet}

	{#if !labelsOnly}
		<nav class={vstack({ gap: '3xs', flexShrink: 0, w: 'full' })} aria-label="Main navigation">
			{#each navItems as item (item.view)}
				{@render placeRow(item)}
			{/each}
		</nav>
	{/if}

	<section
		class={css({
			mt: labelsOnly ? 0 : 'lg',
			w: 'full',
			minH: 0,
			flex: '1',
			display: 'flex',
			flexDirection: 'column'
		})}
		data-labels-edit
		aria-label="Labels"
	>
		{#if labelsOnly}
			<!-- The Labels screen names itself in its own bar; making a label leads its list. -->
			<button
				bind:this={addButton}
				type="button"
				class={[menuRow, sidebarRow({ wide: true }), css({ flexShrink: 0, mb: '3xs' })]}
				aria-label="New label"
				aria-expanded={creating}
				onclick={toggleCreating}
				data-sidebar-stay-open
			>
				<span class={sidebarIcon({ iconTone: 'nav' })} aria-hidden="true">
					<Plus size={18} strokeWidth={1.75} />
				</span>
				<span class={sidebarStyles.navLabel}>New label</span>
			</button>
		{:else}
			<div class={hstack({ mb: '2xs', h: '2rem', gap: 'sm', pl: 'lg', pr: 'sm', flexShrink: 0 })}>
				<span class={css({ minW: 0, flex: '1', textStyle: 'overline' })}>Labels</span>
				<button
					bind:this={addButton}
					type="button"
					class={iconButton({ size: 'compact', variant: 'ghost' })}
					title="New label"
					aria-label="New label"
					aria-expanded={creating}
					onclick={toggleCreating}
					data-sidebar-stay-open
				>
					<Plus size={16} strokeWidth={1.75} aria-hidden="true" />
				</button>
			</div>
		{/if}

		{#if filterShown}
			<div class={sidebarStyles.searchWrap}>
				<Search class={sidebarStyles.searchIcon} strokeWidth={1.75} aria-hidden="true" />
				<input
					type="text"
					bind:value={query}
					placeholder="Filter labels…"
					onkeydown={onQueryKeydown}
					class={cx(input({ variant: 'outline', size: 'md' }), sidebarStyles.searchInput)}
					aria-label="Filter labels"
				/>
			</div>
		{/if}

		{#if creating}
			<div class={css({ flexShrink: 0, mb: '3xs' })} data-sidebar-stay-open data-label-create>
				<div class={[menuRow, sidebarRow({ editing: true })]}>
					<span class={sidebarIcon({ iconTone: 'muted' })} aria-hidden="true">
						<Tag size={16} strokeWidth={1.75} />
					</span>
					<input
						bind:this={createInput}
						bind:value={() => uiStore.labelDraft ?? '', (name) => (uiStore.labelDraft = name)}
						type="text"
						placeholder="Label name"
						aria-label="New label name"
						enterkeyhint="done"
						aria-describedby={createHintId}
						class={labelInputClass}
						onkeydown={onCreateKeydown}
					/>
					<button
						type="button"
						class={iconButton({ size: 'compact', variant: 'ghost' })}
						title="Create"
						aria-label="Create label"
						onpointerdown={keepKeyboardOpen}
						onclick={createLabel}
					>
						<Check size={16} strokeWidth={1.75} aria-hidden="true" />
					</button>
					<button
						type="button"
						class={iconButton({ size: 'compact', variant: 'ghost' })}
						title="Cancel"
						aria-label="Cancel"
						onpointerdown={keepKeyboardOpen}
						onclick={stopCreating}
					>
						<X size={16} strokeWidth={1.75} aria-hidden="true" />
					</button>
				</div>
				<p id={createHintId} class={sidebarStyles.createHint}>Enter to create, Esc to cancel</p>
			</div>
		{/if}

		<div
			bind:this={labelList}
			class={[
				'scrollable',
				sidebarStyles.labelList,
				vstack({ gap: '3xs', alignItems: 'stretch' }),
				labelsOnly && labelsScreenStyles.list
			]}
		>
			{#each filteredLabels as label (label.id)}
				{#if renamingId === label.id}
					<div class={[menuRow, sidebarRow({ editing: true })]} data-sidebar-stay-open>
						<span class={sidebarIcon({ iconTone: 'muted' })} aria-hidden="true">
							<Tag size={16} strokeWidth={1.75} />
						</span>
						<input
							bind:this={renameInput}
							bind:value={renamingName}
							type="text"
							enterkeyhint="done"
							aria-label={`Rename ${label.name}`}
							class={labelInputClass}
							aria-invalid={renameTaken || undefined}
							aria-describedby={renameTaken ? renameErrorId : undefined}
							oninput={() => (renameTaken = false)}
							onblur={() => leaveRename(label)}
							onkeydown={(event) => onRenameKeydown(event, label)}
						/>
					</div>
					{#if renameTaken}
						<p id={renameErrorId} class={sidebarStyles.renameError} role="alert">
							You already have a label with this name.
						</p>
					{/if}
				{:else}
					<div class={sidebarStyles.labelRowContainer}>
						<button
							type="button"
							data-label-row={label.id}
							aria-current={isActive('label', label.id) ? 'page' : undefined}
							aria-keyshortcuts="F2 Delete Shift+F10"
							onclick={() => openLabel(label)}
							onkeydown={(e) => onRowKeydown(e, label)}
							oncontextmenu={(e) => handleContextMenu(e, label)}
							onpointerdown={(e) => swipe.onPointerDown(e, label.id)}
							onpointermove={swipe.onPointerMove}
							onpointerup={swipe.onPointerUp}
							onpointercancel={swipe.onPointerCancel}
							style={swipeStyle(label.id)}
							class={[
								menuRow,
								sidebarRow({
									navigation: true,
									active: isActive('label', label.id),
									swiped: (swipeOffset(label.id)?.offsetX ?? 0) < 0
								}),
								sidebarStyles.labelSwipeRow
							]}
							aria-label={label.name}
						>
							<span class={sidebarIcon({ iconTone: 'muted' })} aria-hidden="true">
								<Tag size={16} strokeWidth={1.75} />
							</span>
							<span class={sidebarStyles.navLabel}>{label.name}</span>
							{#if labelCounts.get(label.id)}
								<span class={sidebarIcon({ hitPad: 'count' })}>
									{labelCounts.get(label.id)}
								</span>
							{/if}
						</button>

						<!-- Mounted only while some of it can show, so its buttons are out of
						     reach the rest of the time. -->
						{#if trayLabelId === label.id || (swipeLabelId === label.id && swipeOffsetX < 0)}
							<div class={sidebarStyles.labelTray} style={trayStyle(label.id)} data-label-tray>
								<button
									type="button"
									class={iconButton({ size: 'compact', variant: 'ghost' })}
									title="Rename"
									aria-label={`Rename ${label.name}`}
									onclick={(e) => {
										e.stopPropagation();
										startRename(label);
									}}
								>
									<Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
								</button>
								<button
									type="button"
									class={iconButton({ size: 'compact', variant: 'danger' })}
									title="Delete"
									aria-label={`Delete ${label.name}`}
									onclick={(e) => {
										e.stopPropagation();
										requestDelete(label);
									}}
								>
									<Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
								</button>
							</div>
						{/if}

						{#if hazeLabelId === label.id}
							<div
								class={sidebarStyles.labelHazeOverlay}
								data-label-haze
								role="presentation"
								onclick={(e) => {
									e.stopPropagation();
									closeHaze();
								}}
								onpointerdown={(e) => e.stopPropagation()}
								oncontextmenu={(e) => {
									e.preventDefault();
									e.stopPropagation();
								}}
							>
								<div class={noteCardHazeGroup.compact}>
									<button
										type="button"
										class={iconButton({ size: 'xs', variant: 'haze' })}
										title="Rename"
										aria-label={`Rename ${label.name}`}
										onclick={(e) => {
											e.stopPropagation();
											closeHaze();
											startRename(label);
										}}
									>
										<Pencil size={15} strokeWidth={1.75} aria-hidden="true" />
									</button>
									<button
										type="button"
										class={iconButton({ size: 'xs', variant: 'hazeRose' })}
										title="Delete"
										aria-label={`Delete ${label.name}`}
										onclick={(e) => {
											e.stopPropagation();
											closeHaze();
											requestDelete(label);
										}}
									>
										<Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
									</button>
								</div>
							</div>
						{/if}
					</div>
				{/if}
			{/each}
		</div>
	</section>

	{#if labelsOnly}
		<!-- The phone's tab bar has no room for these, so the Labels tab carries them. -->
		<nav class={sidebarStyles.labelsPlaces} aria-label="Archive and Trash">
			{#each navItems.filter((item) => item.view === 'archive' || item.view === 'trash') as item (item.view)}
				{@render placeRow(item)}
			{/each}
		</nav>
	{/if}
</aside>

<svelte:window
	onkeydowncapture={onWindowKeydownCapture}
	onpointerdown={(e) => {
		const target = e.target as HTMLElement | null;
		if (hazeLabelId && !target?.closest?.('[data-label-haze]')) closeHaze();
		if (trayLabelId && !target?.closest?.('[data-labels-edit]')) swipe.close();
	}}
	onkeydown={(e) => {
		if (e.key !== 'Escape' || (!hazeLabelId && !trayLabelId)) return;
		e.preventDefault();
		if (hazeLabelId) void focusRow(hazeLabelId);
		closeHaze();
		swipe.close();
	}}
/>

<!-- Mounted only while it has something to confirm: its portal covers the app
     frame, so an idle one would swallow every press. -->
{#if pendingDelete}
	<AppDialog
		onClose={cancelDelete}
		classes={{
			portal: sidebarStyles.dialogPortal,
			backdrop: d.backdrop,
			positioner: sidebarStyles.dialogPositioner,
			panel: d.panel
		}}
		panel={{ 'aria-describedby': undefined }}
		finalFocusEl={() => rowOf(focusAfterDelete)}
	>
		{@const taggedCount = pendingNotes.length}
		<Dialog.Title class={d.title}>
			Delete “{pendingDelete.name}”?
		</Dialog.Title>
		<Dialog.Description class={d.description}>
			{taggedNotesText()}
		</Dialog.Description>
		<div class={cx(d.footer, taggedCount > 0 && sidebarStyles.stackedDialogActions)}>
			<button type="button" class={button({ variant: 'ghost', size: 'sm' })} onclick={cancelDelete}>
				Cancel
			</button>
			<button
				type="button"
				class={button({ variant: 'danger', size: 'sm' })}
				onclick={() => confirmDelete(false)}
			>
				Delete label only
			</button>
			{#if taggedCount > 0}
				<button
					type="button"
					class={button({ variant: 'danger', size: 'sm' })}
					onclick={() => confirmDelete(true)}
				>
					Delete label and notes
				</button>
			{/if}
		</div>
	</AppDialog>
{/if}
