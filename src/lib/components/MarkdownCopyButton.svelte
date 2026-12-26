<script lang="ts">
	import { Check, Copy } from '@lucide/svelte';
	import { onDestroy } from 'svelte';
	import { pressOnTouchRelease } from '#lib/touchPress.js';
	import { writeClipboardText } from '#lib/utils.js';

	let { text, label }: { text: () => string; label: 'table' | 'code' } = $props();
	let copied = $state(false);
	let resetTimer: ReturnType<typeof setTimeout> | null = null;

	function keepEditorFocus(event: PointerEvent) {
		event.preventDefault();
		event.stopPropagation();
	}

	/** iOS can snap a tap beside the button onto it; only its mouse events arrive here. */
	function keepSnappedTapUnfocused(event: MouseEvent) {
		event.preventDefault();
	}

	async function copyBlock(event: MouseEvent) {
		event.stopPropagation();
		if (!(await writeClipboardText(text()))) return;
		copied = true;
		if (resetTimer !== null) clearTimeout(resetTimer);
		resetTimer = setTimeout(() => {
			copied = false;
			resetTimer = null;
		}, 1200);
	}

	onDestroy(() => {
		if (resetTimer !== null) clearTimeout(resetTimer);
	});
</script>

<button
	type="button"
	contenteditable="false"
	class="markdown-block-copy"
	aria-label={copied ? `Copied ${label}` : `Copy ${label}`}
	title={copied ? 'Copied' : `Copy ${label}`}
	{@attach pressOnTouchRelease}
	onpointerdown={keepEditorFocus}
	onmousedown={keepSnappedTapUnfocused}
	onclick={copyBlock}
>
	{#if copied}
		<Check aria-hidden="true" />
	{:else}
		<Copy aria-hidden="true" />
	{/if}
</button>
