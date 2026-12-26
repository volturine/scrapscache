import { render } from '@testing-library/svelte';
import NoteEditor from '#lib/components/NoteEditor.svelte';

export function openEditor(onClose: () => void = () => {}) {
	return render(NoteEditor, { props: { noteId: 'note-1', onClose } });
}

export function editorOverlay(container: HTMLElement): HTMLElement {
	const overlay = container.querySelector('[data-editor-overlay]');
	if (!(overlay instanceof HTMLElement)) throw new Error('editor overlay missing');
	return overlay;
}
