/** Gives an empty line a text node Chrome can draw a caret in. Stripped before it is saved. */
export const CARET_HOLDER = '\u200b';

export type DomPoint = { node: Node; offset: number };

/**
 * Resolve a source offset to a DOM position inside `root`. Hidden Markdown
 * markers cannot hold a caret, so offsets touching them land on the nearest
 * visible text instead. Past the last visible text there is no position, unless
 * `clamp` asks for the end of that text.
 */
export function caretWithin(root: Node, caret: number, clamp = false): DomPoint | null {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	let consumed = 0;
	let lastVisible: { node: Node; end: number } | null = null;
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const content = node.textContent ?? '';
		if (!content) continue;
		const length = content === CARET_HOLDER ? 0 : content.length;
		const hidden = node.parentElement?.closest('.markdown-token-marker-hidden');
		if (hidden && root.contains(hidden)) {
			if (caret < consumed + length) {
				if (lastVisible?.end === caret) {
					return { node: lastVisible.node, offset: lastVisible.node.textContent?.length ?? 0 };
				}
				const parent = hidden.parentNode;
				if (!parent) return null;
				const index = Array.prototype.indexOf.call(parent.childNodes, hidden);
				return { node: parent, offset: index + (caret > consumed ? 1 : 0) };
			}
			consumed += length;
			continue;
		}
		if (caret <= consumed + length) return { node, offset: caret - consumed };
		consumed += length;
		lastVisible = { node, end: consumed };
	}
	if (lastVisible && (clamp || lastVisible.end === caret)) {
		return { node: lastVisible.node, offset: lastVisible.node.textContent?.length ?? 0 };
	}
	return null;
}

/**
 * Focus a rendered BodyEditor synchronously inside the current user gesture and
 * place the caret at `(line, offset)`. A `null` `line` targets the last line,
 * and a `null` `offset` targets the end of that line (so `(null, null)` lands
 * at the very end of the body).
 */
export function focusBodyEditorSync(
	bodyEl: HTMLElement | null | undefined,
	line: number | null = 0,
	offset: number | null = null
): boolean {
	if (!bodyEl) return false;
	const rows = bodyEl.querySelectorAll<HTMLElement>('[data-editor-line]');
	if (rows.length === 0) return false;
	const resolved = line === null ? rows.length - 1 : Math.max(0, Math.min(line, rows.length - 1));
	const row =
		bodyEl.querySelector<HTMLElement>(`[data-editor-line="${resolved}"]`) ?? rows[resolved];
	const textEl = row?.querySelector<HTMLElement>('[data-line-text]');
	if (!textEl) return false;

	const length = (textEl.textContent ?? '').replaceAll(CARET_HOLDER, '').length;
	const want = Math.max(0, Math.min(offset ?? length, length));
	// Clamped, so typing after a table row's hidden closing pipe stays in its last cell.
	const target = caretWithin(textEl, want, true) ?? {
		node: textEl,
		offset: textEl.childNodes.length
	};

	bodyEl.focus({ preventScroll: true });
	const selection = window.getSelection();
	selection?.collapse(target.node, target.offset);
	// WebKit on iOS may clear preventScroll when selection changes; reassert focus.
	bodyEl.focus({ preventScroll: true });
	return true;
}
