import type { DurableObjectStateLike } from '../src/oauthState.js';

export class MemoryState implements DurableObjectStateLike {
	private readonly entries = new Map<string, unknown>();

	readonly storage = {
		get: async <T>(key: string) => this.entries.get(key) as T | undefined,
		list: async <T>(options: { prefix: string; limit: number }) =>
			new Map(
				[...this.entries.entries()]
					.filter(([key]) => key.startsWith(options.prefix))
					.slice(0, options.limit) as [string, T][]
			),
		put: async <T>(key: string, value: T) => {
			this.entries.set(key, value);
		},
		delete: async (key: string) => this.entries.delete(key)
	};

	blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T> {
		return callback();
	}
}
