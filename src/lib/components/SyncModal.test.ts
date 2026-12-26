import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSyncIdentity, formatPairingCode, identityFromSyncKey } from '#lib/syncPairing.js';
import type { StoredProfile } from '#lib/profiles.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { profileCoordinator } from '#lib/stores/profiles.svelte.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { SYNC_VERSION_MISMATCH_MESSAGE } from '#lib/relayClient.js';
import type { StartedDeviceLink } from '#lib/deviceLink.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import SyncModal from './SyncModal.svelte';
import { loadTurnstileNeed, type TurnstileNeed } from '#lib/turnstileOrigin.js';

// The pairing calls of the sync dialog, each replaced by the test that uses it.
const deviceLink = vi.hoisted(() => ({
	startDeviceLink: vi.fn(),
	startExistingDeviceLink: vi.fn(),
	pollDeviceLink: vi.fn()
}));
vi.mock('#lib/deviceLink.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/deviceLink.js')>()),
	...deviceLink
}));

// The sync server says whether it wants a Turnstile token; most tests use one that does not.
vi.mock('#lib/turnstileOrigin.js', () => ({
	loadTurnstileNeed: vi.fn(async (): Promise<TurnstileNeed> => ({ kind: 'none' }))
}));
const CHECK: TurnstileNeed = { kind: 'check', origin: 'https://verify.scrapscache.com' };
const tokenFrom = (
	frame: HTMLIFrameElement,
	token: string,
	origin = CHECK.kind === 'check' ? CHECK.origin : ''
) =>
	window.dispatchEvent(
		new MessageEvent('message', {
			origin,
			source: frame.contentWindow,
			data: { type: 'scrapscache-turnstile', token }
		})
	);
import { TEST_WORKSPACE } from '../../tests/workspace';
import { showOpenWorkspaceSyncing } from '../../tests/syncing';
import { workspaceRewrites } from '#lib/stores/workspaceRewrites.svelte.js';

function profile(id: string, name: string, createdAt: number): StoredProfile {
	return { id, name, createdAt, syncKey: createSyncIdentity().syncKey };
}

async function expand(name: string) {
	await fireEvent.click(screen.getByRole('button', { name: `Expand ${name}` }));
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((done, fail) => {
		resolve = done;
		reject = fail;
	});
	return { promise, resolve, reject };
}

