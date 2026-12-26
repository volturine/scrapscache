<script lang="ts">
	import {
		appIconStyles,
		iconSizeMd as iconMd,
		popover,
		settingsMenuStyles as styles
	} from '$panda/styles';
	import { cx } from 'styled-system/css';
	import { iconButton, menuItem } from 'styled-system/recipes';
	import { Menu } from '@ark-ui/svelte/menu';
	import { Portal } from '@ark-ui/svelte/portal';
	import { ChevronRight, Download, EllipsisVertical, Settings, Type, Upload } from '@lucide/svelte';
	import { resolve } from '$app/paths';
	import { uiStore, type Layout, type Theme } from '#lib/stores/ui.svelte.js';
	import MenuBackLayer from './MenuBackLayer.svelte';
	import MenuChoiceRow from './MenuChoiceRow.svelte';
	import Tooltip from './Tooltip.svelte';
	import PwaInstallSettings from './PwaInstallSettings.svelte';
	import ReminderNotificationSettings from './ReminderNotificationSettings.svelte';
	import ReminderLanguageSettings from './ReminderLanguageSettings.svelte';
	import StorageSettings from './StorageSettings.svelte';
	import ServerSettings from './ServerSettings.svelte';
	import { isNativeApp } from '#lib/native.js';
	import { onPressOutside } from '#lib/pressOutside.js';
	import { iconArt } from '#lib/appIconArt.js';
	import { describeChoice, masterName } from '#lib/native/appIcon.js';
	import { appIconStore } from '#lib/stores/appIcon.svelte.js';

	let {
		open = $bindable(false),
		onExport,
		onImport,
		onTextSettings,
		onAppIcon,
		importing = false,
		importError = '',
		phone = false,
		placement = 'bottom-end'
	}: {
		open?: boolean;
		onExport: () => void;
		onImport: () => void;
		/** Opens Text and code; the dialog lives outside the menu, which closes. */
		onTextSettings: () => void;
		/** Opens App icon, in the iPhone app; like Text and code, it lives outside the menu. */
		onAppIcon: () => void;
		importing?: boolean;
		importError?: string;
		/** On a phone this is the "More" menu; its places are in the tab bar and the Labels tab. */
		phone?: boolean;
		/** Where the menu opens from its trigger; in iPhone Duo's column it opens to the left. */
		placement?: 'bottom-end' | 'left-start';
	} = $props();

	const menuItemClass = cx(menuItem({ density: 'compact' }), styles.row);
	const themes: { value: Theme; label: string }[] = [
		{ value: 'system', label: 'System' },
		{ value: 'light', label: 'Light' },
		{ value: 'dark', label: 'Dark' }
	];
	const layouts: { value: Layout; label: string }[] = [
		{ value: 'grid', label: 'Grid' },
		{ value: 'list', label: 'List' }
	];
	const textStatus = $derived(
		`${uiStore.textSize} px text · code ${uiStore.codeWrap ? 'wraps' : 'scrolls'}`
	);
	const iconMaster = $derived(masterName(appIconStore.choice));
	// The row shows once iOS has said the device can change the icon.
	$effect(() => {
		void appIconStore.load();
	});
	let trigger = $state<HTMLElement | null>(null);
	let content = $state<HTMLElement | null>(null);
	// The menu closes itself on a mouse press outside, which goes through to what it lands on.
	$effect(() => {
		if (!open) return;
		return onPressOutside(
			() => [content, trigger],
			(event) => {
				if (event.pointerType !== 'mouse') open = false;
			}
		);
	});
	const id = $props.id();
	const ids = {
		appearance: `${id}-appearance`,
		text: `${id}-text`,
		textStatus: `${id}-text-status`,
		icon: `${id}-icon`,
		iconStatus: `${id}-icon-status`,
		data: `${id}-data`,
		about: `${id}-about`
	};
</script>

