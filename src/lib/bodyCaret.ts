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

	const rawText = (textEl.textContent ?? '').replaceAll('\u200b', '');
	const want = offset === null ? rawText.length : Math.max(0, Math.min(offset, rawText.length));

	let target: { node: Node; offset: number } | null = null;
	if (rawText.length === 0) {
		const holder = textEl.firstChild;
		target =
			holder?.nodeType === Node.TEXT_NODE
				? { node: holder, offset: 0 }
				: { node: textEl, offset: 0 };
	} else {
		const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT);
		let consumed = 0;
		let lastVisible: { node: Node; end: number } | null = null;
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const content = node.textContent ?? '';
			const length = content.length;
			if (length === 0 || content === '\u200b') continue;
			const hidden = node.parentElement?.closest('.markdown-token-marker-hidden');
			if (hidden && textEl.contains(hidden)) {
				if (want < consumed + length) {
					if (lastVisible?.end === want) {
						target = { node: lastVisible.node, offset: lastVisible.node.textContent?.length ?? 0 };
						break;
					}
					const parent = hidden.parentNode;
					if (parent) {
						const index = Array.prototype.indexOf.call(parent.childNodes, hidden);
						target = { node: parent, offset: index + (want > consumed ? 1 : 0) };
						break;
					}
				}
				consumed += length;
				continue;
			}
			if (want <= consumed + length) {
				target = { node, offset: want - consumed };
				break;
			}
			consumed += length;
			lastVisible = { node, end: consumed };
		}
		if (!target) {
			target = lastVisible
				? { node: lastVisible.node, offset: lastVisible.node.textContent?.length ?? 0 }
				: { node: textEl, offset: textEl.childNodes.length };
		}
	}

	bodyEl.focus({ preventScroll: true });
	const selection = window.getSelection();
	selection?.collapse(target.node, target.offset);
	// WebKit on iOS may clear preventScroll when selection changes; reassert focus.
	bodyEl.focus({ preventScroll: true });
	return true;
}
