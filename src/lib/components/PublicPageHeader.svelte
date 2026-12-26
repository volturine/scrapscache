<script lang="ts">
	import { resolve } from '$app/paths';
	import { publicPageStyles as styles } from '$panda/styles';
	import { ArrowLeft } from '@lucide/svelte';
</script>

<header class={styles.header}>
	<div class={styles.headerInner}>
		<a href={resolve('')} class={styles.backLink}>
			<ArrowLeft class={styles.iconSm} aria-hidden="true" />
			Back to Notes
		</a>
		<span class={styles.brand}> Scraps Cache </span>
	</div>
</header>
