import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const navigationMocks = vi.hoisted(() => ({ goto: vi.fn() }));
const cryptoMocks = vi.hoisted(() => ({
	isEncryptedScrapsCacheBackup: vi.fn(() => true),
	decryptBackup: vi.fn(),
	encryptBackup: vi.fn()
}));

const files = vi.hoisted(() => ({ saveFile: vi.fn() }));

vi.mock('$app/navigation', () => navigationMocks);
vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({ startNewNote: vi.fn(), closeNote: vi.fn() })
}));
vi.mock('#lib/backupCrypto.js', () => cryptoMocks);
vi.mock('#lib/saveFile.js', () => files);

import { BackupImportMode, type ScrapsCacheBackup } from '#lib/backup.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { actionUndo } from '#lib/stores/actionUndo.svelte.js';
import Topbar from './Topbar.svelte';
import { workspaceRewrites } from '#lib/stores/workspaceRewrites.svelte.js';

const decryptedBackup = {
	version: 5,
	exportedAt: 1,
	notes: [],
	labels: [],
	boards: [],
	activeBoardId: '',
	tombstones: {},
	labelTombstones: {},
	boardTombstones: {},
	canvasLibrary: [],
	reminderHistory: [],
	ui: { sidebarOpen: true, dark: null, layout: 'grid', rawMarkdown: false }
};

function encryptedFile(): File {
	return new File(['{}'], 'backup.scraps-cache-backup', { type: 'application/json' });
}

function assignFile(input: HTMLInputElement, file: File) {
	Object.defineProperty(input, 'files', { configurable: true, value: [file] });
}

