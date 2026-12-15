<script lang="ts">
	// The two filter buttons inside the search field: Label, and Filters (one panel with
	// heading + Clear, colour swatches, Type, Edited, Has a reminder, and Search in /
	// Include archived). Filters work with or without typed text.
	import { goto } from '$app/navigation';
	import { Menu } from '@ark-ui/svelte/menu';
	import { Check, ListFilter, Tag } from '@lucide/svelte';
	import { onDestroy } from 'svelte';
	import { cx } from 'styled-system/css';
	import { iconButton, menuItem, noteSurface } from 'styled-system/recipes';
	import { iconSizeMd as iconMd, popover, searchStyles as styles } from '$panda/styles';
	import { getAppOverlayHost, portalToAppOverlay } from '#lib/appViewport.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { NOTE_COLOR_NAMES, NOTE_COLOR_ORDER } from '#lib/types.js';
	import {
		EDITED_NAMES,
		SEARCH_EDITED,
		SEARCH_TYPES,
		TYPE_NAMES,
		type SearchEdited
	} from '#lib/search.js';
	import { PLACE_NAMES, type SearchedView, type SearchPlace } from '#lib/searchElsewhere.js';
	import { pathForView } from '#lib/viewRoutes.js';

	let {
		here,
		onOpenChange
	}: {
		here: SearchedView;
		onOpenChange?: (open: boolean) => void;
	} = $props();

	const PLACES: readonly SearchPlace[] = ['notes', 'archive', 'trash'];
	const EDITED_SHORT_NAMES: Record<SearchEdited, string> = {
		today: 'Today',
		week: 'Week',
		month: 'Month',
		year: 'Year'
	};

	const id = $props.id();
	const ids = {
		type: `${id}-type`,
		edited: `${id}-edited`,
		scope: `${id}-scope`
	};

	let filtersHighlighted = $state<string | null>(null);

	const filters = $derived(uiStore.searchFilters);
	const labels = $derived(
		notesStore.labels.toSorted((a, b) =>
			a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
		)
	);
	const labelName = $derived(
		filters.label === null ? null : (notesStore.labelsById.get(filters.label)?.name ?? null)
	);
	const filterCount = $derived(
		(filters.color !== null ? 1 : 0) +
			(filters.type !== null ? 1 : 0) +
			(filters.edited !== null ? 1 : 0) +
			(filters.reminder ? 1 : 0) +
			(uiStore.searchArchiveToo ? 1 : 0)
	);

	const labelTitle = $derived(labelName === null ? 'Label' : `Label: ${labelName}`);
	const filtersTitle = $derived(filterCount > 0 ? `Filters: ${filterCount} on` : 'Filters');

	const triggerClass = cx(
		iconButton({ variant: 'ghost', size: { base: 'compact', md: 'standard' } }),
		styles.trigger
	);
	const itemClass = cx(menuItem({ density: 'compact' }), styles.item);
	const positioning = { placement: 'bottom-end' as const, boundary: getAppOverlayHost };

	type MenuKey = 'label' | 'filters';
	const openMenus: Record<MenuKey, boolean> = {
		label: false,
		filters: false
	};

	function setMenuOpen(key: MenuKey, open: boolean) {
		if (openMenus[key] === open) return;
		const wasOpen = openMenus.label || openMenus.filters;
		openMenus[key] = open;
		const isOpen = openMenus.label || openMenus.filters;
		if (isOpen !== wasOpen) onOpenChange?.(isOpen);
	}

	onDestroy(() => {
		if (openMenus.label || openMenus.filters) {
			onOpenChange?.(false);
		}
	});

	/** Keep focus in the search field across mousedown so Safari does not blur and close an empty search. */
	function keepFocusOnMouseDown(event: MouseEvent) {
		event.preventDefault();
	}

	/** Clear resets the whole panel (and the label): after it the Filters button reads plain again. */
	function clearFilters() {
		uiStore.clearSearchFilters();
		uiStore.searchArchiveToo = false;
		// Clear leaves the DOM once no filter is active; drop its highlight so keyboard navigation restarts cleanly.
		if (filtersHighlighted === 'clear') {
			filtersHighlighted = null;
		}
	}

	/** Move the search (and its filters) to another place. */
	function setPlace(next: SearchPlace) {
		if (next === here) return;
		const path = pathForView(next);
		if (!path) return;
		uiStore.setView(next, null, uiStore.search, filters);
		void goto(path);
	}
</script>

