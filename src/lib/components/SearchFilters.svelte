<script lang="ts">
	// The two filter buttons inside the search field: Label, and Filters (Colour, Type,
	// Edited, Search in as nested submenus, plus Has a reminder and Clear filters).
	// Filters work with or without typed text.
	import { goto } from '$app/navigation';
	import { Menu } from '@ark-ui/svelte/menu';
	import { Check, ChevronRight, ListFilter, Tag } from '@lucide/svelte';
	import { onDestroy } from 'svelte';
	import { cx } from 'styled-system/css';
	import { iconButton, menuItem, noteSurface } from 'styled-system/recipes';
	import { iconSizeMd as iconMd, popover, searchStyles as styles } from '$panda/styles';
	import { getAppOverlayHost, portalToAppOverlay } from '#lib/appViewport.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { NOTE_COLOR_NAMES, NOTE_COLOR_ORDER, type NoteColor } from '#lib/types.js';
	import {
		activeFilterCount,
		EDITED_NAMES,
		SEARCH_EDITED,
		SEARCH_TYPES,
		TYPE_NAMES,
		type SearchEdited,
		type SearchType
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

	type Scope = SearchPlace | 'notes-archive';
	const SCOPES: readonly Scope[] = ['notes', 'notes-archive', 'archive', 'trash'];
	const SCOPE_NAMES: Record<Scope, string> = {
		...PLACE_NAMES,
		'notes-archive': 'Notes and Archive'
	};

	const menuId = $props.id();
	const filters = $derived(uiStore.searchFilters);
	const scope = $derived<Scope>(
		here === 'notes' && uiStore.searchArchiveToo
			? 'notes-archive'
			: here === 'label'
				? 'notes'
				: here
	);
	const labels = $derived(
		notesStore.labels.toSorted((a, b) =>
			a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
		)
	);
	const labelName = $derived(
		filters.label === null ? null : (notesStore.labelsById.get(filters.label)?.name ?? null)
	);
	const colorName = $derived(filters.color === null ? null : NOTE_COLOR_NAMES[filters.color]);
	const typeName = $derived(filters.type === null ? null : TYPE_NAMES[filters.type]);
	const editedName = $derived(filters.edited === null ? null : EDITED_NAMES[filters.edited]);
	const scopeValue = $derived(
		here === 'notes' && uiStore.searchArchiveToo ? SCOPE_NAMES['notes-archive'] : null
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
	const submenuPositioning = { boundary: getAppOverlayHost };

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

	/** Where to look: the archive joins Notes in place; another place is its own view. */
	function setScope(next: Scope) {
		if (next === scope) return;
		const place: SearchPlace = next === 'notes-archive' ? 'notes' : next;
		if (here === place) {
			uiStore.searchArchiveToo = next === 'notes-archive';
			return;
		}
		const path = pathForView(place);
		if (!path) return;
		uiStore.setView(place, null, uiStore.search, filters);
		uiStore.searchArchiveToo = next === 'notes-archive';
		void goto(path);
	}
</script>

{#snippet check()}
	<Menu.ItemIndicator><Check size={14} aria-hidden="true" /></Menu.ItemIndicator>
{/snippet}

{#snippet submenuRow(name: string, value: string | null)}
	<span class={styles.submenuLabel}>{name}</span>
	{#if value}
		<span class={styles.submenuValue}>{value}</span>
	{/if}
	<ChevronRight size={14} class={styles.submenuChevron} aria-hidden="true" />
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
		lazyMount
		unmountOnExit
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
					class={cx(popover, styles.menu)}
					data-search-filter-menu
					onmousedown={keepFocusOnMouseDown}
				>
					<Menu.Root
						id={`${menuId}-color`}
						positioning={submenuPositioning}
						aria-label="Colour"
						lazyMount
						unmountOnExit
					>
						<Menu.TriggerItem class={itemClass} onmousedown={keepFocusOnMouseDown}>
							{@render submenuRow('Colour', colorName)}
						</Menu.TriggerItem>
						<div {@attach portalToAppOverlay}>
							<Menu.Positioner>
								<Menu.Content
									class={cx(popover, styles.menu)}
									data-search-filter-menu
									onmousedown={keepFocusOnMouseDown}
								>
									<Menu.RadioItemGroup
										value={filters.color ?? ''}
										onValueChange={(details) =>
											uiStore.setSearchFilter(
												'color',
												details.value === '' ? null : (details.value as NoteColor)
											)}
									>
										<Menu.RadioItem value="" class={itemClass}>
											{@render check()}
											<Menu.ItemText>Any colour</Menu.ItemText>
										</Menu.RadioItem>
										{#each NOTE_COLOR_ORDER as color (color)}
											<Menu.RadioItem value={color} class={itemClass}>
												{@render check()}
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

					<Menu.Root
						id={`${menuId}-type`}
						positioning={submenuPositioning}
						aria-label="Type"
						lazyMount
						unmountOnExit
					>
						<Menu.TriggerItem class={itemClass} onmousedown={keepFocusOnMouseDown}>
							{@render submenuRow('Type', typeName)}
						</Menu.TriggerItem>
						<div {@attach portalToAppOverlay}>
							<Menu.Positioner>
								<Menu.Content
									class={cx(popover, styles.menu)}
									data-search-filter-menu
									onmousedown={keepFocusOnMouseDown}
								>
									<Menu.RadioItemGroup
										value={filters.type ?? ''}
										onValueChange={(details) =>
											uiStore.setSearchFilter(
												'type',
												details.value === '' ? null : (details.value as SearchType)
											)}
									>
										<Menu.RadioItem value="" class={itemClass}>
											{@render check()}
											<Menu.ItemText>Any type</Menu.ItemText>
										</Menu.RadioItem>
										{#each SEARCH_TYPES as type (type)}
											<Menu.RadioItem value={type} class={itemClass}>
												{@render check()}
												<Menu.ItemText>{TYPE_NAMES[type]}</Menu.ItemText>
											</Menu.RadioItem>
										{/each}
									</Menu.RadioItemGroup>
								</Menu.Content>
							</Menu.Positioner>
						</div>
					</Menu.Root>

					<Menu.Root
						id={`${menuId}-edited`}
						positioning={submenuPositioning}
						aria-label="Edited"
						lazyMount
						unmountOnExit
					>
						<Menu.TriggerItem class={itemClass} onmousedown={keepFocusOnMouseDown}>
							{@render submenuRow('Edited', editedName)}
						</Menu.TriggerItem>
						<div {@attach portalToAppOverlay}>
							<Menu.Positioner>
								<Menu.Content
									class={cx(popover, styles.menu)}
									data-search-filter-menu
									onmousedown={keepFocusOnMouseDown}
								>
									<Menu.RadioItemGroup
										value={filters.edited ?? ''}
										onValueChange={(details) =>
											uiStore.setSearchFilter(
												'edited',
												details.value === '' ? null : (details.value as SearchEdited)
											)}
									>
										<Menu.RadioItem value="" class={itemClass}>
											{@render check()}
											<Menu.ItemText>Any time</Menu.ItemText>
										</Menu.RadioItem>
										{#each SEARCH_EDITED as edited (edited)}
											<Menu.RadioItem value={edited} class={itemClass}>
												{@render check()}
												<Menu.ItemText>{EDITED_NAMES[edited]}</Menu.ItemText>
											</Menu.RadioItem>
										{/each}
									</Menu.RadioItemGroup>
								</Menu.Content>
							</Menu.Positioner>
						</div>
					</Menu.Root>

					{#if here !== 'label'}
						<Menu.Root
							id={`${menuId}-scope`}
							positioning={submenuPositioning}
							aria-label="Search in"
							lazyMount
							unmountOnExit
						>
							<Menu.TriggerItem class={itemClass} onmousedown={keepFocusOnMouseDown}>
								{@render submenuRow('Search in', scopeValue)}
							</Menu.TriggerItem>
							<div {@attach portalToAppOverlay}>
								<Menu.Positioner>
									<Menu.Content
										class={cx(popover, styles.menu)}
										data-search-filter-menu
										onmousedown={keepFocusOnMouseDown}
									>
										<Menu.RadioItemGroup
											value={scope}
											onValueChange={(details) => setScope(details.value as Scope)}
										>
											{#each SCOPES as option (option)}
												<Menu.RadioItem value={option} class={itemClass}>
													{@render check()}
													<Menu.ItemText>{SCOPE_NAMES[option]}</Menu.ItemText>
												</Menu.RadioItem>
											{/each}
										</Menu.RadioItemGroup>
									</Menu.Content>
								</Menu.Positioner>
							</div>
						</Menu.Root>
					{/if}

					<Menu.Separator class={styles.separator} />

					<Menu.CheckboxItem
						value="reminder"
						checked={filters.reminder}
						onCheckedChange={(checked) => uiStore.setSearchFilter('reminder', checked)}
						class={itemClass}
					>
						{@render check()}
						<Menu.ItemText>Has a reminder</Menu.ItemText>
					</Menu.CheckboxItem>

					{#if activeFilterCount(filters) > 0}
						<Menu.Separator class={styles.separator} />
						<Menu.Item
							value="clear"
							class={itemClass}
							onSelect={() => uiStore.clearSearchFilters()}
						>
							Clear filters
						</Menu.Item>
					{/if}
				</Menu.Content>
			</Menu.Positioner>
		</div>
	</Menu.Root>
</div>
