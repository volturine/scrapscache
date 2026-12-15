import { afterEach, describe, expect, it } from 'vitest';
import { focusBodyEditorSync } from './bodyCaret';

function makeBodyEditor(lines: string[]): HTMLDivElement {
	const editor = document.createElement('div');
	editor.setAttribute('data-body-editor', '');
	editor.setAttribute('contenteditable', 'true');
	editor.tabIndex = 0;
	lines.forEach((text, index) => {
		const row = document.createElement('div');
		row.setAttribute('data-editor-line', String(index));
		const span = document.createElement('span');
		span.setAttribute('data-line-text', '');
		span.textContent = text;
		row.append(span);
		editor.append(row);
	});
	document.body.append(editor);
	return editor;
}

describe('focusBodyEditorSync', () => {
	afterEach(() => {
		document.body.replaceChildren();
	});

	it('places the caret at the requested line and offset', () => {
		const editor = makeBodyEditor(['First line', 'Second line']);
		expect(focusBodyEditorSync(editor, 1, 6)).toBe(true);

		const selection = window.getSelection();
		const secondText = editor.querySelectorAll('[data-line-text]')[1].firstChild;
		expect(selection?.anchorNode).toBe(secondText);
		expect(selection?.anchorOffset).toBe(6);
	});

	it('places an unknown caret (null, null) at the end of the last line, never at the start (F19)', () => {
		const editor = makeBodyEditor(['First line', 'Second line']);
		expect(focusBodyEditorSync(editor, null, null)).toBe(true);

		const selection = window.getSelection();
		const lastText = editor.querySelectorAll('[data-line-text]')[1].firstChild;
		expect(selection?.anchorNode).toBe(lastText);
		expect(selection?.anchorOffset).toBe('Second line'.length);
	});
});
