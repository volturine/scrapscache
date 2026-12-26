import { WORKSPACE_LOCK } from '#lib/webLock.js';
import { SYNC_LOCK } from '#lib/stores/syncScheduler.js';

/** The sync and workspace locks as the browser grants them: one holder at a time, in request order. */
export function serialLocks() {
	const chains = new Map<string, Promise<unknown>>();
	return {
		request: <T>(name: string, ...rest: unknown[]): Promise<T> => {
			const run = rest.at(-1) as () => Promise<T>;
			// Only the sync and workspace locks are under test; the others are theirs to take.
			if (name !== WORKSPACE_LOCK && !name.startsWith(SYNC_LOCK)) return run();
			const held = (chains.get(name) ?? Promise.resolve()).then(run);
			chains.set(
				name,
				held.catch(() => undefined)
			);
			return held;
		}
	};
}
