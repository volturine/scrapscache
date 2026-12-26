/** Answers every media query by `matches`, until setup.ts resets it after the test. */
export function matchMediaWhen(matches: (query: string) => boolean) {
	// A new function each time: `layout` re-reads its query when matchMedia changes identity.
	window.matchMedia = (query: string) => ({
		matches: matches(query),
		media: query,
		onchange: null,
		addListener: () => {},
		removeListener: () => {},
		addEventListener: () => {},
		removeEventListener: () => {},
		dispatchEvent: () => false
	});
}