{#snippet check()}
	<Menu.ItemIndicator><Check size={14} aria-hidden="true" /></Menu.ItemIndicator>
{/snippet}

<div class={styles.triggers} data-search-filters>
	<Menu.Root
		{positioning}
		aria-label="Filter by label"
		lazyMount
		unmountOnExit
		onOpenChange={(details) => setMenuOpen('label', details.open)}
	>
		<Menu.Trigger
			class={triggerClass}
			title={labelTitle}
			aria-label={labelTitle}
			data-set={labelName === null ? undefined : ''}
			onmousedown={keepFocusOnMouseDown}
		>
			<Tag class={iconMd} aria-hidden="true" />
		</Menu.Trigger>
		<div {@attach portalToAppOverlay}>
			<Menu.Positioner>
				<Menu.Content
					class={cx(popover, styles.menu)}
					data-search-filter-menu
					onmousedown={keepFocusOnMouseDown}
				>
					<Menu.RadioItemGroup
						value={filters.label ?? ''}
						onValueChange={(details) =>
							uiStore.setSearchFilter('label', details.value === '' ? null : details.value)}
					>
						<Menu.RadioItem value="" class={itemClass}>
							{@render check()}
							<Menu.ItemText>Any label</Menu.ItemText>
						</Menu.RadioItem>
						{#each labels as label (label.id)}
							<Menu.RadioItem value={label.id} class={itemClass}>
								{@render check()}
								<Menu.ItemText>{label.name}</Menu.ItemText>
							</Menu.RadioItem>
						{/each}
					</Menu.RadioItemGroup>
				</Menu.Content>
			</Menu.Positioner>
		</div>
	</Menu.Root>

	<Menu.Root
		{positioning}
		aria-label="Filters"
		closeOnSelect={false}
		lazyMount
		unmountOnExit
		bind:highlightedValue={filtersHighlighted}
		onOpenChange={(details) => setMenuOpen('filters', details.open)}
	>
		<Menu.Trigger
			class={triggerClass}
			title={filtersTitle}
			aria-label={filtersTitle}
			data-set={filterCount > 0 ? '' : undefined}
			onmousedown={keepFocusOnMouseDown}
		>
			<ListFilter class={iconMd} aria-hidden="true" />
		</Menu.Trigger>
		<div {@attach portalToAppOverlay}>
			<Menu.Positioner>
				<Menu.Content
					class={cx(popover, styles.panel)}
					data-search-filter-menu
					onmousedown={keepFocusOnMouseDown}
				>
					<div class={styles.heading}>
						<span class={styles.sectionLabel}>Filters</span>
						{#if uiStore.searchFiltering}
							<Menu.Item
								value="clear"
								closeOnSelect={false}
								aria-label="Clear filters"
								class={styles.clear}
								onSelect={clearFilters}
							>
								Clear
							</Menu.Item>
						{/if}
					</div>

					<div role="group" aria-label="Colour" class={styles.colorGroup}>
						<div class={styles.swatches}>
							{#each NOTE_COLOR_ORDER as color (color)}
								<Menu.CheckboxItem
									value={color}
									checked={filters.color === color}
									closeOnSelect={false}
									onCheckedChange={(checked) =>
										uiStore.setSearchFilter('color', checked ? color : null)}
									class={cx(styles.swatch, noteSurface({ color }))}
									aria-label={NOTE_COLOR_NAMES[color]}
									title={NOTE_COLOR_NAMES[color]}
								>
									<Menu.ItemIndicator class={styles.swatchCheck}>
										<Check size={12} aria-hidden="true" />
									</Menu.ItemIndicator>
								</Menu.CheckboxItem>
							{/each}
						</div>
					</div>

					<div class={styles.controlRow}>
						<span id={ids.type} class={styles.controlLabel}>Type</span>
						<div role="group" aria-labelledby={ids.type} class={styles.segment}>
							{#each SEARCH_TYPES as type (type)}
								<Menu.CheckboxItem
									value={type}
									checked={filters.type === type}
									closeOnSelect={false}
									onCheckedChange={(checked) =>
										uiStore.setSearchFilter('type', checked ? type : null)}
									class={styles.segmentItem}
								>
									<Menu.ItemText>{TYPE_NAMES[type]}</Menu.ItemText>
								</Menu.CheckboxItem>
							{/each}
						</div>
					</div>

					<div class={styles.controlRow}>
						<span id={ids.edited} class={styles.controlLabel}>Edited</span>
						<div role="group" aria-labelledby={ids.edited} class={styles.segment}>
							{#each SEARCH_EDITED as edited (edited)}
								<Menu.CheckboxItem
									value={edited}
									checked={filters.edited === edited}
									closeOnSelect={false}
									onCheckedChange={(checked) =>
										uiStore.setSearchFilter('edited', checked ? edited : null)}
									class={styles.segmentItem}
									aria-label={EDITED_NAMES[edited]}
									title={EDITED_NAMES[edited]}
								>
									<Menu.ItemText>{EDITED_SHORT_NAMES[edited]}</Menu.ItemText>
								</Menu.CheckboxItem>
							{/each}
						</div>
					</div>

					<Menu.CheckboxItem
						value="reminder"
						checked={filters.reminder}
						closeOnSelect={false}
						onCheckedChange={(checked) => uiStore.setSearchFilter('reminder', checked)}
						class={styles.switchRow}
					>
						<Menu.ItemText class={styles.controlLabel}>Has a reminder</Menu.ItemText>
						<span class={styles.switchControl} aria-hidden="true">
							<span class={styles.switchThumb}></span>
						</span>
					</Menu.CheckboxItem>

					{#if here !== 'label'}
						<Menu.Separator class={styles.separator} />
						<div class={styles.controlRow}>
							<span id={ids.scope} class={styles.controlLabel}>Search in</span>
							<Menu.RadioItemGroup
								value={here}
								onValueChange={(details) => setPlace(details.value as SearchPlace)}
								class={styles.segment}
								aria-labelledby={ids.scope}
							>
								{#each PLACES as place (place)}
									<Menu.RadioItem
										value={place}
										closeOnSelect={place !== here}
										class={styles.segmentItem}
									>
										<Menu.ItemText>{PLACE_NAMES[place]}</Menu.ItemText>
									</Menu.RadioItem>
								{/each}
							</Menu.RadioItemGroup>
						</div>
						{#if here === 'notes'}
							<Menu.CheckboxItem
								value="include-archived"
								checked={uiStore.searchArchiveToo}
								closeOnSelect={false}
								onCheckedChange={(checked) => (uiStore.searchArchiveToo = checked)}
								class={styles.switchRow}
							>
								<Menu.ItemText class={styles.controlLabel}>Include archived</Menu.ItemText>
								<span class={styles.switchControl} aria-hidden="true">
									<span class={styles.switchThumb}></span>
								</span>
							</Menu.CheckboxItem>
						{/if}
					{/if}
				</Menu.Content>
			</Menu.Positioner>
		</div>
	</Menu.Root>
</div>
