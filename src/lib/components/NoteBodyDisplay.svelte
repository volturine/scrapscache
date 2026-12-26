<script lang="ts">
	// A read-only preview of a note. Cards cover it with a shield so a press
	// anywhere drags the card and a click opens the note; attachments, links and
	// checklists are interactive in the editor instead.
	import type { Note } from '#lib/types.js';
	import { noteBody } from 'styled-system/recipes';
	import { noteAttachments, type BodySegment } from '#lib/checklistBody.js';
	import { extractHttpUrls, localLinkCard } from '#lib/linkPreview.js';
	import { isImageAttachment, fileIconLabel } from '#lib/noteImages.js';
	import { displayImageSrc } from '#lib/imageThumb.js';
	import LinkBadge from './LinkBadge.svelte';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { onMount } from 'svelte';
	import { isCanvasAttachment } from '#lib/canvasAttachment.js';
	import {
		canvasPreview,
		filePreview,
		photoPreview,
		markdownStyles,
		noteActionsStyles
	} from '$panda/styles';
	import { checklist } from 'styled-system/recipes';
	import { markdownTokenClass, parseInlineMarkdown, parseMarkdownBlocks } from '#lib/markdown.js';
	import { highlightCodeBlock } from '#lib/codeHighlight.svelte.js';
	import { uiStore } from '#lib/stores/ui.svelte.js';
	import { tableScroll } from '#lib/tableScroll.js';
	import { markTokens, type MatchSegment } from '#lib/search.js';
	import { searchStyles } from '$panda/styles';

	let { note, topRoom = false }: { note: Note; topRoom?: boolean } = $props();

	const CARD_PREVIEW_LIMIT = 64;
	const blocks = $derived(parseMarkdownBlocks(note.body ?? ''));
	const displayBlocks = $derived(
		blocks.length > CARD_PREVIEW_LIMIT ? blocks.slice(0, CARD_PREVIEW_LIMIT) : blocks
	);
	const attachments = $derived(noteAttachments(note));
	const imageAttachments = $derived(attachments.filter(isImageAttachment));
	const photoIds = $derived(new Set(imageAttachments.map((attachment) => attachment.id)));
	const canvases = $derived(attachments.filter(isCanvasAttachment));
	const photos = $derived(imageAttachments.filter((attachment) => !!displayImageSrc(attachment)));
	const pendingPhotos = $derived(
		imageAttachments.filter((attachment) => !displayImageSrc(attachment))
	);
	const files = $derived(
		attachments.filter((a) => !isImageAttachment(a) && !isCanvasAttachment(a))
	);
	const links = $derived(
		extractHttpUrls(note.body ?? '').flatMap((url) => {
			const card = localLinkCard(url);
			return card ? [card] : [];
		})
	);
	const truncated = $derived(blocks.length > CARD_PREVIEW_LIMIT);

	function needsTopRoom(index: number): boolean {
		if (!topRoom) return false;
		if (index === 0) return true;
		if (index === 1) {
			const first = displayBlocks[0];
			return first?.type === 'line' && first.segment.type === 'text' && !first.segment.text;
		}
		return false;
	}
	let contentElement: HTMLDivElement | null = $state(null);

	onMount(() => {
		// Cards only need thumbs. Full bytes load on explicit open / editor focus.
		const node = contentElement;
		const needsThumbOrFile = (note.images ?? []).some((attachment) => {
			if (isImageAttachment(attachment) || isCanvasAttachment(attachment)) {
				return !displayImageSrc(attachment);
			}
			return !attachment.dataUrl;
		});
		if (!node || !needsThumbOrFile) return;
		const request = () => notesStore.requestVisibleNoteAttachments(note.id);
		if (!('IntersectionObserver' in window)) {
			const frame = requestAnimationFrame(request);
			return () => cancelAnimationFrame(frame);
		}
		const observer = new IntersectionObserver((entries) => {
			if (!entries.some((entry) => entry.isIntersecting)) return;
			observer.disconnect();
			request();
		});
		observer.observe(node);
		return () => observer.disconnect();
	});

	const body = noteBody();
	const c = canvasPreview.display;
	const f = filePreview.display;
	const p = photoPreview.display;
</script>

