import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyNoteEdit, createEditContext } from '#lib/model/index.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { emptyWorkspace, seedTestKeyring, TEST_WORKSPACE } from '../../tests/workspace';
import { composerStore } from '#lib/stores/composer.svelte.js';
import { readPendingNotes } from '#lib/noteStorage.js';
import { rememberRecentNote } from '#lib/recentNotes.js';
import CommandPalette from './CommandPalette.svelte';
import NoteEditor from './NoteEditor.svelte';

const actions = vi.hoisted(() => ({ openNote: vi.fn(), closeNote: vi.fn(async () => {}) }));
vi.mock('#lib/editorContext.js', () => ({ useEditorActions: () => actions }));

const history = vi.hoisted(() => ({ loadNoteHistory: vi.fn(), hydrateHistoryNote: vi.fn() }));
vi.mock('#lib/historyClient.js', () => history);

beforeEach(async () => {
	localStorage.clear();
	seedTestKeyring();
	syncStore.activateLocalWorkspace(TEST_WORKSPACE);
	await emptyWorkspace(TEST_WORKSPACE);
	notesStore.notes = [];
	notesStore.failedNoteSaves = {};
	actions.openNote.mockClear();
	actions.closeNote.mockClear();
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
	vi.spyOn(syncScheduler, 'flush').mockResolvedValue(false);
	actionUndo.clear();
});

afterEach(async () => {
	vi.useRealTimers();
	composerStore.writing = false;
	await notesStore.waitForPendingProfileWrites();
	notesStore.saving.cancelScheduledMirror();
	await syncScheduler.reset();
	syncStore.account = null;
	vi.restoreAllMocks();
});

function open() {
	const base = notesStore.createNote({ title: 'Title', body: 'Milk' });
	const onClose = vi.fn();
	const view = render(NoteEditor, { props: { noteId: base.id, onClose } });
	const field = view.container.querySelector<HTMLTextAreaElement>('[data-note-title]')!;
	const body = view.container.querySelector<HTMLElement>('[data-body-editor]')!;
	const type = async (data: string) => {
		body.focus();
		const range = document.createRange();
		range.selectNodeContents(body.querySelector('[data-line-text]')!);
		range.collapse(false);
		window.getSelection()?.removeAllRanges();
		window.getSelection()?.addRange(range);
		body.dispatchEvent(
			new InputEvent('beforeinput', {
				bubbles: true,
				cancelable: true,
				inputType: 'insertText',
				data
			})
		);
		await tick();
	};
	return { ...view, base, onClose, field, body, type };
}

it('rebases on the displayed document and keeps subsequent edits on the merged body', async () => {
	const { base, type, body } = open();
	await type('!');
	notesStore.notes = [applyNoteEdit(base, { body: 'Bread\nMilk' }, createEditContext(Date.now))];
	await tick();
	window.dispatchEvent(new Event('pagehide'));
	expect(notesStore.notes[0].body).toBe('Bread\nMilk!');
	await tick();
	expect(body.textContent).toContain('Bread');
	await type('?');
	window.dispatchEvent(new Event('pagehide'));
	expect(notesStore.notes[0].body).toBe('Bread?\nMilk!');
});

it('undoing a body-only step leaves an incoming title alone', async () => {
	const { base, type, body, field } = open();
	await type('!');
	notesStore.updateNote(base.id, { title: 'Synced title' });
	await tick();
	expect(field.value).toBe('Synced title');
	await fireEvent.keyDown(body, { key: 'z', ctrlKey: true });
	window.dispatchEvent(new Event('pagehide'));
	expect(notesStore.notes[0]).toMatchObject({ title: 'Synced title', body: 'Milk' });
});

it('captures the final revision on visibility loss and never writes it again just to close', async () => {
	const { type, onClose } = open();
	const persist = vi.spyOn(notesStore.saving, 'persist');
	const flush = vi.spyOn(notesStore, 'flushNote');
	await type('!');
	vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
	document.dispatchEvent(new Event('visibilitychange'));
	expect(notesStore.notes[0].body).toBe('Milk!');
	window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
	expect(onClose).toHaveBeenCalledOnce();
	expect(persist).toHaveBeenCalledOnce();
	expect(flush).not.toHaveBeenCalled();
});

