import { tick } from 'svelte';

export function pasteEvent(files: File[], text = '', html = ''): ClipboardEvent {
	const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
	const data: Record<string, string> = { 'text/plain': text, 'text/html': html };
	Object.defineProperty(event, 'clipboardData', {
		value: {
			files,
			items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })),
			getData: (format: string) => data[format] ?? ''
		}
	});
	return event;
}

/** The body's rows; an empty one holds a zero-width space for the caret. */
export function lineTexts(container: HTMLElement): string[] {
	return [...container.querySelectorAll('[data-body-editor] [data-line-text]')].map((line) =>
		(line.textContent ?? '').replaceAll('\u200b', '')
	);
}

/** Put the caret at the end of the body's first line. */
export function caretAtEnd(container: HTMLElement) {
	const range = document.createRange();
	range.selectNodeContents(container.querySelector('[data-line-text]')!);
	range.collapse(false);
	window.getSelection()?.removeAllRanges();
	window.getSelection()?.addRange(range);
}

/** Type at the end of the body's first line. */
export async function typeBody(container: HTMLElement, text: string) {
	const editor = container.querySelector<HTMLElement>('[data-body-editor]')!;
	editor.focus();
	caretAtEnd(container);
	for (const data of text) {
		editor.dispatchEvent(
			new InputEvent('beforeinput', {
				bubbles: true,
				cancelable: true,
				inputType: 'insertText',
				data
			})
		);
	}
	await tick();
}
