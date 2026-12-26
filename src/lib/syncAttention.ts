import type { SyncIssue } from '#lib/relaySync.js';
/**
 * What, if anything, this device's storage or sync needs from the user right now.
 * The cloud icon stays quiet; a banner above the feed speaks up only for these states, each with the
 * next step as a button. A server that could not be reached is not one of them:
 * the notes are saved on this device and the sync is tried again by itself.
 */
export const SyncAttentionKind = {
	DeviceRead: 'device-read',
	WorkspaceUnsaved: 'workspace-unsaved',
	DeviceSave: 'device-save',
	KeyRetired: 'key-retired',
	Error: 'error',
	StorageFull: 'storage-full',
	StorageNearlyFull: 'storage-nearly-full',
	Offline: 'offline'
} as const;
export type SyncAttentionKind = (typeof SyncAttentionKind)[keyof typeof SyncAttentionKind];

export type SyncAttentionTone = 'danger' | 'warning' | 'muted';

/** The one button on a banner: open Sync settings, try the sync again, or read the notes again. */
export type SyncAttentionAction = 'open-settings' | 'retry' | 'read-again';

export type SyncAttention = {
	kind: SyncAttentionKind;
	tone: SyncAttentionTone;
	title: string;
	body: string;
	action: SyncAttentionAction | null;
	actionLabel: string | null;
	/** A dismissed banner stays away while this key stays the same. */
	key: string;
	dismissible: boolean;
};

export type SyncAttentionInput = {
	/** The notes on this device could not be read, or a note could not be saved to it. */
	deviceReadFailed: boolean;
	deviceSaveFailed: boolean;
	/** The open workspace is on no list the next start reads: its notes could not be found again. */
	workspaceUnsaved: boolean;
	/** Whether the open workspace syncs at all; a private one has nothing to say about sync. */
	synced: boolean;
	keyRetired: boolean;
	/** What the last sync has to say, and what kind of thing it is. */
	issue: SyncIssue | null;
	usage: { storageBytes: number; maxBytes: number } | null;
	online: boolean;
	/** Time of the last sync, 0 when none. */
	lastSync: number;
	now: number;
};

/** Offline for a day without a sync is worth a word; a flaky hour is not. */
export const OFFLINE_ATTENTION_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Sync errors as people read them: a dead connection is not a stack of fetch jargon. */
export function friendlySyncError(raw: string | null | undefined, fallback: string): string {
	if (!raw) return fallback;
	// Chromium, Firefox and Safari each have their own words for a request that got no answer.
	if (/Failed to fetch|NetworkError|network error|Load failed/i.test(raw))
		return 'the server could not be reached';
	return raw;
}

/** "a day", "2 days": how long the device has gone without a sync. */
export function offlineFor(ms: number): string {
	const days = Math.max(1, Math.floor(ms / DAY_MS));
	return days === 1 ? 'a day' : `${days} days`;
}

/** Every state that needs attention right now, the most pressing first. */
export function syncAttentions(input: SyncAttentionInput): SyncAttention[] {
	const all: SyncAttention[] = [];
	if (input.deviceReadFailed) {
		all.push({
			kind: SyncAttentionKind.DeviceRead,
			tone: 'danger',
			title: 'Your notes could not be read on this device.',
			body: 'What you see may not be everything.',
			action: 'read-again',
			actionLabel: 'Try again',
			key: SyncAttentionKind.DeviceRead,
			dismissible: false
		});
	}
	if (input.workspaceUnsaved) {
		all.push({
			kind: SyncAttentionKind.WorkspaceUnsaved,
			tone: 'danger',
			title: 'This workspace could not be saved on this device.',
			body: 'Its notes are lost when you close this window. Export a backup before you do.',
			action: null,
			actionLabel: null,
			key: SyncAttentionKind.WorkspaceUnsaved,
			dismissible: false
		});
	}
	if (input.deviceSaveFailed) {
		all.push({
			kind: SyncAttentionKind.DeviceSave,
			tone: 'danger',
			title: 'Your last changes could not be saved on this device.',
			body: 'Retrying… Keep this window open, and free up space if the device is full.',
			action: null,
			actionLabel: null,
			key: SyncAttentionKind.DeviceSave,
			dismissible: false
		});
	}
	if (!input.synced) return all;
	if (input.keyRetired) {
		all.push({
			kind: SyncAttentionKind.KeyRetired,
			tone: 'danger',
			title: 'This workspace can no longer sync.',
			body: 'Its key was deleted from the cloud. A new key keeps your notes here.',
			action: 'open-settings',
			actionLabel: 'Create new key',
			key: SyncAttentionKind.KeyRetired,
			dismissible: false
		});
	}
	// A relay that was not reached is tried again by itself and nothing is asked of
	// the user, so it is not worth a banner.
	if (input.issue && input.issue.kind !== 'unreachable') {
		// A sync that went through but has something to say reads as written.
		const warning = input.issue.kind === 'warning';
		const { message } = input.issue;
		const reason = friendlySyncError(message, 'something went wrong');
		all.push({
			kind: SyncAttentionKind.Error,
			tone: warning ? 'warning' : 'danger',
			title: warning ? message : `Sync stopped: ${reason.replace(/\.$/, '')}.`,
			body: warning ? '' : 'Your notes are safe on this device.',
			action: 'retry',
			actionLabel: 'Retry',
			key: `${SyncAttentionKind.Error}:${message}`,
			dismissible: true
		});
	}
	const ratio =
		input.usage && input.usage.maxBytes > 0 ? input.usage.storageBytes / input.usage.maxBytes : 0;
	if (ratio >= 1) {
		all.push({
			kind: SyncAttentionKind.StorageFull,
			tone: 'danger',
			title: 'Cloud storage is full.',
			body: 'New changes stop syncing until there is room.',
			action: 'open-settings',
			actionLabel: 'Open workspaces',
			key: SyncAttentionKind.StorageFull,
			dismissible: false
		});
	} else if (ratio >= 0.8) {
		all.push({
			kind: SyncAttentionKind.StorageNearlyFull,
			tone: 'warning',
			title: `Cloud storage is ${Math.floor(ratio * 100)}% full.`,
			body: 'At 100%, new changes stop syncing.',
			action: 'open-settings',
			actionLabel: 'Open workspaces',
			key: SyncAttentionKind.StorageNearlyFull,
			dismissible: true
		});
	}
	if (!input.online && input.lastSync > 0 && input.now - input.lastSync >= OFFLINE_ATTENTION_MS) {
		all.push({
			kind: SyncAttentionKind.Offline,
			tone: 'muted',
			title: `Offline for ${offlineFor(input.now - input.lastSync)}.`,
			body: 'Your notes are safe here and will sync when you are back online.',
			action: null,
			actionLabel: null,
			key: SyncAttentionKind.Offline,
			dismissible: true
		});
	}
	return all;
}

/** The one state to show when nothing has been dismissed. */
export function resolveSyncAttention(input: SyncAttentionInput): SyncAttention | null {
	return syncAttentions(input)[0] ?? null;
}
