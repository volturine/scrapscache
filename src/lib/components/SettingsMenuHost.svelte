<script lang="ts">
	// Host for tests: Menu.Item components need a Menu context to exist in, and
	// their selection only registers while the menu is open.
	import { Menu } from '@ark-ui/svelte/menu';
	import type { Component } from 'svelte';

	let { settings: Settings }: { settings: Component } = $props();
</script>

<Menu.Root>
	<Menu.Trigger>Open settings menu</Menu.Trigger>
	<Menu.Positioner>
		<Menu.Content>
			<Settings />
		</Menu.Content>
	</Menu.Positioner>
</Menu.Root>
