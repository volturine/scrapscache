const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** An opening fence, including an info string. Backticks inside the info make it inline code. */
export function matchOpeningCodeFence(
	line: string
): { indent: number; marker: string; info: string } | null {
	const match = line.match(FENCE_OPEN_RE);
	if (!match || (match[2]?.startsWith('`') && match[3]?.includes('`'))) return null;
	return { indent: match[1]?.length ?? 0, marker: match[2] ?? '', info: match[3]?.trim() ?? '' };
}

export function isClosingCodeFence(line: string, opening: string): boolean {
	const match = line.match(FENCE_CLOSE_RE);
	return match?.[1]?.[0] === opening[0] && (match[1]?.length ?? 0) >= opening.length;
}
