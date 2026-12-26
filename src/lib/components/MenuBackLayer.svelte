<script lang="ts">
	// Inside a Menu.Root: the browser's Back closes the menu, not the page under it.
	import { useMenuContext } from '@ark-ui/svelte/menu';
	import { layerWhile } from '#lib/backLayers.svelte.js';

	const menu = useMenuContext();
	layerWhile(
		() => menu().open,
		'menu',
		() => menu().setOpen(false)
	);
</script>