it('pin and colour changes keep the created activity and expose the pin state', async () => {
	const { base, getByRole, container } = open();
	const pin = getByRole('button', { name: 'Pin' });
	await fireEvent.click(pin);
	notesStore.setColor(base.id, 'blue');
	await tick();
	expect(pin.getAttribute('aria-pressed')).toBe('true');
	expect(container.querySelector('[data-note-meta]')?.textContent).toContain('Created');
});

it('cancels the confirmed restore if Escape leaves preview during the upload', async () => {
	const earlier = notesStore.createNote({ title: 'Current', body: 'Current body' });
	syncStore.account = {
		syncKey: 'key',
		accountId: 'account',
		authPublicKey: 'public',
		pairingCode: 'code'
	};
	const version = { ...earlier, title: 'Past' };
	history.loadNoteHistory.mockResolvedValue([{ historyId: 1, savedAt: 1, note: version }]);
	history.hydrateHistoryNote.mockResolvedValue({ note: version, missingAttachments: 0 });
	let finish!: (ok: boolean) => void;
	const sent = new Promise<boolean>((resolve) => (finish = resolve));
	vi.mocked(syncScheduler.flush).mockReturnValue(sent);
	const { container } = render(NoteEditor, { props: { noteId: earlier.id, onClose: vi.fn() } });
	await waitFor(() => expect(container.querySelector('nav button')).toBeTruthy());
	await fireEvent.click(container.querySelector('nav button')!);
	await fireEvent.click(container.querySelectorAll('[data-history-row]')[1]);
	await waitFor(() => expect(container.querySelector('h1')).toBeTruthy());
	await fireEvent.click(container.querySelector('[data-history-restore-action="start"]')!);
	await fireEvent.click(container.querySelector('[data-history-restore-action="confirm"]')!);
	await waitFor(() => expect(syncScheduler.flush).toHaveBeenCalled());
	await fireEvent.keyDown(window, { key: 'Escape' });
	await fireEvent.input(container.querySelector('[data-note-title]')!, {
		target: { value: 'New text' }
	});
	window.dispatchEvent(new Event('pagehide'));
	finish(true);
	await sent;
	await tick();
	expect(notesStore.notes[0].title).toBe('New text');
});

it('pasting a markdown heading into an empty title joins shared undo for both fields', async () => {
	const blank = notesStore.createNote({ title: '', body: '' });
	const { container } = render(NoteEditor, { props: { noteId: blank.id, onClose: vi.fn() } });
	const field = container.querySelector<HTMLTextAreaElement>('[data-note-title]')!;
	const body = container.querySelector<HTMLElement>('[data-body-editor]')!;
	const paste = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
	Object.defineProperty(paste, 'clipboardData', {
		value: {
			getData: (mime: string) => (mime === 'text/plain' ? '# Trip\nPacking list' : ''),
			files: [],
			items: []
		}
	});
	field.dispatchEvent(paste);
	await tick();
	expect(field.value).toBe('Trip');
	expect(body.textContent).toContain('Packing list');
	await fireEvent.keyDown(field, { key: 'z', ctrlKey: true });
	await tick();
	expect(field.value).toBe('');
	// An empty row holds a zero-width space for the caret.
	expect(body.textContent?.replaceAll('\u200b', '').trim()).toBe('');
});

it('keeps trashed notes read-only and rejects file paste on trashed or archived notes', async () => {
	const trashed = notesStore.createNote({ title: 'Gone', body: 'Body' });
	notesStore.trashNote(trashed.id);
	const view = render(NoteEditor, { props: { noteId: trashed.id, onClose: vi.fn() } });
	const field = view.container.querySelector<HTMLTextAreaElement>('[data-note-title]')!;
	expect(field.readOnly).toBe(true);
	const file = new File(['hello'], 'note.txt', { type: 'text/plain' });
	const paste = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
	Object.defineProperty(paste, 'clipboardData', {
		value: { getData: () => '', files: [file], items: [] }
	});
	view.container.querySelector('[data-editor-overlay]')!.dispatchEvent(paste);
	expect(paste.defaultPrevented).toBe(false);
	view.unmount();

	const archived = notesStore.createNote({ title: 'Stored', body: 'Body' });
	notesStore.toggleArchive(archived.id);
	const archivedView = render(NoteEditor, { props: { noteId: archived.id, onClose: vi.fn() } });
	const archivedPaste = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
	Object.defineProperty(archivedPaste, 'clipboardData', {
		value: { getData: () => '', files: [file], items: [] }
	});
	archivedView.container.querySelector('[data-editor-overlay]')!.dispatchEvent(archivedPaste);
	expect(archivedPaste.defaultPrevented).toBe(false);
});