describe('Topbar backup import', () => {
	// Topbar loads the Keep reader when a file is chosen. Loading it here keeps its
	// first transform out of the test's waits.
	beforeAll(() => import('#lib/keepImport.js'), 30_000);

	afterEach(() => {
		actionUndo.clear();
		vi.restoreAllMocks();
		cryptoMocks.isEncryptedScrapsCacheBackup.mockReturnValue(true);
	});

	async function chooseFile(file: File) {
		await fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
		const importMenuItem = screen.getByRole('menuitem', { name: 'Restore from a backup…' });
		await fireEvent.pointerDown(importMenuItem, { pointerType: 'mouse' });
		await fireEvent.click(importMenuItem);
		await waitFor(() => expect(screen.getByRole('heading', { name: 'Import notes' })).toBeTruthy());
		const input = document.querySelector('input[type="file"]');
		if (!(input instanceof HTMLInputElement)) throw new Error('backup file input missing');
		assignFile(input, file);
		await fireEvent.change(input);
	}

	it.each([
		['a text file', 'hello not json'],
		['an empty file', ''],
		['other JSON', '{"a":1}']
	])('says what a wrong file is not, for %s', async (_, content) => {
		cryptoMocks.isEncryptedScrapsCacheBackup.mockReturnValue(false);
		render(Topbar);
		await chooseFile(new File([content], 'notes.txt'));

		expect((await screen.findByRole('alert')).textContent?.trim()).toBe(
			'This is not a Scraps Cache backup or Google Keep Takeout.'
		);
		expect(
			(screen.getByRole('button', { name: 'Choose file' }) as HTMLButtonElement).disabled
		).toBe(false);
	});

	it('keeps the focus in the field when a passphrase is wrong, and takes another', async () => {
		const unlock = Promise.withResolvers<unknown>();
		cryptoMocks.decryptBackup.mockReset().mockReturnValueOnce(unlock.promise);
		render(Topbar);
		await chooseFile(encryptedFile());
		const field = await screen.findByLabelText('Backup passphrase');
		field.focus();
		await fireEvent.input(field, { target: { value: 'wrong' } });
		await fireEvent.submit(field.closest('form')!);
		await waitFor(() => expect((field as HTMLInputElement).readOnly).toBe(true));
		expect(document.activeElement).toBe(field);
		await waitFor(() => expect(cryptoMocks.decryptBackup).toHaveBeenCalledTimes(1));
		// Enter in the field while it works does not start a second unlock.
		await fireEvent.submit(field.closest('form')!);
		expect(cryptoMocks.decryptBackup).toHaveBeenCalledTimes(1);

		unlock.reject(new Error('Backup passphrase is incorrect or the file is damaged'));
		expect((await screen.findByRole('alert')).textContent).toContain('incorrect');
		expect(document.activeElement).toBe(field);
		expect((field as HTMLInputElement).readOnly).toBe(false);

		cryptoMocks.decryptBackup.mockResolvedValueOnce(decryptedBackup);
		await fireEvent.input(field, { target: { value: 'a strong passphrase' } });
		await fireEvent.submit(field.closest('form')!);
		await screen.findByRole('heading', { name: 'How should this backup be imported?' });
	});

	it('keeps the encrypted backup flow alive through unlock and import mode selection', async () => {
		cryptoMocks.decryptBackup.mockResolvedValue(decryptedBackup);
		const importBackup = vi
			.spyOn(workspaceRewrites, 'importBackup')
			.mockResolvedValue({ success: true });
		render(Topbar);
		await chooseFile(encryptedFile());

		await waitFor(() =>
			expect(screen.getByRole('heading', { name: 'Unlock this backup' })).toBeTruthy()
		);
		await fireEvent.input(screen.getByLabelText('Backup passphrase'), {
			target: { value: 'a strong passphrase' }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Unlock and import' }));

		await waitFor(() =>
			expect(
				screen.getByRole('heading', { name: 'How should this backup be imported?' })
			).toBeTruthy()
		);
		await fireEvent.click(screen.getByRole('button', { name: /keep local notes/i }));

		await waitFor(() =>
			expect(importBackup).toHaveBeenCalledWith(decryptedBackup, BackupImportMode.Keep)
		);
		expect(actionUndo.bar).toBe('Notes imported');
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Settings' }))
		);
	});

	it('says before the choice how many attachments a Keep export lacks', async () => {
		const note = { isTrashed: false, attachments: [{ filePath: 'gone.png' }] };
		const zip = zipSync({ 'Takeout/Keep/Note.json': strToU8(JSON.stringify(note)) });
		render(Topbar);
		await chooseFile(new File([zip.slice()], 'takeout.zip', { type: 'application/zip' }));

		await waitFor(() =>
			expect(screen.getByText(/1 attachment is not in this export/)).toBeTruthy()
		);
	});

	it('says before the choice how many attachments a backup will not bring', async () => {
		const lacking = { id: 'shot', mime: 'image/png', dataUrl: '', createdAt: 1 };
		cryptoMocks.decryptBackup.mockResolvedValue({
			...decryptedBackup,
			notes: [{ id: 'trip', title: 'Trip', images: [lacking] }]
		});
		render(Topbar);
		await chooseFile(encryptedFile());
		await fireEvent.input(await screen.findByLabelText('Backup passphrase'), {
			target: { value: 'a strong passphrase' }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Unlock and import' }));

		const choice = await screen.findByRole('dialog', {
			name: 'How should this backup be imported?'
		});
		expect(choice.textContent).toContain('1 attachment is neither in this backup nor on this');
	});

	it('stays open to say what the backup just made goes without', async () => {
		cryptoMocks.encryptBackup.mockResolvedValue({});
		const backup = decryptedBackup as unknown as ScrapsCacheBackup;
		const exported = vi
			.spyOn(notesStore, 'exportBackup')
			.mockResolvedValueOnce({ backup, missing: 2 })
			.mockResolvedValueOnce({ backup, missing: 0 });
		render(Topbar);
		await fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
		const item = screen.getByRole('menuitem', { name: 'Back up notes…' });
		await fireEvent.pointerDown(item, { pointerType: 'mouse' });
		await fireEvent.click(item);
		for (const label of ['Backup passphrase', 'Confirm passphrase'])
			await fireEvent.input(await screen.findByLabelText(label), {
				target: { value: 'a strong passphrase' }
			});
		await fireEvent.click(screen.getByRole('button', { name: 'Export backup' }));

		expect((await screen.findByRole('alert')).textContent).toBe(
			'The backup was made, but 2 attachments are not ready on this device yet and are not in it.'
		);
		expect(files.saveFile).toHaveBeenCalledTimes(1);
		expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();

		// Made again once they are there, it closes as it always does.
		await fireEvent.click(screen.getByRole('button', { name: 'Export backup' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(exported).toHaveBeenCalledTimes(2);
	});
});
