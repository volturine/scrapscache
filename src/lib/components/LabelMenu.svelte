<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { isKeyboardField } from '#lib/appViewport.js';
	import { pressOnTouchRelease } from '#lib/touchPress.js';
	import { composing } from '#lib/imeEnter.js';
	import { labelMenuStyles as styles, popover } from '$panda/styles';
	import { Checkbox } from '@ark-ui/svelte/checkbox';
	import { foldText } from '#lib/search.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { Check, Plus, Search, Tag } from '@lucide/svelte';
	import { css, cx } from 'styled-system/css';
	import { button, input, menuItem } from 'styled-system/recipes';
	import { hstack, vstack } from 'styled-system/patterns';

	let {
		noteId,
		onClose
	}: {
		noteId: string;
		onClose: () => void;
	} = $props();

	let query = $state('');
	let queryInput = $state<HTMLInputElement | null>(null);
	let root = $state<HTMLDivElement | null>(null);

	// When opened over a note being typed with the software keyboard up, its host disables
	// AppDialog's restoreFocus so toggling labels keeps the keyboard open. If the user
	// focuses this menu's search input, closing would drop focus to body and collapse the
	// keyboard unless we hand focus straight back to the note field.
	const activeAtOpen = typeof document !== 'undefined' ? document.activeElement : null;
	const returnField =
		typeof document !== 'undefined' &&
		document.documentElement.classList.contains('keyboard-open') &&
		activeAtOpen instanceof HTMLElement &&
		isKeyboardField(activeAtOpen) &&
		activeAtOpen.closest('[role="dialog"][aria-label="Note editor"], [data-note-composer]') !== null
			? activeAtOpen
			: null;
	let menuTookFocus = false;

	function restoreEditorFocus() {
		if (!menuTookFocus || !returnField || !returnField.isConnected) return;
		const active = document.activeElement;
		if (
			active === returnField ||
			(active instanceof HTMLElement && active !== document.body && !root?.contains(active))
		) {
			return;
		}
		returnField.focus({ preventScroll: true });
	}

	function handleClose() {
		restoreEditorFocus();
		onClose();
	}

	onDestroy(restoreEditorFocus);

	const note = $derived(notesStore.notes.find((n) => n.id === noteId));
	const trimmed = $derived(query.trim());
	/**
	 * The labels that lead the list: the note's, as the menu opened or the search last
	 * changed. One ticked since stays where it is, under the finger that may untick it.
	 */
	const leading = $derived.by(() => {
		void trimmed;
		return untrack(() => note?.labels ?? []);
	});
	const matches = $derived.by(() => {
		const base = trimmed
			? notesStore.labels.filter((label) => foldText(label.name).includes(foldText(trimmed)))
			: notesStore.labels;
		const active = base.filter((label) => leading.includes(label.id));
		const rest = base.filter((label) => !leading.includes(label.id));
		return [...active, ...rest];
	});
	const exact = $derived(
		notesStore.labels.find((label) => label.name.toLowerCase() === trimmed.toLowerCase())
	);
	const canCreate = $derived(trimmed !== '' && !exact);
	// Hold the height the full list needs (capped at the scroll height) so filtering
	// never shrinks the popover and shifts it under the pointer on every keystroke.
	const listMinHeight = $derived(`${Math.min(notesStore.labels.length, 5) * 3.125}rem`);

	/** Ready for a name to be typed. A phone or tablet keeps its keyboard down until the field is tapped. */
	export function initialFocus(): HTMLElement | null {
		return matchMedia('(pointer: coarse)').matches ? null : queryInput;
	}

	/** For the dialog around this: the first Escape is the search's, while there is text to clear. */
	export function onEscapeKeyDown(event: KeyboardEvent) {
		if (query !== '' && event.target === queryInput) event.preventDefault();
	}

	function toggle(id: string) {
		if (!note) return;
		notesStore.toggleLabel(noteId, id);
	}

	function createAndAssign() {
		// Read the input directly as well as the bound state. On mobile, a very
		// quick first tap can arrive before the reactive binding settles.
		const name = (queryInput?.value ?? query).trim();
		if (!name) return;
		const label = notesStore.createLabel(name);
		query = '';
		if (label && note) notesStore.toggleLabel(noteId, label.id);
	}

	/** Enter either creates the typed label or assigns the one it already names. */
	function submitQuery() {
		const name = (queryInput?.value ?? query).trim();
		if (!name) return;
		const existing = notesStore.labels.find(
			(label) => label.name.toLowerCase() === name.toLowerCase()
		);
		if (!existing) {
			createAndAssign();
			return;
		}
		query = '';
		if (note && !note.labels.includes(existing.id)) toggle(existing.id);
	}

	function onQueryKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			if (composing(event)) return;
			event.preventDefault();
			submitQuery();
			return;
		}
		// Escape clears a narrowed list first, and only then closes the menu.
		if (event.key === 'Escape' && query !== '') {
			event.preventDefault();
			event.stopPropagation();
			query = '';
		}
	}

	const menuRow = menuItem({ density: 'comfortable' });
