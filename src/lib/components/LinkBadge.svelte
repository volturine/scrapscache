<script lang="ts">
	import { linkBadge } from '$panda/styles';
	import { Globe } from '@lucide/svelte';

	let { size }: { size: 'editor' | 'display' } = $props();
</script>

<span class={linkBadge[size]} aria-hidden="true">
	<Globe size={size === 'editor' ? 16 : 13} class={linkBadge.glyph} />
</span>
