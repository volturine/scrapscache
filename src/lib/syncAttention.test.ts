import { describe, expect, it } from 'vitest';
import {
	friendlySyncError,
	OFFLINE_ATTENTION_MS,
	resolveSyncAttention,
	syncAttentions,
	SyncAttentionKind,
	type SyncAttentionInput
} from './syncAttention';

const DAY = 24 * 60 * 60 * 1000;
const quiet: SyncAttentionInput = {
	deviceReadFailed: false,
	workspaceUnsaved: false,
	deviceSaveFailed: false,
	synced: true,
	keyRetired: false,
	issue: null,
	usage: { storageBytes: 10, maxBytes: 100 },
	online: true,
	lastSync: 1_000_000,
	now: 1_000_000 + 60_000
};

const stopped = (message: string) => ({ kind: 'stopped' as const, message });
const notReached = { kind: 'unreachable' as const, message: 'Sync network error' };

describe('resolveSyncAttention', () => {
	// The notes are saved here and the sync is tried again by itself: nothing to do.
	it('says nothing when the server could only not be reached', () => {
		expect(resolveSyncAttention({ ...quiet, issue: notReached })).toBeNull();
		// What does need the user still speaks up beside it.
		expect(
			syncAttentions({
				...quiet,
				issue: notReached,
				usage: { storageBytes: 100, maxBytes: 100 }
			}).map((attention) => attention.kind)
		).toEqual([SyncAttentionKind.StorageFull]);
	});

	it('speaks of this device before sync, and for a private workspace too', () => {
		const input = { ...quiet, deviceSaveFailed: true, issue: stopped('No') };
		expect(syncAttentions(input).map((attention) => attention.kind)).toEqual([
			SyncAttentionKind.DeviceSave,
			SyncAttentionKind.Error
		]);
		expect(resolveSyncAttention({ ...input, synced: false, deviceReadFailed: true })?.kind).toBe(
			SyncAttentionKind.DeviceRead
		);
	});

	it('warns that a workspace the keyring could not take is lost with the window', () => {
		const attention = resolveSyncAttention({ ...quiet, synced: false, workspaceUnsaved: true });
		expect(attention?.kind).toBe(SyncAttentionKind.WorkspaceUnsaved);
		expect(attention?.dismissible).toBe(false);
	});

	it('says nothing while sync is quiet, and nothing at all for a private workspace', () => {
		expect(resolveSyncAttention(quiet)).toBeNull();
		expect(
			resolveSyncAttention({
				...quiet,
				synced: false,
				issue: stopped('Failed to fetch'),
				keyRetired: true
			})
		).toBeNull();
	});

	it('asks for a new key when the workspace key was retired, with no way to dismiss', () => {
		const attention = resolveSyncAttention({ ...quiet, keyRetired: true });
		expect(attention).toMatchObject({
			kind: SyncAttentionKind.KeyRetired,
			tone: 'danger',
			action: 'open-settings',
			actionLabel: 'Create new key',
			dismissible: false
		});
	});

	it('offers a retry for a sync error, in plain words for a dead connection', () => {
		const attention = resolveSyncAttention({
			...quiet,
			issue: stopped('TypeError: Failed to fetch')
		});
		expect(attention).toMatchObject({
			kind: SyncAttentionKind.Error,
			tone: 'danger',
			title: 'Sync stopped: the server could not be reached.',
			body: 'Your notes are safe on this device.',
			action: 'retry',
			dismissible: true
		});
	});

	it('shows what a sync that went through still has to say, as written', () => {
		// These are set on the success path, so the sync did not stop. Their kind says so,
		// not their wording: the same words from a sync that stopped read as an error.
		expect(
			resolveSyncAttention({ ...quiet, issue: stopped('Skipped 2 unreadable sync records') })?.tone
		).toBe('danger');
		for (const message of [
			'Skipped 2 unreadable sync records',
			'Sync incomplete: account storage quota prevented some uploads',
			'Synced, but some photos could not be prepared for upload. They will retry on the next sync.'
		]) {
			expect(resolveSyncAttention({ ...quiet, issue: { kind: 'warning', message } })).toMatchObject(
				{
					kind: SyncAttentionKind.Error,
					tone: 'warning',
					title: message,
					body: '',
					action: 'retry'
				}
			);
		}
		expect(
			resolveSyncAttention({ ...quiet, issue: stopped('Encrypted sync failed: bad key') })
		).toMatchObject({
			tone: 'danger',
			title: 'Sync stopped: Encrypted sync failed: bad key.'
		});
	});

	it('warns from 80% of cloud storage and insists at 100%', () => {
		expect(
			resolveSyncAttention({ ...quiet, usage: { storageBytes: 79, maxBytes: 100 } })
		).toBeNull();
		expect(
			resolveSyncAttention({ ...quiet, usage: { storageBytes: 85, maxBytes: 100 } })
		).toMatchObject({
			kind: SyncAttentionKind.StorageNearlyFull,
			tone: 'warning',
			title: 'Cloud storage is 85% full.',
			actionLabel: 'Open workspaces',
			dismissible: true
		});
		expect(
			resolveSyncAttention({ ...quiet, usage: { storageBytes: 100, maxBytes: 100 } })
		).toMatchObject({ kind: SyncAttentionKind.StorageFull, tone: 'danger', dismissible: false });
	});

	it('mentions being offline only after a day without a sync', () => {
		const offline = { ...quiet, online: false };
		expect(resolveSyncAttention(offline)).toBeNull();
		expect(
			resolveSyncAttention({ ...offline, now: offline.lastSync + OFFLINE_ATTENTION_MS })
		).toMatchObject({
			kind: SyncAttentionKind.Offline,
			tone: 'muted',
			title: 'Offline for a day.'
		});
		expect(resolveSyncAttention({ ...offline, now: offline.lastSync + 2.5 * DAY })?.title).toBe(
			'Offline for 2 days.'
		);
		// A workspace that never synced has no last sync to count from.
		expect(resolveSyncAttention({ ...offline, lastSync: 0, now: 5 * DAY })).toBeNull();
	});

	it('ranks what needs attention most: key, then error, then storage, then offline', () => {
		const everything: SyncAttentionInput = {
			...quiet,
			keyRetired: true,
			issue: stopped('Failed to fetch'),
			usage: { storageBytes: 100, maxBytes: 100 },
			online: false,
			now: quiet.lastSync + 3 * DAY
		};
		expect(resolveSyncAttention(everything)?.kind).toBe(SyncAttentionKind.KeyRetired);
		expect(resolveSyncAttention({ ...everything, keyRetired: false })?.kind).toBe(
			SyncAttentionKind.Error
		);
		expect(resolveSyncAttention({ ...everything, keyRetired: false, issue: null })?.kind).toBe(
			SyncAttentionKind.StorageFull
		);
		// Every active state is reported, so a dismissed one can be told from a cleared one.
		expect(syncAttentions(everything).map((attention) => attention.kind)).toEqual([
			SyncAttentionKind.KeyRetired,
			SyncAttentionKind.Error,
			SyncAttentionKind.StorageFull,
			SyncAttentionKind.Offline
		]);
	});

	it('keeps other error wording as it is', () => {
		expect(friendlySyncError('NetworkError when attempting to fetch resource.', 'x')).toBe(
			'the server could not be reached'
		);
		expect(friendlySyncError('Load failed', 'x')).toBe('the server could not be reached');
		expect(friendlySyncError('Sync network error', 'x')).toBe('the server could not be reached');
		expect(friendlySyncError('Quota exceeded', 'x')).toBe('Quota exceeded');
		expect(friendlySyncError(null, 'fallback')).toBe('fallback');
	});
});