it('does not hijack paste inside the find bar', async () => {
	const { container, body } = open();
	await fireEvent.keyDown(body, { key: 'f', code: 'KeyF', ctrlKey: true });
	await tick();
	await tick();
	const findInput = container.querySelector<HTMLInputElement>('[data-editor-find] input')!;
	expect(findInput).toBeTruthy();
	const file = new File(['hello'], 'note.txt', { type: 'text/plain' });
	const paste = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
	Object.defineProperty(paste, 'clipboardData', {
		value: { getData: () => '', files: [file], items: [] }
	});
	findInput.dispatchEvent(paste);
	expect(paste.defaultPrevented).toBe(false);
});

it('continues the authored text when composition refuses the merged body', async () => {
	const { base, type, body } = open();
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	await type(' a');
	await fireEvent.compositionStart(body);
	notesStore.notes = [applyNoteEdit(base, { body: 'Bread\nMilk' }, createEditContext(Date.now))];
	await tick();
	await vi.advanceTimersByTimeAsync(800);
	expect(notesStore.notes[0].body).toBe('Bread\nMilk a');
	expect(body.textContent).not.toContain('Bread');
	const line = body.querySelector('[data-line-text]')!;
	line.firstChild!.textContent = 'Milk a b';
	await fireEvent.compositionEnd(body, { data: ' b' });
	window.dispatchEvent(new Event('pagehide'));
	expect(notesStore.notes[0].body).toBe('Bread\nMilk a b');
});

it('keeps unsaved input on the original note when sync moves it into Trash', async () => {
	const { base, type, onClose } = open();
	await type('!');
	notesStore.trashNote(base.id);
	await tick();
	expect(onClose).toHaveBeenCalledOnce();
	expect(notesStore.notes).toHaveLength(1);
	expect(notesStore.notes[0]).toMatchObject({ id: base.id, body: 'Milk!', trashed: true });
	expect(actionUndo.past.map((step) => step.message)).toEqual(['Moved to trash']);
});

it('says a note was trashed elsewhere when that closes it, and undo brings it back', async () => {
	const { base, type, onClose } = open();
	notesStore.updateNote(base.id, { pinned: true });
	await type('!');
	const elsewhere = createEditContext(() => Date.now() + 1);
	notesStore.notes = [
		applyNoteEdit(
			notesStore.notes[0],
			{ trashed: true, trashedAt: Date.now(), pinned: false },
			elsewhere
		)
	];
	await tick();

	expect(onClose).toHaveBeenCalledOnce();
	expect(actionUndo.bar).toBe('Note moved to trash elsewhere');
	actionUndo.undo();
	expect(notesStore.notes[0]).toMatchObject({
		body: 'Milk!',
		trashed: false,
		trashedAt: null,
		pinned: true
	});
	actionUndo.redo();
	expect(notesStore.notes[0]).toMatchObject({ trashed: true, pinned: false });
});

