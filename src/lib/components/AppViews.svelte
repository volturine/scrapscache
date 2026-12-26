<script lang="ts">
	import { afterNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { backLayers } from '#lib/backLayers.svelte.js';
	import { uiStore, type View } from '#lib/stores/ui.svelte.js';
	import { viewForPath } from '#lib/viewRoutes.js';
	import NotesHomeView from '#lib/components/views/NotesHomeView.svelte';
	import LabelView from '#lib/components/views/LabelView.svelte';
	import ArchiveView from '#lib/components/views/ArchiveView.svelte';
	import TrashView from '#lib/components/views/TrashView.svelte';
	import RemindersView from '#lib/components/views/RemindersView.svelte';
	import KanbanView from '#lib/components/views/KanbanView.svelte';
	import SearchResults from '#lib/components/SearchResults.svelte';
	import LabelsScreen from '#lib/components/LabelsScreen.svelte';

	/** The phone's Labels screen and a search's results cover the view, which stays mounted. */
	const shown = (view: View) => !uiStore.labelsOpen && !uiStore.searching && uiStore.view === view;

	function applyPath(pathname: string) {
		const target = viewForPath(pathname);
		if (target.view !== uiStore.view || target.labelId !== uiStore.activeLabelId) {
			uiStore.setView(target.view, target.labelId);
		}
	}

	applyPath(page.url.pathname);

	afterNavigate(({ to, shallow }) => {
		// After a reload SvelteKit does a whole navigation for the entry of a closed layer.
		if (shallow || backLayers.leaving) return;
		if (to) applyPath(to.url.pathname);
	});
</script>

{#if uiStore.labelsOpen}
	<LabelsScreen />
{/if}
<div hidden={uiStore.labelsOpen}>
	<SearchResults />
</div>
{#if uiStore.opened.notes}
	<div hidden={!shown('notes')}>
		<NotesHomeView />
	</div>
{/if}
{#if uiStore.opened.label}
	<div hidden={!shown('label')}>
		<LabelView />
	</div>
{/if}
{#if uiStore.opened.archive}
	<div hidden={!shown('archive')}>
		<ArchiveView />
	</div>
{/if}
{#if uiStore.opened.trash}
	<div hidden={!shown('trash')}>
		<TrashView />
	</div>
{/if}
{#if uiStore.opened.reminders}
	<div hidden={!shown('reminders')}>
		<RemindersView />
	</div>
{/if}
{#if uiStore.opened.kanban}
	<div hidden={!shown('kanban')}>
		<KanbanView />
	</div>
{/if}
