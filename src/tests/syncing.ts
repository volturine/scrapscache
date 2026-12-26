import type { SyncAccount } from '#lib/relayClient.js';
import { syncStore } from '#lib/stores/sync.svelte.js';
import { syncScheduler } from '#lib/stores/syncScheduler.js';
import { createSyncIdentity } from '#lib/syncPairing.js';
import { TEST_WORKSPACE } from './workspace';

/**
 * Show the open workspace as syncing or not, the way the scheduler does while its
 * lane is in flight, without a sync running.
 */
export function showOpenWorkspaceSyncing(on: boolean): void {
	const { flights } = syncScheduler as unknown as { flights: Map<string, Promise<boolean>> };
	if (on) flights.set(syncStore.activeId, new Promise(() => undefined));
	else flights.delete(syncStore.activeId);
}

/**
 * Make the test workspace a synced one, open in this window: named in the keyring
 * under a key of its own, or under `syncKey`, as on a device that syncs. Returns
 * its account.
 */
export function linkTestWorkspace(syncKey: string = createSyncIdentity().syncKey): SyncAccount {
	const profile = { id: TEST_WORKSPACE, name: 'Test workspace', syncKey, createdAt: 0 };
	syncStore.forgetSync();
	syncStore.profiles = [profile];
	syncStore.activateProfile(profile);
	if (!syncStore.account) throw new Error('The test workspace did not link');
	return syncStore.account;
}

/** Back to the private test workspace every test starts on. */
export function unlinkTestWorkspace(): void {
	syncStore.profiles = [];
	syncStore.activateLocalWorkspace(TEST_WORKSPACE);
	syncStore.forgetSync();
}