it('undo after a change from elsewhere never reaches back past the text it dropped', async () => {
	const { base, type, body } = open();
	const undone = vi.fn();
	const action = { message: 'Note archived', noteIds: [], undo: undone, redo: vi.fn() };
	actionUndo.push(action);
	await type('!');
	window.dispatchEvent(new Event('pagehide'));
	notesStore.notes = [
		applyNoteEdit(notesStore.notes[0], { body: 'Bread\nMilk!' }, createEditContext(Date.now))
	];
	await tick();
	expect(body.textContent).toContain('Bread');

	await fireEvent.keyDown(body, { key: 'z', ctrlKey: true });
	expect(undone).not.toHaveBeenCalled();
	expect(notesStore.notes[0].id).toBe(base.id);

	// Typing after the change is undone as ever, and so is an action made after it.
	await type('?');
	await fireEvent.keyDown(body, { key: 'z', ctrlKey: true });
	expect(body.textContent).not.toContain('?');
	expect(undone).not.toHaveBeenCalled();
	actionUndo.push(action);
	await fireEvent.keyDown(body, { key: 'z', ctrlKey: true });
	expect(undone).toHaveBeenCalledOnce();
});

it('keeps the editor and its draft through a same-workspace reload', async () => {
	const { base, type, onClose } = open();
	await notesStore.waitForPendingProfileWrites();
	await type('!');
	await notesStore.reloadForProfile();
	await tick();
	expect(onClose).not.toHaveBeenCalled();
	window.dispatchEvent(new Event('pagehide'));
	expect(notesStore.notes).toHaveLength(1);
	expect(notesStore.notes[0]).toMatchObject({ id: base.id, body: 'Milk!' });
});

it.each(['Move to trash', 'Archive', 'Close note'])(
	'discards a blank new note on %s',
	async (name) => {
		const blank = notesStore.createNote();
		const view = render(NoteEditor, {
			props: { noteId: blank.id, newDraft: true, onClose: vi.fn() }
		});
		await fireEvent.click(view.getByRole('button', { name }));
		await vi.waitFor(() => expect(notesStore.notes).toHaveLength(0));
		expect(actionUndo.bar).toBeNull();
	}
);

it('discards a new draft emptied after an autosave, without restoring a fragment to Trash', async () => {
	const draft = notesStore.createNote();
	const view = render(NoteEditor, {
		props: { noteId: draft.id, newDraft: true, onClose: vi.fn() }
	});
	const title = view.container.querySelector('[data-note-title]')!;
	await fireEvent.input(title, { target: { value: 'A fragment' } });
	window.dispatchEvent(new Event('pagehide'));
	expect(notesStore.notes[0].title).toBe('A fragment');
	await fireEvent.input(title, { target: { value: '' } });
	await fireEvent.click(view.getByRole('button', { name: 'Close note' }));
	await vi.waitFor(() => expect(notesStore.notes).toHaveLength(0));
	expect(actionUndo.bar).toBeNull();
});

it('keeps a deliberately scheduled new reminder without text', async () => {
	const reminder = Date.now() + 60_000;
	const draft = notesStore.createNote({ reminder });
	let close!: () => Promise<void>;
	render(NoteEditor, {
		props: {
			noteId: draft.id,
			newDraft: true,
			onClose: vi.fn(),
			registerClose: (fn) => (close = fn)
		}
	});
	await close();
	expect(notesStore.notes[0]).toMatchObject({ id: draft.id, reminder, trashed: false });
	expect(actionUndo.bar).toBeNull();
});

it('reopens only the failed note once and allows it to be dismissed again', async () => {
	const { base, unmount } = open();
	await notesStore.waitForPendingProfileWrites();
	notesStore.failedNoteSaves[base.id] = true;
	await fireEvent.keyDown(window, { key: 'Escape' });
	unmount();
	await vi.waitFor(() => expect(actions.openNote).toHaveBeenCalledWith(base.id));
	const reopened = render(NoteEditor, { props: { noteId: base.id, onClose: vi.fn() } });
	expect(reopened.getByRole('alert').textContent).toContain('Could not save');
	await fireEvent.keyDown(window, { key: 'Escape' });
	reopened.unmount();
	render(NoteEditor, { props: { noteId: null, onClose: vi.fn() } });
	await tick();
	expect(actions.openNote).toHaveBeenCalledOnce();
});

it('does not open a failed card save or interrupt a composer from the idle editor', async () => {
	const item = notesStore.createNote({ title: 'Card' });
	await notesStore.waitForPendingProfileWrites();
	composerStore.writing = true;
	notesStore.failedNoteSaves[item.id] = true;
	render(NoteEditor, { props: { noteId: null, onClose: vi.fn() } });
	await tick();
	expect(actions.closeNote).not.toHaveBeenCalled();
	expect(actions.openNote).not.toHaveBeenCalled();
});

