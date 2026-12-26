import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';

const navigationMocks = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));

vi.mock('$app/navigation', () => navigationMocks);

vi.mock('#lib/editorContext.js', () => ({
	useEditorActions: () => ({ startNewNote: vi.fn(), closeNote: vi.fn() })
}));

const deviceLink = vi.hoisted(() => ({ startDeviceLink: vi.fn(), pollDeviceLink: vi.fn() }));
vi.mock('#lib/deviceLink.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('#lib/deviceLink.js')>()),
	...deviceLink
}));

import { relaySync, syncStore } from '#lib/stores/sync.svelte.js';
import type { StartedDeviceLink } from '#lib/deviceLink.js';
import { notesStore } from '#lib/stores/notes.svelte.js';
import { CAUGHT_UP_MS, syncScheduler } from '#lib/stores/syncScheduler.js';
import { syncSnapshot } from '#lib/syncRecords.js';
import {
	linkTestWorkspace,
	showOpenWorkspaceSyncing,
	unlinkTestWorkspace
} from '../../tests/syncing';
import { uiStore } from '#lib/stores/ui.svelte.js';
import Topbar from './Topbar.svelte';

// Topbar loads the sync dialog when it first opens. Loading it here keeps the
// first transform of the dialog and its QR libraries out of each test's waits.
beforeAll(() => import('./SyncModal.svelte'), 30_000);

afterEach(async () => {
	uiStore.syncOpen = false;
	history.replaceState({}, '', '/');
	syncStore.lastError = null;
	syncStore.usage = null;
	unlinkTestWorkspace();
	syncScheduler.onSyncStart = null;
	syncScheduler.onSyncEnd = null;
	showOpenWorkspaceSyncing(false);
	await syncScheduler.reset();
	vi.restoreAllMocks();
});

describe('Topbar sync status', () => {
	it('closes the settings menu when the sync dialog opens', async () => {
		render(Topbar);
		await fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
		await screen.findByRole('menu');

		// A press that opens a modal dialog lands below it, so the menu's own
		// outside-press handling skips it.
		const sync = screen.getByRole('button', { name: 'Sync settings' });
		await fireEvent.pointerDown(sync, { pointerType: 'mouse' });
		await fireEvent.pointerUp(sync, { pointerType: 'mouse' });
		await fireEvent.click(sync);
		await tick();

		await vi.waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
	});

	it('opens the sync dialog when another part of the app asks for it', async () => {
		render(Topbar);
		expect(screen.queryByRole('dialog')).toBeNull();

		uiStore.syncOpen = true;

		expect(await screen.findByRole('dialog')).toBeTruthy();
	});

	it('does not leave full-screen overlays over the app while dialogs are closed', () => {
		render(Topbar);
		const overlays = [...document.querySelectorAll('[role="presentation"]')].filter((el) =>
			el.className.includes('inset-0')
		);
		expect(overlays).toEqual([]);
	});

	it('consumes a pairing link when iOS resumes an already-open page', async () => {
		const link: StartedDeviceLink = {
			id: 'ios-resume-link',
			expiresAt: Date.now() + 60_000,
			role: 'new',
			syncCode: 'ABCD1234EFGH5678',
			pake: { ephemeralSecret: 'secret', share: 'share' }
		};
		const start = deviceLink.startDeviceLink.mockResolvedValue({ success: true, link });
		deviceLink.pollDeviceLink.mockReturnValue(new Promise(() => undefined));
		render(Topbar);

		location.hash = `pair=${link.syncCode}`;
		window.dispatchEvent(new PageTransitionEvent('pageshow'));

		// The code is filled in; joining the account waits for the person's own click.
		await vi.waitFor(() =>
			expect((screen.getByPlaceholderText('XXXX-XXXX-XXXX-XXXX') as HTMLInputElement).value).toBe(
				'ABCD-1234-EFGH-5678'
			)
		);
		expect(navigationMocks.goto).toHaveBeenCalledWith('/', {
			replace: true,
			reset: false
		});
		expect(start).not.toHaveBeenCalled();
		await fireEvent.click(screen.getByRole('button', { name: 'Start connection' }));
		await vi.waitFor(() => expect(start).toHaveBeenCalledWith(link.syncCode));
		expect(screen.getByText('Expires in')).toBeTruthy();
	});

	it('uses only the cloud color and accessible label to surface persistent sync attention', async () => {
		syncStore.usage = {
			ciphertextBytes: 700,
			envelopeCount: 1,
			storageBytes: 850,
			maxBytes: 1_000
		};
		const { container } = render(Topbar);
		const icon = container.querySelector('[data-scrapscache-sync-icon]');

		expect(screen.getByRole('button', { name: 'Sync settings, storage nearly full' })).toBeTruthy();
		expect(icon?.getAttribute('class')).toContain('c_scrapscache.warning');

		syncStore.lastError = 'Sync network error';
		await vi.waitFor(() =>
			expect(
				screen.getByRole('button', { name: 'Sync settings, sync needs attention' })
			).toBeTruthy()
		);
		expect(icon?.getAttribute('class')).toContain('c_scrapscache.danger');
	});

	it('spins the cloud for the full notes sync flight', async () => {
		const { container } = render(Topbar);
		const icon = container.querySelector('[data-scrapscache-sync-spinner]');

		showOpenWorkspaceSyncing(true);
		await tick();
		expect(icon?.classList.contains('scrapscache-sync-icon-active')).toBe(true);

		showOpenWorkspaceSyncing(false);
		await tick();
		expect(icon?.classList.contains('scrapscache-sync-icon-active')).toBe(false);
	});

	it('notifies sync indicator to spin during a catch-up and a sync request', async () => {
		const startSpy = vi.fn();
		const endSpy = vi.fn();
		syncScheduler.onSyncStart = startSpy;
		syncScheduler.onSyncEnd = endSpy;
		linkTestWorkspace();
		vi.spyOn(relaySync, 'sync').mockImplementation(async () => {
			expect(startSpy).toHaveBeenCalledOnce();
			return { success: true, snapshot: syncSnapshot() };
		});

		await syncScheduler.catchUp(syncStore.activeId, CAUGHT_UP_MS);
		expect(startSpy).toHaveBeenCalledOnce();
		expect(endSpy).toHaveBeenCalledOnce();

		startSpy.mockClear();
		endSpy.mockClear();

		await syncScheduler.request(syncStore.activeId);
		expect(startSpy).toHaveBeenCalledOnce();
		expect(endSpy).toHaveBeenCalledOnce();
	});
});
