<script lang="ts">
	import { focusFirstCard, keyboardFocused } from '#lib/cardFocus.js';
	import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
	import { undoBarStyles as styles } from '$panda/styles';
	import { button } from 'styled-system/recipes';

	/** The button goes with its bar, so the keyboard goes to the card that came back. */
	function undo() {
		const back = keyboardFocused() ? actionUndo.past.at(-1)?.noteIds : undefined;
		actionUndo.undo();
		if (back) void focusFirstCard(back);
	}
</script>

<!-- Always mounted: screen readers announce what changes inside a live region that
     already exists, not one created together with its text. -->
<div class={actionUndo.bar ? styles.bar : undefined} data-undo-bar role="status">
	{#if actionUndo.bar}
		<span class={styles.message}>{actionUndo.bar}</span>
		{#if actionUndo.barUndoes}
			<button type="button" class={button({ variant: 'ghost', size: 'xs' })} onclick={undo}>
				Undo
			</button>
		{/if}
	{/if}
</div>