describe('SyncModal profile interactions', () => {
	let home: StoredProfile;
	let main: StoredProfile;
	let side: StoredProfile;

	beforeEach(() => {
		vi.restoreAllMocks();
		for (const mock of Object.values(deviceLink)) mock.mockReset();
		localStorage.clear();
		home = { id: 'device-local', name: 'Home', syncKey: '', createdAt: 0 };
		main = profile('profile-main', 'Main', 1);
		side = profile('profile-side', 'Side', 2);
		syncStore.profiles = [home, main, side];
		syncStore.activateProfile(main);
		syncStore.lastError = null;
		syncStore.progress = null;
		syncStore.usage = null;
		profileCoordinator.switching = false;
		showOpenWorkspaceSyncing(false);
	});

	it('keeps an incompatibility message visible after a failed manual sync', async () => {
		const sync = vi.spyOn(syncScheduler, 'request').mockImplementation(async () => {
			syncStore.lastError = SYNC_VERSION_MISMATCH_MESSAGE;
			return false;
		});
		render(SyncModal, { props: { onClose: vi.fn() } });
		await fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));

		await waitFor(() =>
			expect(screen.getAllByText(SYNC_VERSION_MISMATCH_MESSAGE).length).toBeGreaterThan(0)
		);
		expect(screen.queryByText(/Reloading to update/)).toBeNull();
		const retry = screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement;
		expect(retry.disabled).toBe(false);
		await fireEvent.click(retry);
		await waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
		expect(screen.getAllByText(SYNC_VERSION_MISMATCH_MESSAGE).length).toBeGreaterThan(0);
	});

	it('finishes a switch and dismisses the sync screen', async () => {
		const handover = deferred<{ success: boolean }>();
		vi.spyOn(profileCoordinator, 'switchTo').mockImplementation(async () => {
			const result = await handover.promise;
			syncStore.activateProfile(side);
			return result;
		});
		const onClose = vi.fn();
		render(SyncModal, { props: { onClose } });

		const target = screen.getByRole('button', { name: 'Switch to Side' }) as HTMLButtonElement;
		await fireEvent.click(target);
		expect(target.disabled).toBe(true);
		expect((screen.getByLabelText('Close') as HTMLButtonElement).disabled).toBe(true);

		handover.resolve({ success: true });
		await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
	});

	it('expands a workspace without switching and keeps rename on the row', async () => {
		const switchTo = vi.spyOn(profileCoordinator, 'switchTo');
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Side');
		expect(switchTo).not.toHaveBeenCalled();
		await fireEvent.click(screen.getByRole('button', { name: 'Rename Side' }));
		expect(screen.getByRole('textbox', { name: 'Workspace name' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Main is active' })).toBeTruthy();
	});

	it('renames a workspace inline and keeps the row editable when saving fails', async () => {
		const rename = vi
			.spyOn(profileCoordinator, 'rename')
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ ...side, name: 'Studio' });

		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Side');
		await fireEvent.click(screen.getByRole('button', { name: 'Rename Side' }));
		const field = screen.getByRole('textbox', { name: 'Workspace name' }) as HTMLInputElement;
		expect(field.value).toBe('Side');

		await fireEvent.input(field, { target: { value: 'Studio' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
		await waitFor(() => expect(screen.getByText('Could not rename that workspace')).toBeTruthy());
		expect(screen.getByRole('textbox', { name: 'Workspace name' })).toBeTruthy();

		await fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
		await waitFor(() =>
			expect(screen.queryByRole('textbox', { name: 'Workspace name' })).toBeNull()
		);
		expect(rename).toHaveBeenLastCalledWith(side.id, 'Studio');
	});

	it('escapes an inline rename without saving', async () => {
		const rename = vi.spyOn(profileCoordinator, 'rename');
		render(SyncModal, { props: { onClose: vi.fn() } });

		await expand('Side');
		await fireEvent.click(screen.getByRole('button', { name: 'Rename Side' }));
		const field = screen.getByRole('textbox', { name: 'Workspace name' });
		await fireEvent.input(field, { target: { value: 'Discarded' } });
		await fireEvent.keyDown(field, { key: 'Escape' });

		expect(rename).not.toHaveBeenCalled();
		expect(screen.queryByRole('textbox', { name: 'Workspace name' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Switch to Side' })).toBeTruthy();
	});

	it('focuses and selects the name when an inline rename opens', async () => {
		render(SyncModal, { props: { onClose: vi.fn() } });

		await expand('Side');
		await fireEvent.click(screen.getByRole('button', { name: 'Rename Side' }));
		const field = screen.getByRole('textbox', { name: 'Workspace name' }) as HTMLInputElement;

		expect(document.activeElement).toBe(field);
		expect(field.selectionStart).toBe(0);
		expect(field.selectionEnd).toBe('Side'.length);
	});

	it('keeps Escape with the row while it edits, and returns it to the dialog after', async () => {
		const onClose = vi.fn();
		render(SyncModal, { props: { onClose } });

		await expand('Side');
		await fireEvent.click(screen.getByRole('button', { name: 'Rename Side' }));
		const field = screen.getByRole('textbox', { name: 'Workspace name' });

		// The row consumes this one: it cancels the rename without closing the sheet.
		await fireEvent.keyDown(field, { key: 'Escape' });
		expect(onClose).not.toHaveBeenCalled();
		expect(screen.queryByRole('textbox', { name: 'Workspace name' })).toBeNull();

		await tick();
		expect(screen.getByRole('button', { name: 'Rename Side' })).toBeTruthy();
	});

	it('keeps Escape with an expanded workspace row', async () => {
		const onClose = vi.fn();
		render(SyncModal, { props: { onClose } });
		await expand('Side');
		expect(screen.getByRole('button', { name: 'Rename Side' })).toBeTruthy();
		await fireEvent.keyDown(document, { key: 'Escape' });
		expect(screen.queryByRole('button', { name: 'Rename Side' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Expand Side' })).toBeTruthy();
		expect(onClose).not.toHaveBeenCalled();
	});

	it('holds the dialog open while a row awaits confirmation, wherever Escape lands', async () => {
		const hits: string[] = [];
		const origWarn = console.warn;
		console.warn = (...args: unknown[]) => {
			const text = args.map(String).join(' ');
			if (text.includes('derived_inert')) hits.push(text);
			origWarn.apply(console, args as []);
		};
		const onClose = vi.fn();
		try {
			render(SyncModal, { props: { onClose } });

			await expand('Side');
			await fireEvent.click(
				screen.getByRole('button', { name: 'Stop syncing Side on this device' })
			);
			expect(document.activeElement).toBe(
				screen.getByRole('button', { name: 'Keep syncing Side' })
			);

			await fireEvent.keyDown(document, { key: 'Escape' });
			expect(screen.queryByRole('button', { name: 'Keep syncing Side' })).toBeNull();
			expect(onClose).not.toHaveBeenCalled();

			await fireEvent.keyDown(document, { key: 'Escape' });
			expect(screen.queryByRole('button', { name: 'Stop syncing Side on this device' })).toBeNull();
			expect(screen.getByRole('button', { name: 'Expand Side' })).toBeTruthy();
			expect(onClose).not.toHaveBeenCalled();

			await fireEvent.keyDown(window, { key: 'Escape' });
			expect(onClose).toHaveBeenCalled();
			expect(hits).toEqual([]);
		} finally {
			console.warn = origWarn;
		}
	});

	it('hands focus back to the control that opened a panel', async () => {
		render(SyncModal, { props: { onClose: vi.fn() } });

		await expand('Side');
		const unlinkTile = screen.getByRole('button', { name: 'Stop syncing Side on this device' });
		await fireEvent.click(unlinkTile);
		await fireEvent.keyDown(document, { key: 'Escape' });
		await tick();
		expect(document.activeElement).toBe(
			screen.getByRole('button', { name: 'Stop syncing Side on this device' })
		);

		const renameTile = screen.getByRole('button', { name: 'Rename Side' });
		await fireEvent.click(renameTile);
		await fireEvent.keyDown(document, { key: 'Escape' });
		await tick();
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Rename Side' }));
	});

	it('leaves focus where a click away from an open panel put it', async () => {
		render(SyncModal, { props: { onClose: vi.fn() } });

		await expand('Side');
		await fireEvent.click(screen.getByRole('button', { name: 'Stop syncing Side on this device' }));
		const elsewhere = screen.getByRole('button', { name: 'Main is active' });
		elsewhere.focus();
		await fireEvent.pointerDown(elsewhere);

		expect(screen.queryByRole('button', { name: 'Keep syncing Side' })).toBeNull();
		expect(document.activeElement).toBe(elsewhere);
	});

	it('requires confirmation on the row before unlinking an inactive workspace', async () => {
		const unlink = vi.spyOn(profileCoordinator, 'unlink').mockResolvedValue({ success: true });
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Side');
		await fireEvent.click(screen.getByRole('button', { name: 'Stop syncing Side on this device' }));
		expect(unlink).not.toHaveBeenCalled();
		// Nothing is deleted, so the confirm is a neutral surface, not a red one.
		const confirmPanel = screen
			.getByRole('button', { name: 'Keep syncing Side' })
			.closest('.confirm')!;
		expect(confirmPanel.className).not.toMatch(/danger/i);
		// Other workspaces stay reachable while one row asks for confirmation.
		expect(screen.getByRole('button', { name: 'Main is active' })).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Keep syncing Side' }));
		expect(unlink).not.toHaveBeenCalled();

		await fireEvent.click(screen.getByRole('button', { name: 'Stop syncing Side on this device' }));
		await fireEvent.click(
			screen.getByRole('button', { name: 'Yes, stop syncing Side on this device' })
		);
		await waitFor(() => expect(unlink).toHaveBeenCalledWith(side.id));
	});

	it('switches to a private workspace without changing the synced ones', async () => {
		vi.spyOn(profileCoordinator, 'switchTo').mockImplementation(async (id) => {
			expect(id).toBe(home.id);
			syncStore.activateLocalWorkspace(home.id);
			return { success: true };
		});
		const onClose = vi.fn();
		render(SyncModal, { props: { onClose } });

		expect(screen.getByText('Only on this device')).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Switch to Home' }));
		await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
		expect(syncStore.profiles).toEqual([home, main, side]);
		expect(syncStore.activePid).toBe(home.id);
	});

	it('lists a synced default workspace as that same row', async () => {
		const promoted: StoredProfile = {
			id: 'device-local',
			name: 'Home',
			syncKey: createSyncIdentity().syncKey,
			createdAt: 1
		};
		syncStore.profiles = [promoted];
		syncStore.activateProfile(promoted);
		render(SyncModal, { props: { onClose: vi.fn() } });

		expect(screen.getByRole('button', { name: 'Home is active' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Switch to Home' })).toBeNull();
		await expand('Home');
		expect(screen.getByRole('button', { name: /Replace the cloud copy/ })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /sync this workspace/i })).toBeNull();
	});

	it('asks for a new key when a sync finds the key retired, and creates it', async () => {
		vi.spyOn(syncScheduler, 'request').mockImplementation(async () => {
			syncStore.keyRetired = true;
			syncStore.lastError = 'This sync key was deleted from the cloud.';
			return false;
		});

		const replace = vi
			.spyOn(profileCoordinator, 'replaceRetiredKey')
			.mockResolvedValue({ success: true });

		render(SyncModal, { props: { onClose: vi.fn() } });
		await fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
		expect(
			await screen.findByText(/sync key was deleted from the cloud, so it can no longer sync/)
		).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Create new key' }));
		await waitFor(() => expect(replace).toHaveBeenCalledWith('profile-main', undefined));
		expect(await screen.findByText(/has a new sync key/)).toBeTruthy();
	});

	it('offers a new key instead of a resync once the key is known to be retired', async () => {
		syncStore.keyRetired = true;
		render(SyncModal, { props: { onClose: vi.fn() } });

		await fireEvent.click(screen.getByRole('button', { name: 'Create new sync key' }));

		expect(await screen.findByRole('button', { name: 'Create new key' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Replace cloud copy' })).toBeNull();
	});

	it('shows the same new-workspace action whether a private or synced workspace is active', async () => {
		const { unmount } = render(SyncModal, { props: { onClose: vi.fn() } });
		const syncedClass = screen.getByRole('button', { name: '+ New workspace' }).className;
		unmount();

		syncStore.activateLocalWorkspace(TEST_WORKSPACE);
		render(SyncModal, { props: { onClose: vi.fn() } });

		const create = screen.getByRole('button', { name: '+ New workspace' });
		expect(create.className).toBe(syncedClass);
		expect(screen.queryByText('These notes stay on this device.')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
	});

	it('asks before creating an empty local workspace from + New workspace', async () => {
		const createLocal = vi
			.spyOn(profileCoordinator, 'createLocal')
			.mockResolvedValue({ success: true });
		const createSynced = vi.spyOn(profileCoordinator, 'startSync');
		render(SyncModal, { props: { onClose: vi.fn() } });
		await fireEvent.click(screen.getByRole('button', { name: '+ New workspace' }));
		expect(createLocal).not.toHaveBeenCalled();
		await fireEvent.click(screen.getByRole('button', { name: /Create workspace/ }));
		await waitFor(() => expect(createLocal).toHaveBeenCalledTimes(1));
		expect(createSynced).not.toHaveBeenCalled();
		expect(screen.queryByRole('button', { name: /Create workspace/ })).toBeNull();
		expect(screen.getByText('Created a local workspace on this device.')).toBeTruthy();
	});

	it('keeps export visible and workspace actions behind the chevron', async () => {
		render(SyncModal, { props: { onClose: vi.fn() } });
		expect(screen.getByRole('button', { name: 'Export Main' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Export Home' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Rename Main' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Stop syncing Main on this device' })).toBeNull();
		expect(screen.queryByRole('button', { name: /Replace the cloud copy/ })).toBeNull();

		await expand('Main');
		const resync = screen.getByRole('button', { name: /Replace the cloud copy/ });
		const remove = screen.getByRole('button', { name: /Remove from the cloud/ });
		expect(screen.getAllByRole('button', { name: 'Rename Main' })).toHaveLength(1);
		expect(
			screen.getAllByRole('button', { name: 'Stop syncing Main on this device' })
		).toHaveLength(1);
		expect(resync).toBeTruthy();
		expect(remove).toBeTruthy();
	});

	it('expands a private workspace with rename, sync, and delete', async () => {
		render(SyncModal, { props: { onClose: vi.fn() } });
		expect(screen.getByRole('button', { name: 'Export Home' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /sync this workspace/i })).toBeNull();

		await expand('Home');
		expect(screen.getByRole('button', { name: 'Rename Home' })).toBeTruthy();
		expect(screen.getByRole('button', { name: /sync this workspace/i })).toBeTruthy();
		expect(screen.getByRole('button', { name: /Delete from this device/ })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Stop syncing Home on this device' })).toBeNull();
		expect(screen.queryByRole('button', { name: /Remove from the cloud/ })).toBeNull();
	});

	it.each([
		['Home', 'device-local'],
		['Main', 'profile-main'],
		['Side', 'profile-side']
	])('deletes the %s workspace after confirmation', async (name, id) => {
		const remove = vi.spyOn(profileCoordinator, 'remove').mockResolvedValue({ success: true });
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand(name);
		await fireEvent.click(screen.getByRole('button', { name: /Delete from this device/ }));
		expect(remove).not.toHaveBeenCalled();
		expect(screen.getByText(new RegExp(`delete “${name}” and its notes`))).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: 'Delete from this device' }));
		await waitFor(() => expect(remove).toHaveBeenCalledWith(id));
		expect(screen.getByText('Workspace deleted from this device.')).toBeTruthy();
	});

	it('lists extra local workspaces with local actions', async () => {
		const local: StoredProfile = { id: 'local-1', name: 'Studio', syncKey: '', createdAt: 3 };
		syncStore.profiles = [main, side, local];
		syncStore.activateLocalWorkspace(local.id);
		render(SyncModal, { props: { onClose: vi.fn() } });

		expect(screen.getByRole('button', { name: 'Studio is active' })).toBeTruthy();
		await expand('Studio');
		expect(screen.getByRole('button', { name: /sync this workspace/i })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Rename Studio' })).toBeTruthy();
		expect(screen.getByRole('button', { name: /Delete from this device/ })).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'Stop syncing Studio on this device' })).toBeNull();
	});

	it('keeps sync screen open and shows error if switch fails', async () => {
		vi.spyOn(profileCoordinator, 'switchTo').mockResolvedValueOnce({
			success: false,
			error: 'Switch blocked'
		});
		const onClose = vi.fn();
		render(SyncModal, { props: { onClose } });

		const target = screen.getByRole('button', { name: 'Switch to Side' }) as HTMLButtonElement;
		await fireEvent.click(target);

		await waitFor(() => expect(screen.getByText('Switch blocked')).toBeTruthy());
		expect(onClose).not.toHaveBeenCalled();
	});

	it('moves the focus to the new step’s heading, which names it, whichever way it changes', async () => {
		vi.spyOn(profileCoordinator, 'createLocal').mockResolvedValue({ success: true });
		vi.spyOn(profileCoordinator, 'remove').mockResolvedValue({ success: true });
		render(SyncModal, { props: { onClose: vi.fn() } });
		const press = async (name: string | RegExp, heading: string | RegExp) => {
			const button = screen.getByRole('button', { name });
			button.focus();
			await fireEvent.click(button);
			await waitFor(() =>
				expect(document.activeElement).toBe(screen.getByRole('heading', { name: heading }))
			);
		};
		await press('+ New workspace', 'New workspace');
		await press(/Join a synced workspace/, 'Join synced workspace');
		await press('← Back', 'New workspace');
		await press('← Back to workspaces', 'Sync and workspaces');
		await press('+ New workspace', 'New workspace');
		await press(/Create workspace/, 'Sync and workspaces');
		await expand('Side');
		await press(/Delete from this device/, /Delete “Side”/);
		await press('Delete from this device', 'Sync and workspaces');
		await expand('Home');
		await press(/Sync this workspace/, 'Sync workspace');
	});

	it('gives the focus back to the row’s button when Escape closes the options it was in', async () => {
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Side');
		screen.getByRole('button', { name: 'Rename Side' }).focus();
		await fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
		expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Expand Side' }));
	});

	it('leaves an error behind with the step it belongs to', async () => {
		render(SyncModal, { props: { onClose: vi.fn() } });
		await fireEvent.click(screen.getByRole('button', { name: '+ New workspace' }));
		await fireEvent.click(screen.getByRole('button', { name: /Join a synced workspace/ }));
		await fireEvent.click(screen.getByRole('button', { name: 'Start connection' }));
		expect(screen.getByRole('alert').textContent).toBe('Enter the full one-time code');
		await fireEvent.click(screen.getByRole('button', { name: '← Back' }));
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('says a workspace keeps its notes when it starts to sync, whichever one is open', async () => {
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Home');
		await fireEvent.click(screen.getByRole('button', { name: /sync this workspace/i }));
		expect(screen.getByText(/The notes in this workspace stay here/)).toBeTruthy();
		expect(screen.queryByText(/starts empty/)).toBeNull();
	});

	it('releases the UI after an unexpected sync rejection', async () => {
		vi.spyOn(syncScheduler, 'request').mockRejectedValueOnce(new Error('relay failed'));
		render(SyncModal, { props: { onClose: vi.fn() } });

		const button = screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement;
		await fireEvent.click(button);

		await waitFor(() => expect(screen.getByText('relay failed')).toBeTruthy());
		expect(button.disabled).toBe(false);
		expect(button.textContent).toContain('Sync now');
	});

	it('confirms replacing cloud data before force resync', async () => {
		const force = vi.spyOn(profileCoordinator, 'forceResync').mockResolvedValue({ success: true });
		render(SyncModal, { props: { onClose: vi.fn() } });

		await expand('Main');
		await fireEvent.click(screen.getByRole('button', { name: /Replace the cloud copy/ }));

		expect(force).not.toHaveBeenCalled();
		await fireEvent.click(screen.getByRole('button', { name: 'Replace cloud copy' }));
		await waitFor(() => expect(force).toHaveBeenCalledWith(undefined, main.id));
		expect(screen.getByText('This device’s notes are now the latest cloud version.')).toBeTruthy();
	});

	it('starts sync only with a token from the isolated challenge frame, then resets it', async () => {
		vi.mocked(loadTurnstileNeed).mockResolvedValueOnce(CHECK);
		const create = vi.spyOn(profileCoordinator, 'startSync').mockResolvedValue({ success: false });
		const post = (
			frame: HTMLIFrameElement,
			token: string,
			origin = 'https://verify.scrapscache.com'
		) =>
			window.dispatchEvent(
				new MessageEvent('message', {
					origin,
					source: frame.contentWindow,
					data: { type: 'scrapscache-turnstile', token }
				})
			);
		syncStore.activateLocalWorkspace(TEST_WORKSPACE);
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Home');
		await fireEvent.click(screen.getByRole('button', { name: /sync this workspace/i }));
		const submit = screen.getByRole('button', { name: 'Start sync' }) as HTMLButtonElement;
		const frame = (await screen.findByTitle('Human verification')) as HTMLIFrameElement;

		// The widget is a frame on the challenge origin, never a script in this page.
		expect(frame.getAttribute('src')).toBe(
			`https://verify.scrapscache.com/turnstile?action=register&parent=${encodeURIComponent(location.origin)}`
		);
		expect(document.querySelector('script[src*="challenges.cloudflare.com"]')).toBeNull();
		expect(submit.disabled).toBe(true);

		// A token from any other origin is ignored.
		post(frame, 'forged', 'https://evil.example');
		await tick();
		expect(submit.disabled).toBe(true);

		post(frame, 'token-1');
		await tick();
		expect(submit.disabled).toBe(false);
		await fireEvent.click(submit);

		await waitFor(() => expect(create).toHaveBeenCalledWith('device-local', '', 'token-1'));
		// Single-use: the frame is replaced for a fresh challenge.
		await waitFor(() => expect(screen.getByTitle('Human verification')).not.toBe(frame));
		expect(submit.disabled).toBe(true);
	});

	it('keeps Start sync off until the server has said whether it wants a check', async () => {
		let answer: (need: TurnstileNeed) => void = () => {};
		vi.mocked(loadTurnstileNeed).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const create = vi.spyOn(profileCoordinator, 'startSync').mockResolvedValue({ success: false });
		syncStore.activateLocalWorkspace(TEST_WORKSPACE);
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Home');
		await fireEvent.click(screen.getByRole('button', { name: /sync this workspace/i }));
		const submit = screen.getByRole('button', { name: 'Start sync' }) as HTMLButtonElement;

		expect(submit.disabled).toBe(true);
		await fireEvent.click(submit);
		expect(create).not.toHaveBeenCalled();

		answer({ kind: 'none' });
		await waitFor(() => expect(submit.disabled).toBe(false));
		expect(screen.queryByTitle('Human verification')).toBeNull();
	});

	it('keeps Start sync off when the server could not be asked, and asks again on Try again', async () => {
		vi.mocked(loadTurnstileNeed)
			.mockResolvedValueOnce({ kind: 'unknown' })
			.mockResolvedValueOnce({ kind: 'none' });
		syncStore.activateLocalWorkspace(TEST_WORKSPACE);
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Home');
		await fireEvent.click(screen.getByRole('button', { name: /sync this workspace/i }));
		const submit = screen.getByRole('button', { name: 'Start sync' }) as HTMLButtonElement;

		await screen.findByText(/Could not reach the server/);
		expect(submit.disabled).toBe(true);

		await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		await waitFor(() => expect(submit.disabled).toBe(false));
		expect(screen.queryByText(/Could not reach the server/)).toBeNull();
	});

	it('says when the server’s check cannot open in the app, and keeps Start sync off', async () => {
		vi.mocked(loadTurnstileNeed).mockResolvedValueOnce({
			kind: 'unsupported',
			origin: 'https://verify.self-hosted.example'
		});
		syncStore.activateLocalWorkspace(TEST_WORKSPACE);
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Home');
		await fireEvent.click(screen.getByRole('button', { name: /sync this workspace/i }));

		await screen.findByText(/can’t open in the app/);
		expect((screen.getByRole('button', { name: 'Start sync' }) as HTMLButtonElement).disabled).toBe(
			true
		);
		expect(screen.queryByTitle('Human verification')).toBeNull();
	});

	it('replaces the cloud copy only with a token, after the server has answered', async () => {
		let answer: (need: TurnstileNeed) => void = () => {};
		vi.mocked(loadTurnstileNeed).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		const force = vi.spyOn(profileCoordinator, 'forceResync').mockResolvedValue({ success: true });
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Main');
		await fireEvent.click(screen.getByRole('button', { name: /Replace the cloud copy/ }));
		const confirm = screen.getByRole('button', { name: 'Replace cloud copy' }) as HTMLButtonElement;

		expect(confirm.disabled).toBe(true);
		answer(CHECK);
		const frame = (await screen.findByTitle('Human verification')) as HTMLIFrameElement;
		expect(confirm.disabled).toBe(true);

		tokenFrom(frame, 'token-2');
		await waitFor(() => expect(confirm.disabled).toBe(false));
		await fireEvent.click(confirm);
		await waitFor(() => expect(force).toHaveBeenCalledWith('token-2', main.id));
	});

	it('offers recovery for authentication failure and places joining under new workspace only', async () => {
		syncStore.issue = { kind: 'sign-in', message: 'Could not start sync authentication' };
		render(SyncModal, { props: { onClose: vi.fn() } });
		expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Replace the cloud copy' })).toBeTruthy();
		syncStore.activateLocalWorkspace(TEST_WORKSPACE);
		await tick();
		await expand('Home');
		await fireEvent.click(screen.getByRole('button', { name: /sync this workspace/i }));
		expect(screen.getByRole('button', { name: 'Start sync' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /join/i })).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: '← Back to workspaces' }));
		expect(screen.queryByRole('button', { name: 'Connect another device' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Join existing' })).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: '+ New workspace' }));
		expect(screen.getByRole('button', { name: /Join a synced workspace/ })).toBeTruthy();
	});

	it('shows syncing once on the button for a sync started from the modal', async () => {
		const manualSync = deferred<boolean>();
		vi.spyOn(syncScheduler, 'request').mockReturnValueOnce(manualSync.promise);
		render(SyncModal, { props: { onClose: vi.fn() } });

		await fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
		expect(screen.getByRole('button', { name: 'Syncing…' })).toBeTruthy();
		expect(screen.queryByText('Syncing…', { selector: 'p' })).toBeNull();

		manualSync.resolve(true);
		await waitFor(() => expect(screen.getByRole('button', { name: 'Sync now' })).toBeTruthy());
	});

	// A background sync waits on the relay, which a poor connection can stretch to
	// minutes, and an import can run as long. Nothing in the dialog waits for either:
	// a workspace change takes over from the sync, asking for a sync joins it, and
	// an import lands in its own workspace whatever is open by then.
	it('holds nothing while a store-owned sync or an import runs', async () => {
		render(SyncModal, { props: { onClose: vi.fn() } });
		const syncNow = screen.getByRole('button', { name: 'Sync now' }) as HTMLButtonElement;
		const target = screen.getByRole('button', { name: 'Switch to Side' }) as HTMLButtonElement;
		const close = screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement;

		showOpenWorkspaceSyncing(true);
		workspaceRewrites.importing = true;
		await tick();
		try {
			expect(syncNow.disabled).toBe(false);
			expect(syncNow.textContent).toContain('Sync now');
			expect(screen.queryByText('Syncing…')).toBeNull();
			expect(target.disabled).toBe(false);
			expect(close.disabled).toBe(false);
		} finally {
			showOpenWorkspaceSyncing(false);
			workspaceRewrites.importing = false;
		}
	});

	it('closes while a sync started from the modal still waits, in every way it closes', async () => {
		const sync = vi.spyOn(syncScheduler, 'request').mockReturnValue(new Promise(() => undefined));
		const leaveBy = [
			() => fireEvent.click(screen.getByRole('button', { name: 'Close' })),
			() => fireEvent.keyDown(window, { key: 'Escape' }),
			() => fireEvent.click(document.querySelector('[data-part="backdrop"]')!)
		];
		for (const leave of leaveBy) {
			const onClose = vi.fn();
			const { unmount } = render(SyncModal, { props: { onClose } });
			await fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
			expect(screen.getByRole('button', { name: 'Syncing…' })).toBeTruthy();
			await leave();
			expect(onClose).toHaveBeenCalledOnce();
			unmount();
		}
		expect(sync).toHaveBeenCalledTimes(leaveBy.length);
	});

	it('switches workspace while a sync started from the modal still waits', async () => {
		const onClose = vi.fn();
		vi.spyOn(syncScheduler, 'request').mockReturnValueOnce(new Promise(() => undefined));
		const switchTo = vi.spyOn(profileCoordinator, 'switchTo').mockResolvedValue({ success: true });
		render(SyncModal, { props: { onClose } });

		await fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
		expect(screen.getByRole('button', { name: 'Syncing…' })).toBeTruthy();
		const target = screen.getByRole('button', { name: 'Switch to Side' }) as HTMLButtonElement;
		expect(target.disabled).toBe(false);
		// Everything else in the row still waits for the sync the person asked for.
		expect(
			(screen.getByRole('button', { name: 'Export Side' }) as HTMLButtonElement).disabled
		).toBe(true);

		await fireEvent.click(target);
		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
		expect(switchTo).toHaveBeenCalledOnce();
	});

	it('unlinks the active workspace from its own row into a private workspace', async () => {
		const unlink = vi.spyOn(profileCoordinator, 'unlink').mockResolvedValue({ success: true });
		render(SyncModal, { props: { onClose: vi.fn() } });

		await expand('Main');
		await fireEvent.click(screen.getByRole('button', { name: 'Stop syncing Main on this device' }));
		expect(screen.getByRole('button', { name: 'Keep syncing Main' })).toBeTruthy();
		await fireEvent.click(
			screen.getByRole('button', { name: 'Yes, stop syncing Main on this device' })
		);

		await waitFor(() => expect(unlink).toHaveBeenCalledWith(main.id));
		expect(
			screen.getByText('Stopped syncing. Its notes stay on this device as a private workspace.')
		).toBeTruthy();
	});

	it('requires confirmation before deleting cloud data', async () => {
		const unlink = vi.spyOn(profileCoordinator, 'unlink').mockResolvedValue({ success: true });
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Main');
		await fireEvent.click(screen.getByRole('button', { name: /Remove from the cloud/ }));
		expect(unlink).not.toHaveBeenCalled();
		await fireEvent.click(screen.getByRole('button', { name: 'Remove from cloud' }));
		await waitFor(() => expect(unlink).toHaveBeenCalledWith(main.id, true));
	});

	it('expands inactive synced workspaces with the same manage actions', async () => {
		const force = vi.spyOn(profileCoordinator, 'forceResync').mockResolvedValue({ success: true });
		render(SyncModal, { props: { onClose: vi.fn() } });
		await expand('Side');
		const resync = screen.getByRole('button', { name: /Replace the cloud copy/ });
		const remove = screen.getByRole('button', { name: /Remove from the cloud/ });
		expect(screen.getAllByRole('button', { name: 'Rename Side' })).toHaveLength(1);
		expect(
			screen.getAllByRole('button', { name: 'Stop syncing Side on this device' })
		).toHaveLength(1);
		expect(resync).toBeTruthy();
		expect(remove).toBeTruthy();

		await fireEvent.click(resync);
		await fireEvent.click(screen.getByRole('button', { name: 'Replace cloud copy' }));
		await waitFor(() => expect(force).toHaveBeenCalledWith(undefined, side.id));
	});

	it.each([undefined, 'Could not sync the received profile'])(
		'shows pairing progress and settles after initial sync (%s)',
		async (syncError) => {
			const link: StartedDeviceLink = {
				id: 'receiving-link',
				expiresAt: Date.now() + 60_000,
				role: 'new',
				syncCode: 'ABCD1234EFGH5678',
				pake: { ephemeralSecret: 'secret', share: 'share' }
			};
			const poll = deferred<{
				success: boolean;
				linked: boolean;
				expired: boolean;
				receivedSyncKey: string;
			}>();
			const handover = deferred<{ outcome: 'linked'; error?: string }>();
			deviceLink.startDeviceLink.mockResolvedValue({ success: true, link });
			deviceLink.pollDeviceLink.mockReturnValue(poll.promise);
			const receive = vi
				.spyOn(profileCoordinator, 'receiveLinkedKey')
				.mockReturnValue(handover.promise);
			syncStore.activateLocalWorkspace(TEST_WORKSPACE);
			render(SyncModal, { props: { onClose: vi.fn() } });
			await fireEvent.click(screen.getByRole('button', { name: '+ New workspace' }));
			await fireEvent.click(screen.getByRole('button', { name: /Join a synced workspace/ }));
			await fireEvent.input(screen.getByPlaceholderText('XXXX-XXXX-XXXX-XXXX'), {
				target: { value: link.syncCode }
			});
			await fireEvent.click(screen.getByRole('button', { name: 'Start connection' }));
			// A background sync may start while the pairing poll is in flight.
			showOpenWorkspaceSyncing(true);
			poll.resolve({ success: true, linked: true, expired: false, receivedSyncKey: side.syncKey });
			await waitFor(() => expect(receive).toHaveBeenCalledWith(side.syncKey));
			expect(screen.getByText('Connected. Syncing workspace…')).toBeTruthy();
			expect(screen.queryByText('Expires in')).toBeNull();
			expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
			showOpenWorkspaceSyncing(false);
			handover.resolve({ outcome: 'linked', error: syncError });
			await waitFor(() => expect(screen.getByText(syncError ?? 'Paired and synced.')).toBeTruthy());
			expect(screen.queryByText('Connected. Syncing workspace…')).toBeNull();
		}
	);

	it('fills in a shared link code but joins only when the person starts the connection', async () => {
		const link: StartedDeviceLink = {
			id: 'shared-link',
			expiresAt: Date.now() + 60_000,
			role: 'new',
			syncCode: 'ABCD1234EFGH5678',
			pake: { ephemeralSecret: 'secret', share: 'share' }
		};
		const start = deviceLink.startDeviceLink.mockResolvedValue({ success: true, link });
		deviceLink.pollDeviceLink.mockReturnValue(new Promise(() => undefined));

		render(SyncModal, {
			props: { onClose: vi.fn(), initialPairingCode: 'ABCD-1234-EFGH-5678' }
		});

		// A link anyone can send must not join their account by itself.
		await waitFor(() =>
			expect((screen.getByPlaceholderText('XXXX-XXXX-XXXX-XXXX') as HTMLInputElement).value).toBe(
				'ABCD-1234-EFGH-5678'
			)
		);
		expect(screen.getByRole('status').textContent).toMatch(/another account/i);
		await tick();
		expect(start).not.toHaveBeenCalled();
		expect(screen.queryByText('Expires in')).toBeNull();

		await fireEvent.click(screen.getByRole('button', { name: 'Start connection' }));
		await waitFor(() => expect(screen.getByText('Expires in')).toBeTruthy());
		expect(start).toHaveBeenCalledWith(link.syncCode);
	});

	it('never overlaps pairing polls', async () => {
		vi.useFakeTimers();
		const link: StartedDeviceLink = {
			id: 'link-1',
			expiresAt: Date.now() + 60_000,
			role: 'existing',
			syncCode: 'ABCD1234EFGH5678',
			pake: { ephemeralSecret: 'secret', share: 'share' }
		};
		const firstPoll = deferred<{
			success: boolean;
			linked: boolean;
			expired: boolean;
		}>();
		deviceLink.startExistingDeviceLink.mockResolvedValue({ success: true, link });
		const poll = deviceLink.pollDeviceLink
			.mockImplementationOnce(() => firstPoll.promise)
			.mockResolvedValue({ success: true, linked: false, expired: false });
		render(SyncModal, { props: { onClose: vi.fn() } });

		const connect = screen.getByRole('button', { name: 'Connect another device' });
		// The phrase the pairing steps name is the one on screen.
		expect(connect.textContent?.trim()).toBe('Connect another device');
		await fireEvent.click(connect);
		await waitFor(() => expect(screen.getByAltText('Pair this device')).toBeTruthy());
		expect(screen.getByRole('button', { name: 'Copy pairing link' })).toBeTruthy();
		expect(poll).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(poll).toHaveBeenCalledTimes(1);

		firstPoll.resolve({ success: true, linked: false, expired: false });
		await Promise.resolve();
		await vi.advanceTimersByTimeAsync(1_500);
		expect(poll).toHaveBeenCalledTimes(2);
	});

	it('hands over the key of the workspace the link was started for, whichever is open by then', async () => {
		vi.useFakeTimers();
		const link: StartedDeviceLink = {
			id: 'link-1',
			expiresAt: Date.now() + 60_000,
			role: 'existing',
			syncCode: 'ABCD1234EFGH5678',
			pake: { ephemeralSecret: 'secret', share: 'share' }
		};
		deviceLink.startExistingDeviceLink.mockResolvedValue({ success: true, link });
		const poll = deviceLink.pollDeviceLink.mockResolvedValue({
			success: true,
			linked: false,
			expired: false
		});
		render(SyncModal, { props: { onClose: vi.fn() } });
		await fireEvent.click(screen.getByRole('button', { name: 'Connect another device' }));
		await waitFor(() => expect(poll).toHaveBeenCalledTimes(1));
		expect(poll.mock.calls[0][1]).toEqual(identityFromSyncKey(main.syncKey));

		// The window moves to another workspace while the other device is waited for.
		syncStore.activateProfile(side);
		await vi.advanceTimersByTimeAsync(1_500);

		expect(poll).toHaveBeenCalledTimes(2);
		expect(poll.mock.calls[1][1]).toEqual(identityFromSyncKey(main.syncKey));
	});

	it('copies the one-time code when it is pressed, and keeps the link button as it is', async () => {
		const link: StartedDeviceLink = {
			id: 'link-1',
			expiresAt: Date.now() + 60_000,
			role: 'existing',
			syncCode: 'HKB4RW7CY75S4VCY',
			pake: { ephemeralSecret: 'secret', share: 'share' }
		};
		deviceLink.startExistingDeviceLink.mockResolvedValue({ success: true, link });
		deviceLink.pollDeviceLink.mockResolvedValue({
			success: true,
			linked: false,
			expired: false
		});
		const writeText = vi.fn(async (_text: string) => undefined);
		vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
		try {
			render(SyncModal, { props: { onClose: vi.fn() } });
			await fireEvent.click(screen.getByRole('button', { name: 'Connect another device' }));
			const formatted = formatPairingCode(link.syncCode);
			const code = await screen.findByRole('button', {
				name: `Copy one-time pairing code ${formatted.replaceAll('-', ' ')}`
			});

			await fireEvent.click(code);

			await waitFor(() => expect(writeText).toHaveBeenCalledWith(formatted));
			await waitFor(() => expect(code.textContent).toContain('Copied'));
			expect(code.hasAttribute('data-copied')).toBe(true);
			expect(screen.getByRole('button', { name: 'Copy pairing link' }).textContent?.trim()).toBe(
				'Copy pairing link'
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
