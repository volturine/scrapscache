<script lang="ts" generics="T extends string | number">
	import { wheelItem, wheelPickerStyles as styles } from '$panda/styles';
	import { onMount } from 'svelte';
	import { css } from 'styled-system/css';

	const ITEM_H = 36;
	const VISIBLE = 5;
	const PAD = Math.floor(VISIBLE / 2);
	const COPIES = 3;
	/** A flick keeps this much of its speed each frame, until it is as slow as MIN_VEL (px/ms). */
	const FRICTION = 0.95;
	const FRAME_MS = 16;
	const MIN_VEL = 0.03;
	/** A finger or pointer still for this long before it lets go is not a flick. */
	const HELD_MS = 80;

	let {
		items,
		value,
		onChange,
		ariaLabel,
		class: className = ''
	}: {
		items: { value: T; label: string }[];
		value: T;
		onChange: (value: T) => void;
		ariaLabel: string;
		class?: string;
	} = $props();

	const uid = $props.id();

	let offset = $state(0);
	let scrollIndex = $state<number | null>(null);
	/** The press under way, or the last one, moved the wheel: the click that ends it picks no row. */
	let dragging = false;
	let pointerId: number | null = null;
	let startY = 0;
	let startOffset = 0;
	let lastY = 0;
	let lastT = 0;
	let velocity = 0;
	let anim = 0;
	let settleTimer: ReturnType<typeof setTimeout> | undefined;

	function indexOf(next: T): number {
		const i = items.findIndex((item) => item.value === next);
		return i < 0 ? 0 : i;
	}

	function wrapIndex(visual: number): number {
		const n = items.length;
		if (n === 0) return 0;
		return ((visual % n) + n) % n;
	}

	function stepValue(from: T, delta: number): T {
		const n = items.length;
		if (n === 0) return from;
		return items[wrapIndex(indexOf(from) + delta)].value;
	}

	const middleStart = $derived(items.length);
	const copyH = $derived(items.length * ITEM_H);
	const minTop = $derived((middleStart - PAD) * ITEM_H);
	const valueIndex = $derived(indexOf(value));
	const centerIndex = $derived(scrollIndex ?? middleStart + valueIndex);

	const looped = $derived.by(() => {
		const result: { visual: number; item: { value: T; label: string }; primary: boolean }[] = [];
		const n = items.length;
		if (n === 0) return result;
		for (let c = 0; c < COPIES; c++) {
			for (let i = 0; i < n; i++) {
				const visual = c * n + i;
				result.push({ visual, item: items[i], primary: c === 1 });
			}
		}
		return result;
	});

	function optionId(index: number): string {
		return `${uid}-opt-${index}`;
	}

	function wrapOffset(px: number): number {
		if (copyH === 0) return px;
		let top = px;
		const span = copyH;
		while (top < minTop) top += span;
		while (top >= minTop + span) top -= span;
		return top;
	}

	function applyOffset(px: number) {
		offset = wrapOffset(px);
		scrollIndex = Math.round(offset / ITEM_H) + PAD;
	}

	function snapTo(index: number) {
		offset = (index - PAD) * ITEM_H;
		scrollIndex = null;
	}

	function setValue(next: T) {
		if (next !== value) onChange(next);
	}

	/** Rest on the value, which the parent may have set to another than was asked for. */
	function rest() {
		snapTo(middleStart + valueIndex);
	}

	function setIndex(index: number) {
		const item = items[wrapIndex(index)];
		if (item) setValue(item.value);
	}

	/** Take the row nearest the middle. */
	function take() {
		setIndex(Math.round(offset / ITEM_H) + PAD);
	}

	function settle() {
		take();
		rest();
	}

	function stopAnim() {
		if (anim) {
			cancelAnimationFrame(anim);
			anim = 0;
		}
	}

	/** How much of a flick's way is behind it after `frames`. */
	function covered(frames: number): number {
		return 1 - FRICTION ** frames;
	}

	/**
	 * Turn on as far as the flick carries. The row it lands on is taken at once, so
	 * Save pressed while the wheel still turns saves what it is turning to.
	 */
	function flick() {
		stopAnim();
		const frames = Math.ceil(Math.log(MIN_VEL / Math.abs(velocity)) / Math.log(FRICTION));
		if (!(frames > 0)) {
			settle();
			return;
		}
		const travel = (-velocity * FRAME_MS * covered(frames)) / (1 - FRICTION);
		const from = offset;
		const landing = Math.round((from + travel) / ITEM_H);
		const way = landing * ITEM_H - from;
		setIndex(landing + PAD);
		let start = 0;
		const tick = (t: number) => {
			start ||= t - FRAME_MS;
			const passed = (t - start) / FRAME_MS;
			if (passed >= frames) {
				anim = 0;
				rest();
				return;
			}
			applyOffset(from + (way * covered(passed)) / covered(frames));
			anim = requestAnimationFrame(tick);
		};
		anim = requestAnimationFrame(tick);
	}

	onMount(() => {
		rest();
		return () => {
			stopAnim();
			if (settleTimer) clearTimeout(settleTimer);
		};
	});

	$effect(() => {
		// Read before the check: while the wheel turns, both must stay dependencies.
		const target = middleStart + valueIndex;
		if (scrollIndex == null) snapTo(target);
	});

	/** A value picked outright, not turned to: whatever the wheel was doing ends on it. */
	function pickValue(next: T) {
		stopAnim();
		if (settleTimer) clearTimeout(settleTimer);
		setValue(next);
		rest();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
			e.preventDefault();
			pickValue(stepValue(value, -1));
		} else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
			e.preventDefault();
			pickValue(stepValue(value, 1));
		} else if (e.key === 'Home') {
			e.preventDefault();
			pickValue(items[0].value);
		} else if (e.key === 'End') {
			e.preventDefault();
			pickValue(items[items.length - 1].value);
		} else if (e.key === 'PageUp') {
			e.preventDefault();
			pickValue(stepValue(value, -5));
		} else if (e.key === 'PageDown') {
			e.preventDefault();
			pickValue(stepValue(value, 5));
		}
	}

	function handleWheel(node: HTMLElement) {
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			stopAnim();
			applyOffset(offset + e.deltaY);
			take();
			if (settleTimer) clearTimeout(settleTimer);
			settleTimer = setTimeout(settle, 80);
		};
		node.addEventListener('wheel', onWheel, { passive: false });
		return () => node.removeEventListener('wheel', onWheel);
	}

	function handlePointerDown(e: PointerEvent) {
		if (e.button !== 0) return;
		stopAnim();
		if (settleTimer) clearTimeout(settleTimer);
		pointerId = e.pointerId;
		dragging = false;
		startY = e.clientY;
		startOffset = offset;
		lastY = e.clientY;
		lastT = performance.now();
		velocity = 0;
	}

	/** Follow the pointer off the wheel. Not from the press on: a captured click never reaches its row. */
	function capture(e: PointerEvent) {
		if (pointerId !== e.pointerId) return;
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
	}

	function handlePointerMove(e: PointerEvent) {
		if (pointerId !== e.pointerId) return;
		const dy = e.clientY - startY;
		if (!dragging && Math.abs(dy) > 6) {
			dragging = true;
			capture(e);
		}
		const now = performance.now();
		const dt = now - lastT;
		if (dt > 0) velocity = (e.clientY - lastY) / dt;
		lastY = e.clientY;
		lastT = now;
		applyOffset(startOffset - dy);
	}

	function handlePointerUp(e: PointerEvent) {
		if (pointerId !== e.pointerId) return;
		pointerId = null;
		if (performance.now() - lastT > HELD_MS) velocity = 0;
		if (dragging) flick();
		else settle();
	}

	function selectItem(item: { value: T }) {
		if (dragging) return;
		pickValue(item.value);
	}
