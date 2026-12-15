import { afterEach, describe, expect, it } from 'vitest';
import { layout, layoutOf, type Layout } from './layout.svelte.js';
import { publishSideColumn, type SideColumn } from './sideColumn.svelte.js';

const originalMatchMedia = window.matchMedia;

function stubNarrow(initial: boolean) {
	let matches = initial;
	const listeners = new Set<() => void>();
	const list = {
		get matches() {
			return matches;
		},
		media: '(max-width: 767px)',
		onchange: null,
		addEventListener: (_event: string, listener: EventListenerOrEventListenerObject) => {
			if (typeof listener === 'function') listeners.add(() => listener(new Event('change')));
		},
		removeEventListener: () => {
			listeners.clear();
		},
		addListener: () => {},
		removeListener: () => {},
		dispatchEvent: () => false
	} as unknown as MediaQueryList;

	window.matchMedia = (query: string) =>
		query === '(max-width: 767px)' ? list : originalMatchMedia(query);

	return {
		setMatches(next: boolean) {
			matches = next;
			for (const listener of listeners) listener();
		}
	};
}

afterEach(() => {
	window.matchMedia = originalMatchMedia;
	publishSideColumn(null);
});

describe('layoutOf', () => {
	const cases: Array<[narrow: boolean, column: SideColumn, expected: Layout]> = [
		[true, null, 'phone'],
		[false, null, 'wide'],
		[true, 'left', 'duoFolded'],
		[true, 'right', 'duoFolded'],
		[false, 'left', 'duoOpen'],
		[false, 'right', 'duoOpen']
	];

	for (const [narrow, column, expected] of cases) {
		it(`resolves narrow=${narrow}, column=${String(column)} to ${expected}`, () => {
			expect(layoutOf(narrow, column)).toBe(expected);
		});
	}
});

describe('layout getters', () => {
	it('reflect matchMedia stubs and sideColumn changes lazily', () => {
		const mq = stubNarrow(false);
		expect(layout.kind).toBe('wide');
		expect(layout.narrow).toBe(false);
		expect(layout.navigation).toBe('sidebar');

		publishSideColumn('right');
		expect(layout.kind).toBe('duoOpen');
		expect(layout.narrow).toBe(false);
		expect(layout.navigation).toBe('rail');

		mq.setMatches(true);
		expect(layout.kind).toBe('duoFolded');
		expect(layout.narrow).toBe(true);
		expect(layout.navigation).toBe('rail');

		publishSideColumn(null);
		expect(layout.kind).toBe('phone');
		expect(layout.narrow).toBe(true);
		expect(layout.navigation).toBe('tabBar');
	});

	it('picks up a new window.matchMedia stub across test boundaries', () => {
		stubNarrow(true);
		expect(layout.kind).toBe('phone');

		stubNarrow(false);
		expect(layout.kind).toBe('wide');
	});
});
