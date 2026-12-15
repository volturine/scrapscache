<script lang="ts">
	// The two filter buttons inside the search field: Label, and Filters (one panel with
	// heading + Clear, colour swatches, Type, Edited, Has a reminder, and Search in).
	// Filters work with or without typed text.
	import { goto } from '$app/navigation';
	import { Menu } from '@ark-ui/svelte/menu';
	import { Check, ListFilter, Tag } from '@lucide/svelte';
	import { onDestroy } from 'svelte';
	import { cx } from 'styled-system/css';
	import { iconButton, menuItem } from 'styled-system/recipes';
	import {
		iconSizeMd as iconMd,
		menuControlStyles as control,
		popover,
		searchStyles as styles
	} from '$panda/styles';
	import { getAppOverlayHost, portalToAppOverlay } from '#lib/appViewport.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import {
		EDITED_NAMES,
		SEARCH_EDITED,
		SEARCH_TYPES,
		TYPE_NAMES,
		type SearchEdited
	} from '#lib/search.js';
	import { PLACE_NAMES, type SearchedView, type SearchPlace } from '#lib/searchElsewhere.js';
	import { pathForView } from '#lib/viewRoutes.js';
	import MenuChoiceRow from './MenuChoiceRow.svelte';
	import MenuColorSwatches from './MenuColorSwatches.svelte';

	let {
		here,
		onOpenChange
	}: {
		here: SearchedView;
		onOpenChange?: (open: boolean) => void;
	} = $props();

	const PLACES = (['notes', 'archive', 'trash'] as const).map((place) => ({
		value: place,
		label: PLACE_NAMES[place]
	}));
	const TYPES = SEARCH_TYPES.map((type) => ({ value: type, label: TYPE_NAMES[type] }));
	const EDITED_SHORT_NAMES: Record<SearchEdited, string> = {
		today: 'Today',
		week: 'Week',
		month: 'Month',
		year: 'Year'
	};
	const EDITED = SEARCH_EDITED.map((edited) => ({
		value: edited,
		label: EDITED_SHORT_NAMES[edited],
		title: EDITED_NAMES[edited]
	}));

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
			(filters.reminder ? 1 : 0)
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
		// Clear leaves the DOM once no filter is active; drop its highlight so keyboard navigation restarts cleanly.
		if (filtersHighlighted === 'clear') {
			filtersHighlighted = null;
		}
	}

	/** Move the search (and its filters) to another place. */
	function setPlace(next: SearchPlace) {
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
						<MenuColorSwatches
							value={filters.color}
							onChange={(color) => uiStore.setSearchFilter('color', color)}
							onClear={() => uiStore.setSearchFilter('color', null)}
						/>
					</div>

					<MenuChoiceRow
						label="Type"
						options={TYPES}
						value={filters.type}
						onChange={(type) => uiStore.setSearchFilter('type', type)}
						onClear={() => uiStore.setSearchFilter('type', null)}
					/>
					<MenuChoiceRow
						label="Edited"
						options={EDITED}
						value={filters.edited}
						onChange={(edited) => uiStore.setSearchFilter('edited', edited)}
						onClear={() => uiStore.setSearchFilter('edited', null)}
					/>

					<Menu.CheckboxItem
						value="reminder"
						checked={filters.reminder}
						closeOnSelect={false}
						onCheckedChange={(checked) => uiStore.setSearchFilter('reminder', checked)}
						class={styles.switchRow}
					>
						<Menu.ItemText class={control.label}>Has a reminder</Menu.ItemText>
						<span class={styles.switchControl} aria-hidden="true">
							<span class={styles.switchThumb}></span>
						</span>
					</Menu.CheckboxItem>

					{#if here !== 'label'}
						<Menu.Separator class={styles.separator} />
						<MenuChoiceRow
							label="Search in"
							options={PLACES}
							value={here}
							onChange={setPlace}
							closeOnChange
						/>
					{/if}
				</Menu.Content>
			</Menu.Positioner>
		</div>
	</Menu.Root>
</div>