<!-- The committed search, marked in the text so a card shows why it was found. The
     match is found over a whole run of tokens, so one crossing a token boundary is
     marked in every token it touches. -->
{#snippet marked(segments: MatchSegment[])}
	{#each segments as segment, index (index)}
		{#if segment.match}<mark class={searchStyles.mark}>
				{segment.text}
			</mark>{:else}{segment.text}{/if}
	{/each}
{/snippet}

{#snippet inlineContent(text: string)}
	<span class:markdown-raw={uiStore.rawMarkdown}>
		{#if text}
			{@const inlineTokens = markTokens(parseInlineMarkdown(text), uiStore.search)}
			{#each inlineTokens as { token, segments }, tokenIndex (tokenIndex)}
				<span
					class={[
						markdownTokenClass(token, uiStore.rawMarkdown),
						token.kind === 'text' &&
							token.photo !== undefined &&
							!photoIds.has(token.photo) &&
							'markdown-token-photo-missing'
					]}
					data-markdown-token={token.kind === 'marker' ? token.marker : token.styles.join(' ')}
				>
					{@render marked(segments)}
				</span>
			{/each}
		{:else}
			&nbsp;
		{/if}
	</span>
{/snippet}

{#snippet bodyLine(seg: BodySegment, clearRight: boolean)}
	{#if seg.type === 'check'}
		{@const check = checklist({ checked: seg.checked, indented: seg.indent > 0 })}
		<!-- The box is painted, so the row itself says whether the item is done. Its text is
		     its name; a blank item would have none, so it says that it is blank. -->
		<div
			class={[body.row, clearRight && noteActionsStyles.topRoom]}
			data-check-line={seg.lineIndex}
			style={seg.indent > 0 ? `padding-left: ${seg.indent * 1.625}rem` : undefined}
			role="checkbox"
			aria-checked={seg.checked}
			aria-readonly="true"
			aria-label={seg.text.trim() ? undefined : seg.indent > 0 ? 'Empty sub-task' : 'Empty item'}
		>
			<span class={[check.root, body.check]} aria-hidden="true"></span>
			<span
				class={noteBody({ checked: seg.checked, indented: seg.indent > 0 }).line}
				data-checked={seg.checked ? '' : undefined}
			>
				{@render inlineContent(seg.text)}
			</span>
		</div>
	{:else if seg.type === 'bullet'}
		<div
			class={[body.row, clearRight && noteActionsStyles.topRoom]}
			data-bullet-line={seg.lineIndex}
			style={seg.indent > 0 ? `padding-left: ${seg.indent * 1.25}rem` : undefined}
		>
			<span class={body.bullet} aria-hidden="true">•</span>
			<span class={noteBody({ indented: seg.indent > 0 }).line}>
				{@render inlineContent(seg.text)}
			</span>
		</div>
	{:else if seg.text}
		<p class={[body.paragraph, clearRight && noteActionsStyles.topRoomParagraph]}>
			{@render inlineContent(seg.text)}
		</p>
	{:else}
		<div class={body.spacer}></div>
	{/if}
{/snippet}

<div bind:this={contentElement} data-body-truncated={truncated ? '' : undefined}>
	<div
		class={[body.container, markdownStyles, 'markdown-content', 'markdown-raw']}
		data-note-body-display
	>
		{#each displayBlocks as block, blockIndex (block.type === 'line' ? block.segment.lineIndex : block.lineIndex)}
			{@const clearRight = needsTopRoom(blockIndex)}
			{#if block.type === 'line'}
				{@render bodyLine(block.segment, clearRight)}
			{:else if block.type === 'table'}
				<div
					class={[
						'markdown-block-surface markdown-table-frame',
						clearRight && noteActionsStyles.topRoomBlock
					]}
				>
					<div class="markdown-table-scroll" data-markdown-table-container use:tableScroll>
						<table class="markdown-table" data-markdown-table>
							<thead>
								<tr>
									{#each block.header as cell, columnIndex (columnIndex)}
										<th scope="col" style={`text-align: ${block.alignments[columnIndex]};`}>
											{@render inlineContent(cell)}
										</th>
									{/each}
								</tr>
							</thead>
							<tbody>
								{#each block.rows as row, rowIndex (rowIndex)}
									<tr>
										{#each block.header as _, columnIndex (columnIndex)}
											<td style={`text-align: ${block.alignments[columnIndex]};`}>
												{@render inlineContent(row[columnIndex] ?? '')}
											</td>
										{/each}
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				</div>
			{:else}
				{@const codeTokenLines = highlightCodeBlock(block.code, block.language)}
				<pre
					class={[
						'markdown-block-surface markdown-code-block note-scrollbar-hidden',
						clearRight && noteActionsStyles.topRoomBlock
					]}
					data-markdown-code-block
					data-card-hscroll
					data-language={block.language || undefined}><code
						>{#each codeTokenLines as lineTokens, codeLineIndex (`${block.lineIndex}-${codeLineIndex}`)}<span
								class="markdown-code-line"
								>{#each markTokens(lineTokens, uiStore.search) as { token, segments }, tokenIndex (tokenIndex)}{#if token.kind === 'plain'}{@render marked(
											segments
										)}{:else}<span class="markdown-code-token-{token.kind}"
											>{@render marked(segments)}</span
										>{/if}{/each}</span
							>{/each}</code
					></pre>
			{/if}
		{/each}
	</div>

	{#if canvases.length > 0}
		<div class={c.strip} aria-label="Canvases" data-card-hscroll>
			{#each canvases as canvas (canvas.id)}
				<div class={c.btn}>
					{#if displayImageSrc(canvas)}
						<img
							src={displayImageSrc(canvas)}
							alt={canvas.name ?? 'Canvas'}
							class={c.img}
							loading="lazy"
							decoding="async"
						/>
					{:else}
						<div class={c.loading}>Loading canvas…</div>
					{/if}
					<span class={c.caption}>
						{canvas.name ?? 'Canvas'}
					</span>
				</div>
			{/each}
		</div>
	{/if}

	{#if files.length > 0 || links.length > 0}
		<div class={f.list} aria-label="Files and links">
			{#each files as file (file.id)}
				<div class={f.row} aria-busy={!file.dataUrl}>
					<span class={f.badge}>{fileIconLabel(file.mime, file.name)}</span>
					<span class={f.title}>{file.name || 'File'}</span>
				</div>
			{/each}
			{#each links as card (card.url)}
				<div class={f.row}>
					<LinkBadge {card} size="display" />
					<span class={f.title}>{card.title}</span>
				</div>
			{/each}
		</div>
	{/if}

	{#if photos.length > 0 || pendingPhotos.length > 0}
		<div class={p.strip} aria-label="Photos" data-card-hscroll>
			{#each photos as img (img.id)}
				<div class={p.wrap}>
					<img
						src={displayImageSrc(img)}
						alt={img.name ?? 'Photo'}
						class={p.img}
						width={img.width}
						height={img.height}
						loading="lazy"
						decoding="async"
						draggable="false"
					/>
				</div>
			{/each}
			{#each pendingPhotos as img (img.id)}
				<div class={p.skeleton} role="img" aria-label={`Loading ${img.name ?? 'photo'}`}></div>
			{/each}
		</div>
	{/if}
</div>