<Menu.Root bind:open positioning={{ placement }} closeOnSelect={false}>
	<MenuBackLayer />
	<Tooltip content={phone ? 'More' : 'Settings'}>
		<Menu.Trigger
			bind:ref={trigger}
			class={iconButton({ variant: 'ghost', size: { base: 'compact', sm: 'standard' } })}
			aria-label={phone ? 'More' : 'Settings'}
			data-settings-trigger
		>
			{#if phone}
				<EllipsisVertical class={iconMd} aria-hidden="true" />
			{:else}
				<Settings class={iconMd} aria-hidden="true" />
			{/if}
		</Menu.Trigger>
	</Tooltip>
	<!-- In iPhone Duo's column the trigger sits in a clipped stack; the menu escapes it. -->
	<Portal disabled={placement !== 'left-start'}>
		<Menu.Positioner class={styles.positioner}>
			<Menu.Content bind:ref={content} class={cx(popover, styles.popover)}>
				<Menu.ItemGroup class={styles.section} aria-labelledby={ids.appearance}>
					<Menu.ItemGroupLabel id={ids.appearance} class={styles.sectionLabel}>
						Appearance
					</Menu.ItemGroupLabel>
					<MenuChoiceRow
						label="Theme"
						options={themes}
						value={uiStore.theme}
						onChange={(theme) => uiStore.setTheme(theme)}
					/>
					<MenuChoiceRow
						label="Layout"
						options={layouts}
						value={uiStore.layout}
						onChange={(layout) => (uiStore.layout = layout)}
					/>
					{#if appIconStore.supported}
						<Menu.Item
							value="app-icon"
							onSelect={onAppIcon}
							class={cx(menuItem({ density: 'compact' }), styles.deviceRow)}
							aria-labelledby={ids.icon}
							aria-describedby={ids.iconStatus}
						>
							<span class={cx(styles.deviceIcon, appIconStyles.menuIcon)} aria-hidden="true">
								{#if iconMaster}
									<img src={iconArt(iconMaster)} alt="" class={appIconStyles.menuArt} />
								{:else}
									<!-- Automatic follows iOS's appearance, as the home screen does,
									     not the app's own theme. -->
									<picture>
										<source
											srcset={iconArt('dark-tilted-amber')}
											media="(prefers-color-scheme: dark)"
										/>
										<img src={iconArt('light-tilted-peach')} alt="" class={appIconStyles.menuArt} />
									</picture>
								{/if}
							</span>
							<span class={styles.deviceText}>
								<span id={ids.icon} class={styles.deviceLabel}>App icon</span>
								<span id={ids.iconStatus} class={styles.status}>
									{describeChoice(appIconStore.choice)}
								</span>
							</span>
							<ChevronRight class={styles.deviceChevron} aria-hidden="true" />
						</Menu.Item>
					{/if}
					<Menu.Item
						value="text-settings"
						onSelect={onTextSettings}
						class={cx(menuItem({ density: 'compact' }), styles.deviceRow)}
						aria-labelledby={ids.text}
						aria-describedby={ids.textStatus}
					>
						<Type class={styles.deviceIcon} aria-hidden="true" />
						<span class={styles.deviceText}>
							<span id={ids.text} class={styles.deviceLabel}>Text and code</span>
							<span id={ids.textStatus} class={styles.status}>{textStatus}</span>
						</span>
						<ChevronRight class={styles.deviceChevron} aria-hidden="true" />
					</Menu.Item>
				</Menu.ItemGroup>

				<Menu.ItemGroup class={styles.section} aria-labelledby={ids.data}>
					<Menu.ItemGroupLabel id={ids.data} class={styles.sectionLabel}>
						Data on this device
					</Menu.ItemGroupLabel>
					<Menu.Item value="export" onSelect={onExport} class={menuItemClass}>
						<Download class={styles.deviceIcon} aria-hidden="true" />
						Back up notes…
					</Menu.Item>
					<Menu.Item value="import" disabled={importing} onSelect={onImport} class={menuItemClass}>
						<Upload class={styles.deviceIcon} aria-hidden="true" />
						Restore from a backup…
					</Menu.Item>
					<PwaInstallSettings />
					<StorageSettings />
					{#if isNativeApp()}
						<!-- The menu keeps its content mounted while closed, and on opening it
						     focuses the first field in it: an address field left expanded would
						     bring the keyboard up. The row starts collapsed at every open. -->
						{#key open}
							<ServerSettings />
						{/key}
					{/if}
					<ReminderNotificationSettings />
					<ReminderLanguageSettings />
				</Menu.ItemGroup>

				<Menu.ItemGroup class={styles.section} aria-labelledby={ids.about}>
					<Menu.ItemGroupLabel id={ids.about} class={styles.sectionLabel}>
						About
					</Menu.ItemGroupLabel>
					<div class={styles.links}>
						<Menu.Item value="issue">
							{#snippet asChild(props)}
								<a
									{...props()}
									href="https://github.com/volturine/scrapscache/issues/new/choose"
									target="_blank"
									rel="noreferrer"
									class={styles.link}
								>
									Report an issue
								</a>
							{/snippet}
						</Menu.Item>
						<Menu.Item value="privacy">
							{#snippet asChild(props)}
								<a {...props()} href={resolve('privacy')} class={styles.link}>Privacy</a>
							{/snippet}
						</Menu.Item>
						<Menu.Item value="terms">
							{#snippet asChild(props)}
								<a {...props()} href={resolve('terms')} class={styles.link}>Terms</a>
							{/snippet}
						</Menu.Item>
						<Menu.Item value="support">
							{#snippet asChild(props)}
								<a {...props()} href={resolve('support')} class={styles.link}>Support</a>
							{/snippet}
						</Menu.Item>
					</div>
				</Menu.ItemGroup>
				{#if importError}<p class={styles.alert} role="alert">{importError}</p>{/if}
			</Menu.Content>
		</Menu.Positioner>
	</Portal>
</Menu.Root>
