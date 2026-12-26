<script lang="ts">
	// One box for notes, labels and actions (Mod+K; the Search tab on a phone). Notes
	// come from every place, archived and trashed ones marked; with nothing typed it
	// lists the notes opened last on this device and the actions. A phone leaves the
	// actions out until something is typed: each is a tap away already (the tabs, the
	// Labels screen, More, the sync and New note buttons), and under the recent notes
	// they only ran the list past the keyboard.
	import {
		commandPaletteStyles as styles,
		iconSizeMd as iconMd,
		searchStyles
	} from '$panda/styles';
	import { onDestroy, tick } from 'svelte';
	import { composing } from '#lib/imeEnter.js';
	import { goto } from '$app/navigation';
	import {
		AlarmClock,
		Archive,
		ArrowLeft,
		ChevronDown,
		Cloud,
		CornerDownLeft,
		Download,
		Kanban,
		LayoutGrid,
		List,
		Moon,
		Plus,
		Search,
		StickyNote,
		Sun,
		Tag,
		Trash2,
		type LucideIcon
	} from '@lucide/svelte';
	import { layout } from '#lib/layout.svelte.js';
	import { useEditorActions } from '#lib/editorContext.js';
	import { plainLine } from '#lib/noteLine.js';
	import { pagePanLock } from '#lib/pagePanLock.js';
	import { readRecentNotes } from '#lib/recentNotes.js';
	import { foldText, matchRanges, matchSegments, type MatchSegment } from '#lib/search.js';
	import { composerStore } from '#lib/stores/composer.svelte.js';
	import { noteContentTime } from '#lib/model/index.js';
	import { notesStore } from '#lib/stores/notes.svelte.js';
	import { syncStore } from '#lib/stores/sync.svelte.js';
	import { uiStore, type View } from '#lib/stores/ui.svelte.js';
	import type { Label, Note } from '#lib/types.js';
	import { noteActivity } from '#lib/utils.js';
	import { pathForView } from '#lib/viewRoutes.js';
	import { cx } from 'styled-system/css';
	import { dialog, iconButton, input, noteSurface } from 'styled-system/recipes';
	import AppDialog from './AppDialog.svelte';

	let { onClose, onBackup }: { onClose: () => void; onBackup: () => void } = $props();

	const NOTE_LIMIT = 8;
	const LABEL_LIMIT = 4;
	/** The groups shown past their limit, for the query as it stands. */
	let shownWhole = $state<Group[]>([]);

	type Group = 'Recent' | 'Notes' | 'Labels' | 'Actions';
	type Entry = {
		key: string;
		group: Group;
		title: MatchSegment[];
		detail: MatchSegment[];
		badge: string | null;
		note: Note | null;
		icon: LucideIcon | null;
		/** Choosing it leaves the palette open. */
		stays?: boolean;
		run: () => void;
	};
	type Action = {
		key: string;
		title: string;
		icon: LucideIcon;
		keywords?: string;
		run: () => void;
	};

	const { openNote, startNewNote, closeNote } = useEditorActions();
	const id = $props.id();
	const listId = `${id}-list`;
	const optionId = (index: number) => `${id}-option-${index}`;

	let query = $state('');
	let active = $state(0);
	let field = $state<HTMLInputElement | null>(null);
	let results = $state<HTMLElement | null>(null);
	const q = $derived(query.trim());
	const needle = $derived(foldText(q));
	// Read once: the list should not shift under the pointer while the palette is open.
	const recentIds = readRecentNotes(syncStore.activeId);

	function bodyLines(note: Note): string[] {
		return (note.body ?? '').split('\n').map(plainLine).filter(Boolean);
	}

	/** The title, or the first line standing in for one unless the note's preview is hidden. */
	function noteTitle(note: Note): string {
		return note.title.trim() || (!note.secret && bodyLines(note)[0]) || 'Untitled note';
	}

	/** A long line cut down around the match, so the matched words stay in view. */
	function around(line: string, at: number): string {
		if (line.length <= 90) return line;
		let start = Math.max(0, at - 30);
		// Start on a word, not halfway through one.
		const space = line.slice(start, at).search(/\s/);
		if (start > 0 && space >= 0) start += space + 1;
		const end = Math.min(line.length, start + 90);
		return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`;
	}

	function noteDetail(note: Note): string {
		// A note whose preview is hidden is found by its text, but the text stays hidden here too.
		const lines = note.secret ? [] : bodyLines(note).slice(note.title.trim() ? 0 : 1);
		if (needle) {
			for (const line of lines) {
				const match = matchRanges(line, q)[0];
				if (match) return around(line, match.start);
			}
			const labels = note.labels
				.map((labelId) => notesStore.labelsById.get(labelId)?.name)
				.filter((name): name is string => !!name);
			if (labels.some((name) => foldText(name).includes(needle))) return labels.join(' · ');
		}
		if (note.secret) return 'Preview hidden';
		return lines[0] ? around(lines[0], 0) : '';
	}

	function place(note: Note): string | null {
		return note.trashed ? 'In Trash' : note.archived ? 'Archived' : null;
	}

	function noteEntry(note: Note, group: Group, detail: string): Entry {
		return {
			key: `${group}:${note.id}`,
			group,
			title: matchSegments(noteTitle(note), q),
			detail: matchSegments(detail, q),
			badge: place(note),
			note,
			icon: null,
			run: () => openNote(note.id)
		};
	}

	async function go(view: View, labelId: string | null = null) {
		const target = pathForView(view, labelId);
		if (!target) return;
		await closeNote();
		uiStore.setView(view, labelId);
		void goto(target);
	}

	const PLACES: { view: Exclude<View, 'label'>; title: string; icon: LucideIcon }[] = [
		{ view: 'notes', title: 'Go to Notes', icon: StickyNote },
		{ view: 'reminders', title: 'Go to Reminders', icon: AlarmClock },
		{ view: 'kanban', title: 'Go to Kanban', icon: Kanban },
		{ view: 'archive', title: 'Go to Archive', icon: Archive },
		{ view: 'trash', title: 'Go to Trash', icon: Trash2 }
	];

	const actions = $derived.by((): Action[] => {
		const dark = uiStore.effectiveDark;
		const grid = uiStore.layout === 'grid';
		return [
			{
				key: 'new',
				title: 'New note',
				icon: Plus,
				keywords: 'create add write',
				run: () => startNewNote()
			},
			...PLACES.filter((entry) => entry.view !== uiStore.view).map((entry) => ({
				key: `go-${entry.view}`,
				title: entry.title,
				icon: entry.icon,
				run: () => void go(entry.view)
			})),
			{
				key: 'theme',
				title: dark ? 'Switch to light theme' : 'Switch to dark theme',
				icon: dark ? Sun : Moon,
				keywords: 'theme appearance mode',
				run: () => uiStore.setTheme(dark ? 'light' : 'dark')
			},
			{
				key: 'layout',
				title: grid ? 'Show notes as a list' : 'Show notes as a grid',
				icon: grid ? List : LayoutGrid,
				keywords: 'layout view',
				run: () => (uiStore.layout = grid ? 'list' : 'grid')
			},
			{
				key: 'backup',
				title: 'Back up notes…',
				icon: Download,
				keywords: 'export download save',
				run: () => {
					void (async () => {
						await closeNote();
						onBackup();
					})();
				}
			},
			{
				key: 'sync',
				title: 'Sync settings',
				icon: Cloud,
				keywords: 'cloud devices pair',
				run: () => {
					void (async () => {
						await closeNote();
						uiStore.syncOpen = true;
					})();
				}
			}
		];
	});

	function actionMatches(action: Action): boolean {
		if (foldText(action.title).includes(needle)) return true;
		return (action.keywords ?? '').split(' ').some((word) => word.startsWith(needle));
	}

	function actionEntry(action: Action): Entry {
		return {
			key: `Actions:${action.key}`,
			group: 'Actions',
			title: matchSegments(action.title, q),
			detail: [],
			badge: null,
			note: null,
			icon: action.icon,
			run: action.run
		};
	}

	function labelEntry(label: Label): Entry {
		const count = notesStore.activeNotes.filter((note) => note.labels.includes(label.id)).length;
		return {
			key: `Labels:${label.id}`,
			group: 'Labels',
			title: matchSegments(label.name, q),
			detail: [
				{
					text:
						count === 0
							? 'No notes with this label yet'
							: `Show the ${count === 1 ? 'note' : `${count} notes`} with this label`,
					match: false
				}
			],
			badge: null,
			note: null,
			icon: Tag,
			run: () => void go('label', label.id)
		};
	}

	/** Active notes first, then archived, then trashed. */
	function placeRank(note: Note): number {
		return note.trashed ? 2 : note.archived ? 1 : 0;
	}

	/** The first `limit` of a group, and under them a row that shows the rest. */
	function limited<T>(
		group: 'Notes' | 'Labels',
		limit: number,
		all: T[],
		entry: (item: T) => Entry
	) {
		if (all.length <= limit || shownWhole.includes(group)) return all.map(entry);
		const rest: Entry = {
			key: `${group}:all`,
			group,
			title: [{ text: `Show all ${all.length} ${group.toLowerCase()}`, match: false }],
			detail: [],
			badge: null,
			note: null,
			icon: ChevronDown,
			stays: true,
			run: () => shownWhole.push(group)
		};
		return [...all.slice(0, limit).map(entry), rest];
	}

	const entries = $derived.by((): Entry[] => {
		const activeDraftId = composerStore.writing ? composerStore.draftId : null;
		const searchableNotes = activeDraftId
			? notesStore.notes.filter((note) => note.id !== activeDraftId)
			: notesStore.notes;
		if (!needle) {
			const recent = recentIds
				.filter((noteId) => noteId !== activeDraftId)
				.map((noteId) => notesStore.notes.find((note) => note.id === noteId))
				.filter((note): note is Note => !!note)
				.slice(0, 5)
				.map((note) =>
					noteEntry(
						note,
						'Recent',
						noteActivity({ ...note, updatedAt: noteContentTime(note) }).label
					)
				);
			return layout.narrow ? recent : [...recent, ...actions.map(actionEntry)];
		}
		const notes = notesStore
			.search(q, searchableNotes)
			.map((note, index) => ({ note, index }))
			.sort((a, b) => placeRank(a.note) - placeRank(b.note) || a.index - b.index);
		const labels = notesStore.labels.filter((label) => foldText(label.name).includes(needle));
		return [
			...limited('Notes', NOTE_LIMIT, notes, ({ note }) =>
				noteEntry(note, 'Notes', noteDetail(note))
			),
			...limited('Labels', LABEL_LIMIT, labels, labelEntry),
			...actions.filter(actionMatches).map(actionEntry)
		];
	});

	const groups = $derived.by(() => {
		const byGroup = new Map<Group, { entry: Entry; index: number }[]>();
		entries.forEach((entry, index) => {
			const list = byGroup.get(entry.group) ?? [];
			list.push({ entry, index });
			byGroup.set(entry.group, list);
		});
		return [...byGroup].map(([name, items]) => ({ name, items }));
	});

	const current = $derived(Math.min(active, Math.max(0, entries.length - 1)));

	// The highlighted row stays in view as the arrows move it through a long list.
	$effect(() => {
		document.getElementById(optionId(current))?.scrollIntoView?.({ block: 'nearest' });
	});

	// Focused again by the dialog, a note's text would scroll up to its start. The body puts
	// back what was selected in it by itself.
	const bodyEl = document.activeElement?.closest<HTMLElement>('[data-body-editor]') ?? null;

	function returnToBody() {
		const elsewhere = document.activeElement && document.activeElement !== document.body;
		if (bodyEl?.isConnected && !elsewhere) bodyEl.focus({ preventScroll: true });
	}
	onDestroy(() => void tick().then(returnToBody));

	function choose(entry: Entry) {
		if (entry.stays) return entry.run();
		onClose();
		// After the palette lets go of focus, so a note or dialog it opens can take it.
		void tick().then(() => {
			returnToBody();
			entry.run();
		});
	}

	function onKeydown(event: KeyboardEvent) {
		if (composing(event)) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const count = entries.length;
			if (count === 0) return;
			active = (current + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
		} else if (event.key === 'Enter') {
			event.preventDefault();
			const entry = entries[current];
			if (entry) choose(entry);
		}
	}

	const d = dialog({ presentation: 'appOverlay' });
</script>

{#snippet marked(segments: MatchSegment[])}
	{#each segments as segment, index (index)}
		{#if segment.match}<mark class={searchStyles.mark}>
				{segment.text}
			</mark>{:else}{segment.text}{/if}
	{/each}
{/snippet}

<AppDialog
	{onClose}
	onInteractOutside={(event) => {
		// iPhone Duo's column stands outside the dialog: its controls decide for
		// themselves (a place leaves the palette), so the tap is not a dismissal.
		const target = event.detail.originalEvent.target;
		if (target instanceof Element && target.closest('[data-column-stack]')) event.preventDefault();
	}}
	initialFocusEl={() => field}
	restoreFocus={!bodyEl}
	classes={{
		...d,
		// The phone's palette is the whole screen, so nothing is left to dim.
		backdrop:
			layout.kind === 'phone'
				? undefined
				: cx(d.backdrop, layout.navigation === 'rail' && styles.columnBackdrop),
		positioner: cx(d.positioner, layout.narrow && styles.phonePositioner),
		panel: cx(d.panel, styles.panel, layout.narrow && styles.phonePanel)
	}}
	label="Search notes, labels and actions"
	layer="palette"
>
	<div class={styles.inputRow}>
		{#if layout.narrow}
			<button
				type="button"
				class={iconButton({ variant: 'ghost', size: 'compact' })}
				onclick={onClose}
				aria-label="Close search"
			>
				<ArrowLeft class={iconMd} aria-hidden="true" />
			</button>
		{:else}
			<Search class={styles.searchIcon} aria-hidden="true" />
		{/if}
		<input
			bind:this={field}
			bind:value={query}
			oninput={() => {
				active = 0;
				shownWhole = [];
				if (results) results.scrollTop = 0;
			}}
			onkeydown={onKeydown}
			type="text"
			role="combobox"
			aria-expanded="true"
			aria-controls={listId}
			aria-autocomplete="list"
			aria-activedescendant={entries.length > 0 ? optionId(current) : undefined}
			aria-label="Search notes, labels and actions"
			placeholder="Search notes, labels and actions"
			autocomplete="off"
			autocapitalize="off"
			spellcheck="false"
			enterkeyhint="go"
			class={cx(input({ variant: 'unstyled' }), styles.input)}
		/>
		{#if !layout.narrow}<kbd class={styles.kbd}>esc</kbd>{/if}
	</div>
	<!-- The phone's sheet has the keys up: a drag scrolls this list, never the page under it. -->
	<div bind:this={results} class={styles.results} {@attach layout.narrow && pagePanLock}>
		<div id={listId} role="listbox" aria-label="Results">
			{#each groups as group (group.name)}
				<div role="group" aria-labelledby={`${id}-${group.name}`} class={styles.group}>
					<div id={`${id}-${group.name}`} class={styles.groupLabel}>{group.name}</div>
					{#each group.items as { entry, index } (entry.key)}
						<!-- svelte-ignore a11y_click_events_have_key_events -- the field's arrows and Enter drive the list -->
						<div
							id={optionId(index)}
							role="option"
							tabindex="-1"
							aria-selected={index === current}
							class={styles.option}
							onpointermove={(event) => {
								// A finger scrolling the list must not drag the highlight along; a tap picks its row.
								if (event.pointerType === 'mouse') active = index;
							}}
							onmousedown={(event) => event.preventDefault()}
							onclick={() => choose(entry)}
						>
							{#if entry.note}
								<span
									class={cx(styles.dot, noteSurface({ color: entry.note.color }))}
									aria-hidden="true"
								></span>
							{:else if entry.icon}
								<span class={styles.iconBox} aria-hidden="true">
									<entry.icon class={styles.icon} />
								</span>
							{/if}
							<span class={styles.text}>
								<span class={styles.title}>{@render marked(entry.title)}</span>
								{#if entry.detail.length > 0}
									<span class={styles.detail}>{@render marked(entry.detail)}</span>
								{/if}
							</span>
							{#if entry.badge}<span class={styles.badge}>{entry.badge}</span>{/if}
							{#if index === current && !layout.narrow}
								<CornerDownLeft class={styles.enter} aria-hidden="true" />
							{/if}
						</div>
					{/each}
				</div>
			{/each}
		</div>
		{#if needle && entries.length === 0}
			<p class={styles.empty} role="status">Nothing matches “{q}”.</p>
		{:else if entries.length === 0}
			<p class={styles.empty}>The notes you open show up here.</p>
		{/if}
	</div>
	{#if !layout.narrow}
		<div class={styles.footer} aria-hidden="true">
			<span><kbd class={styles.kbd}>↑</kbd><kbd class={styles.kbd}>↓</kbd> move</span>
			<span><kbd class={styles.kbd}>↵</kbd> open</span>
			<span><kbd class={styles.kbd}>esc</kbd> close</span>
			<span class={styles.footerNote}>Archived and trashed notes are marked</span>
		</div>
	{/if}
</AppDialog>