</script>

<div
	bind:this={root}
	{@attach pressOnTouchRelease}
	onfocusin={() => (menuTookFocus = true)}
	class={`${popover} ${vstack({ p: 'sm', w: 'min(20rem, calc(var(--app-frame-width) - 2rem))', gap: '0', alignItems: 'stretch' })}`}
>
	<div
		class={hstack({
			h: '2rem',
			pl: 'md',
			pr: '2xs',
			mb: '2xs',
			justify: 'space-between'
		})}
	>
		<span class={styles.heading}> Labels </span>
		<button type="button" onclick={handleClose} class={button({ variant: 'ghost', size: 'xs' })}>
			Done
		</button>
	</div>

	<div class={styles.searchWrap}>
		<Search class={styles.searchIcon} strokeWidth={1.75} aria-hidden="true" />
		<input
			bind:this={queryInput}
			type="text"
			bind:value={query}
			placeholder="Search or create a label…"
			aria-label="Search labels"
			enterkeyhint="done"
			onkeydown={onQueryKeydown}
			class={cx(input({ variant: 'outline', size: 'md' }), styles.searchInput)}
		/>
	</div>

	<div
		class={vstack({ gap: '3xs', maxH: '16rem', overflowY: 'auto', alignItems: 'stretch' })}
		style:min-height={listMinHeight}
	>
		{#if canCreate}
			<button
				type="button"
				onclick={createAndAssign}
				aria-label="Create label"
				class={cx(menuRow, css({ color: 'scrapscache.accent' }))}
			>
				<span class={styles.iconBox} aria-hidden="true">
					<Plus class={styles.icon} strokeWidth={1.75} />
				</span>
				<span class={styles.label}>Create “{trimmed}”</span>
			</button>
		{/if}

		{#each matches as label (label.id)}
			{#if note}
				{@const checked = note.labels.includes(label.id)}
				<Checkbox.Root
					{checked}
					onCheckedChange={(details) => {
						const on = details.checked === true;
						if (on !== note.labels.includes(label.id)) toggle(label.id);
					}}
					class={menuRow}
				>
					<Checkbox.Control class={styles.iconBox}>
						<Tag
							class={styles.icon}
							strokeWidth={1.75}
							fill={checked ? 'currentColor' : 'none'}
							aria-hidden="true"
						/>
					</Checkbox.Control>
					<Checkbox.Label class={styles.label}>{label.name}</Checkbox.Label>
					<Checkbox.Indicator class={styles.checkIndicator}>
						<Check class={styles.icon} strokeWidth={2.25} aria-hidden="true" />
					</Checkbox.Indicator>
					<Checkbox.HiddenInput />
				</Checkbox.Root>
			{/if}
		{/each}

		{#if matches.length === 0 && !canCreate}
			<p class={styles.empty}>No labels yet. Type a name to create one.</p>
		{/if}
	</div>
</div>