</script>

<div class={`${css({ position: 'relative' })} ${className}`} style="height: {ITEM_H * VISIBLE}px">
	<div class={styles.band} aria-hidden="true"></div>
	<div
		class={styles.viewport}
		style="height: {ITEM_H * VISIBLE}px"
		role="listbox"
		tabindex="0"
		aria-label={ariaLabel}
		aria-activedescendant={optionId(wrapIndex(centerIndex))}
		{@attach handleWheel}
		onkeydown={handleKeydown}
		onpointerdown={handlePointerDown}
		onpointermove={handlePointerMove}
		onpointerup={handlePointerUp}
		onpointercancel={handlePointerUp}
		onpointerleave={capture}
	>
		<div class={styles.track} style="transform: translate3d(0, {-offset}px, 0)">
			{#each looped as row (row.visual)}
				{@const dist =
					row.visual === centerIndex
						? 'center'
						: Math.abs(row.visual - centerIndex) === 1
							? 'adjacent'
							: 'far'}
				<div
					id={row.primary ? optionId(wrapIndex(row.visual)) : undefined}
					role={row.primary ? 'option' : undefined}
					aria-hidden={!row.primary}
					aria-selected={row.primary ? row.item.value === value : undefined}
					class={wheelItem[dist]}
					style="height: {ITEM_H}px"
					onclick={() => selectItem(row.item)}
				>
					{row.item.label}
				</div>
			{/each}
		</div>
	</div>
</div>
