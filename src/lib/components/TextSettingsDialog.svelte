<script lang="ts">
	// Settings > Text and code: the text size for the whole app, its own size for note
	// titles, and how code blocks are sized and whether their long lines wrap. Each
	// section previews its change, and the app behind the dialog follows as the controls move.
	import {
		iconSizeMd as iconMd,
		markdownStyles,
		textSettingsStyles as styles,
		visuallyHidden
	} from '$panda/styles';
	import { cx } from 'styled-system/css';
	import { dialog, iconButton, noteSurface } from 'styled-system/recipes';
	import { Dialog } from '@ark-ui/svelte/dialog';
	import { RadioGroup } from '@ark-ui/svelte/radio-group';
	import { Slider } from '@ark-ui/svelte/slider';
	import { Switch } from '@ark-ui/svelte/switch';
	import { ArrowLeft, Palette, TextWrap, X } from '@lucide/svelte';
	import { layout } from '#lib/layout.svelte.js';
	import { markdownTokenClass, parseInlineMarkdown } from '#lib/markdown.js';
	import AppDialog from './AppDialog.svelte';
	import {
		CODE_SIZE,
		MARKDOWN_COLORS,
		MARKDOWN_KINDS,
		TEXT_SIZE,
		TITLE_SIZE,
		uiStore,
		type MarkdownColor,
		type MarkdownKind
	} from '#lib/stores/ui.svelte.js';

	let { onClose }: { onClose: () => void } = $props();

	const d = dialog({ presentation: 'appOverlay' });
	const id = $props.id();
	// The settings menu hands focus on by script, which Chrome counts as keyboard focus
	// all the way to a slider's thumb; the thumb's ring follows the last input instead.
	let pointer = $state(false);
	const codeSample = [
		'git commit -m "Bump the version"',
		'curl -fsSL https://example.com/install.sh | sh # a long line that keeps going past the edge'
	];
	const markdownSample = [
		'## Day 1',
		'Ship on **Thursday**, after the _last_ review.',
		'Run `npm test` first.'
	].map((line) => parseInlineMarkdown(line));
	const kindLabels: Record<MarkdownKind, string> = {
		heading: 'Headings',
		emphasis: 'Bold, italic, strike',
		code: 'Code'
	};
	const colorLabels: Record<MarkdownColor, string> = {
		none: 'None',
		amber: 'Amber',
		blue: 'Blue',
		green: 'Green',
		rose: 'Rose'
	};
</script>

{#snippet sizeSlider(
	label: string,
	value: number,
	range: { min: number; max: number; default: number },
	onChange: (size: number) => void
)}
	<Slider.Root
		value={[value]}
		min={range.min}
		max={range.max}
		step={1}
		onValueChange={(details) => onChange(details.value[0])}
	>
		<div class={styles.row}>
			<Slider.Label class={styles.rowLabel}>{label}</Slider.Label>
			<Slider.ValueText class={styles.value}>
				{value} px{value === range.default ? ' · Default' : ''}
			</Slider.ValueText>
		</div>
		<div class={styles.slider}>
			<span class={styles.smallA} aria-hidden="true">A</span>
			<Slider.Control class={styles.sliderControl}>
				<Slider.Track class={styles.track}>
					<Slider.Range class={styles.range} />
					<!-- In the track, so the mark's offset is a share of the track's width. -->
					<Slider.MarkerGroup>
						<Slider.Marker value={range.default} class={styles.marker} />
					</Slider.MarkerGroup>
				</Slider.Track>
				<Slider.Thumb index={0} class={styles.thumb} data-pointer={pointer || undefined}>
					<Slider.HiddenInput />
				</Slider.Thumb>
			</Slider.Control>
			<span class={styles.largeA} aria-hidden="true">A</span>
		</div>
	</Slider.Root>
{/snippet}

{#snippet toggle(
	label: string,
	Icon: typeof TextWrap,
	checked: boolean,
	onChange: (on: boolean) => void
)}
	<Switch.Root
		{checked}
		onCheckedChange={(details) => onChange(details.checked)}
		class={cx(styles.row, styles.switchRoot)}
	>
		<Icon class={styles.rowIcon} aria-hidden="true" />
		<Switch.Label class={styles.rowLabel}>{label}</Switch.Label>
		<Switch.Control class={styles.switchControl}>
			<Switch.Thumb class={styles.switchThumb} />
		</Switch.Control>
		<Switch.HiddenInput />
	</Switch.Root>
{/snippet}

<svelte:window
	onpointerdowncapture={() => (pointer = true)}
	onkeydowncapture={() => (pointer = false)}
/>

<AppDialog
	{onClose}
	classes={{
		...d,
		// The phone's sheet is the whole screen, so nothing is left to dim.
		backdrop: layout.kind === 'phone' ? undefined : d.backdrop,
		positioner: cx(d.positioner, layout.narrow && styles.phonePositioner),
		panel: cx(d.panel, styles.panel, layout.narrow && styles.phonePanel)
	}}
	lazyMount
	unmountOnExit
