// What a note's title field does wherever a note is written: it holds one line of
// text, and it is as tall as that text wraps to.

/** A title is one line: a line break typed or pasted into it becomes a space. */
export function singleLineTitle(value: string): string {
	return value.replace(/[\r\n]+/g, ' ');
}

/**
 * Keep a title field on one line and return what it holds. A run of line breaks
 * shrinks to one space, so each end of the selection is counted again on the text
 * before it and the caret stays right after what was typed or pasted. A field with
 * no line break is left untouched, which keeps text still being composed intact.
 */
export function keepOnOneLine(field: HTMLTextAreaElement): string {
	const value = field.value;
	if (!/[\r\n]/.test(value)) return value;
	const start = singleLineTitle(value.slice(0, field.selectionStart)).length;
	const end = singleLineTitle(value.slice(0, field.selectionEnd)).length;
	const line = singleLineTitle(value);
	field.value = line;
	field.setSelectionRange(start, end);
	return line;
}

/**
 * Keep a title field as tall as its text. `field-sizing: content` does this where the
 * engine has it; the measured height covers the ones that do not. The value is passed
 * so a title set from code, which fires no input event, is measured too. On the
 * element the action must come after `bind:value`: Svelte runs the two in attribute
 * order, and the update measures what the field holds at that moment.
 */
export function growWithText(node: HTMLTextAreaElement, _value?: string) {
	const resize = () => {
		node.style.height = 'auto';
		if (node.scrollHeight > 0) {
			node.style.height = `${node.scrollHeight}px`;
		}
	};
	resize();
	let frame = 0;
	if (typeof requestAnimationFrame !== 'undefined') {
		frame = requestAnimationFrame(resize);
	}
	let lastWidth: number | null = null;
	// Re-measure when the field's own width changes (expand/shrink, sidebar toggle, rotation),
	// even when window.resize does not fire.
	const observer =
		typeof ResizeObserver === 'undefined'
			? null
			: new ResizeObserver((entries) => {
					const width = entries[0]?.contentRect.width ?? node.clientWidth;
					if (width === lastWidth) return;
					lastWidth = width;
					if (width > 0) resize();
				});
	observer?.observe(node);
	node.addEventListener('input', resize);
	window.addEventListener('resize', resize);
	return {
		update() {
			resize();
		},
		destroy() {
			if (frame && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(frame);
			observer?.disconnect();
			node.removeEventListener('input', resize);
			window.removeEventListener('resize', resize);
		}
	};
}