it('does not reopen a delayed failure over a newer editor', async () => {
	const { base, unmount } = open();
	await notesStore.waitForPendingProfileWrites();
	let release!: () => void;
	const pending = new Promise<void>((resolve) => (release = resolve));
	vi.spyOn(notesStore.saving, 'waitForNote').mockReturnValueOnce(pending);
	await fireEvent.keyDown(window, { key: 'Escape' });
	unmount();
	const other = open();
	notesStore.failedNoteSaves[base.id] = true;
	release();
	await pending;
	await tick();
	expect(actions.closeNote).not.toHaveBeenCalled();
	expect(actions.openNote).not.toHaveBeenCalled();
	expect(other.onClose).not.toHaveBeenCalled();
});

it('does not keep cleared text from a composer hand-off as an established note', async () => {
	const draft = notesStore.createNote({ title: 'From the bar' });
	const view = render(NoteEditor, {
		props: { noteId: draft.id, newDraft: true, autofocusBody: false, onClose: vi.fn() }
	});
	await fireEvent.input(view.container.querySelector('[data-note-title]')!, {
		target: { value: '' }
	});
	await fireEvent.click(view.getByRole('button', { name: 'Close note' }));
	await vi.waitFor(() => expect(notesStore.notes).toHaveLength(0));
	expect(actionUndo.bar).toBeNull();
});

it('discards an untouched seeded reminder without creating a blank trash entry', async () => {
	const reminder = Date.now() + 60_000;
	const draft = notesStore.createNote({ reminder });
	composerStore.markSeededReminder(draft.id, reminder);
	const view = render(NoteEditor, {
		props: { noteId: draft.id, newDraft: true, onClose: vi.fn() }
	});
	await fireEvent.click(view.getByRole('button', { name: 'Close note' }));
	await vi.waitFor(() => expect(notesStore.notes).toHaveLength(0));
	expect(actionUndo.bar).toBeNull();
});

it('reports a failed history transition during save recovery', async () => {
	const { base } = open();
	await notesStore.waitForPendingProfileWrites();
	notesStore.failedNoteSaves[base.id] = true;
	const error = new Error('History failed');
	actions.closeNote.mockRejectedValueOnce(error);
	const reported = vi.spyOn(notesStore, 'recordPersistenceError').mockImplementation(() => {});
	await fireEvent.keyDown(window, { key: 'Escape' });
	await vi.waitFor(() =>
		expect(reported).toHaveBeenCalledWith(
			'Could not reopen the unsaved note',
			error,
			TEST_WORKSPACE
		)
	);
	expect(actions.openNote).not.toHaveBeenCalled();
});

it('shows only content activity for a recently pinned note in the command palette', () => {
	const item = notesStore.createNote({ title: 'Recently pinned' });
	notesStore.togglePin(item.id);
	rememberRecentNote(syncStore.activePid, item.id);
	const view = render(CommandPalette, { props: { onClose: vi.fn(), onBackup: vi.fn() } });
	expect(view.getByRole('group', { name: 'Recent' }).textContent).toContain('Created');
});

it('journals typing within 300 ms, whether or not it pauses', async () => {
	const { base, type } = open();
	await notesStore.waitForPendingProfileWrites();
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
	for (const letter of ['a', 'b', 'c', 'd']) {
		await type(letter);
		await vi.advanceTimersByTimeAsync(100);
	}
	expect(readPendingNotes(TEST_WORKSPACE)[base.id].body).toContain('Milkabc');
});

it('stands in for the composer without fading in over its text', () => {
	const base = notesStore.createNote({ title: 'Title', body: 'Milk' });
	composerStore.draftId = base.id;
	const view = render(NoteEditor, { props: { noteId: base.id, onClose: vi.fn() } });
	expect(view.container.querySelector('[data-editor-overlay][data-handed-over]')).toBeTruthy();
	view.unmount();
	composerStore.draftId = null;
	expect(open().container.querySelector('[data-handed-over]')).toBeNull();
});