>
	<div class={cx(styles.header, layout.narrow && styles.phoneHeader)}>
		{#if layout.narrow}
			<Dialog.CloseTrigger
				class={iconButton({ variant: 'ghost', size: 'compact' })}
				aria-label="Back"
			>
				<ArrowLeft class={iconMd} aria-hidden="true" />
			</Dialog.CloseTrigger>
		{/if}
		<Dialog.Title class={styles.title}>Text and code</Dialog.Title>
		{#if !layout.narrow}
			<Dialog.CloseTrigger
				class={iconButton({ variant: 'ghost', size: 'compact' })}
				aria-label="Close"
			>
				<X class={iconMd} aria-hidden="true" />
			</Dialog.CloseTrigger>
		{/if}
	</div>

	<div class={styles.body}>
		<h3 class={styles.sectionLabel}>Text</h3>
		<section class={styles.card} aria-label="Text">
			<div class={styles.preview}>
				<div class={cx(noteSurface({ color: 'brown' }), styles.sampleNote)}>
					<span class={styles.sampleTitle}>Groceries</span>
					<span>Sourdough bread, oat milk and two avocados.</span>
				</div>
				<p class={styles.caption}>
					App text covers menus, labels, headings and what you write in a note.
				</p>
			</div>
			{@render sizeSlider(
				'App text',
				uiStore.textSize,
				TEXT_SIZE,
				(size) => (uiStore.textSize = size)
			)}
			<div class={styles.rowRule}>
				{@render sizeSlider(
					'Note titles',
					uiStore.titleSize,
					TITLE_SIZE,
					(size) => (uiStore.titleSize = size)
				)}
			</div>
		</section>

		<h3 class={styles.sectionLabel}>Code blocks</h3>
		<section class={styles.card} aria-label="Code blocks">
			<div class={cx(styles.preview, markdownStyles, styles.sampleCode)}>
				<pre class="markdown-block-surface markdown-code-block note-scrollbar-hidden"><code
						>{#each codeSample as line (line)}<span class="markdown-code-line">{line}</span
							>{/each}</code
					></pre>
				<p class={styles.caption}>
					Wrapping is for cards; while you edit a note, long lines always wrap.
				</p>
			</div>
			{@render sizeSlider(
				'Code size',
				uiStore.codeSize,
				CODE_SIZE,
				(size) => (uiStore.codeSize = size)
			)}
			<div class={styles.rowRule}>
				{@render toggle(
					'Wrap long lines',
					TextWrap,
					uiStore.codeWrap,
					(on) => (uiStore.codeWrap = on)
				)}
			</div>
		</section>

		<h3 class={styles.sectionLabel}>Markdown</h3>
		<section class={styles.card} aria-label="Markdown">
			<div class={styles.preview}>
				<div class={cx(markdownStyles, 'markdown-raw', styles.sampleMarkdown)}>
					{#each markdownSample as tokens, index (index)}
						<p>
							{#each tokens as token, tokenIndex (tokenIndex)}<span
									class={markdownTokenClass(token, true)}
								>
									{token.text}
								</span>{/each}
						</p>
					{/each}
				</div>
				<p class={styles.caption}>
					{uiStore.markdownColor
						? 'Headings, emphasis and code each take the colour you pick.'
						: 'Marks stay grey; bold and italic show as bold and italic.'}
				</p>
			</div>
			{@render toggle(
				'Colour the syntax',
				Palette,
				uiStore.markdownColor,
				(on) => (uiStore.markdownColor = on)
			)}
			{#if uiStore.markdownColor}
				{#each MARKDOWN_KINDS as kind (kind)}
					{@const labelId = `${id}-md-${kind}`}
					<RadioGroup.Root
						value={uiStore.markdownColors[kind]}
						orientation="horizontal"
						onValueChange={(details) => {
							if (details.value) uiStore.setMarkdownColor(kind, details.value as MarkdownColor);
						}}
						class={cx(styles.row, styles.rowRule, styles.swatchRow)}
						aria-labelledby={labelId}
					>
						<RadioGroup.Label id={labelId} class={styles.rowLabel}>
							{kindLabels[kind]}
						</RadioGroup.Label>
						<div class={styles.swatches}>
							{#each MARKDOWN_COLORS as color (color)}
								<RadioGroup.Item value={color} class={styles.swatchItem} title={colorLabels[color]}>
									<RadioGroup.ItemText class={visuallyHidden}>
										{colorLabels[color]}
									</RadioGroup.ItemText>
									<span
										data-swatch
										class={cx(styles.swatch, styles.swatchColor[color])}
										aria-hidden="true"
									></span>
									<RadioGroup.ItemHiddenInput />
								</RadioGroup.Item>
							{/each}
						</div>
					</RadioGroup.Root>
				{/each}
			{/if}
		</section>
	</div>
</AppDialog>
