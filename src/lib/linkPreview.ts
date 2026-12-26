import type { LinkPreview } from './model/types';

const HTTP_URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
/** Characters that can continue a URL a paste wrapped onto the next line. */
const URL_CONTINUATION = /^[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+$/;
/** A following line that is its own block, not the rest of a wrapped URL. */
const NEW_BLOCK = /^(?:#{1,6}\s|```|~~~|\s*(?:[-*+•]\s+)?\[[ xX]?\]\s|\s*[-*+•]\s+)/;

function continuesWrappedUrl(line: string, next: string): boolean {
	if (!next || /\s/.test(next) || NEW_BLOCK.test(next) || /^https?:\/\//i.test(next)) return false;
	if (!URL_CONTINUATION.test(next)) return false;
	const url = line.match(/https?:\/\/\S*$/i)?.[0];
	if (!url) return false;
	// A wrap breaks inside a query or a slug. A word after a finished URL, a path
	// after a slash, or a line of dashes or `_emphasis_` is a new line. An id or a token can
	// end in `_`, `-` or `=`, so a plain word after one of those is a new line as well.
	const urlPart = /[\d=&%/?-]/.test(next);
	return (
		(/[=_]$/.test(url) && urlPart) ||
		(/-$/.test(url) && (urlPart || /^[a-z]/.test(next))) ||
		(/[?&]$/.test(url) && next.includes('=')) ||
		/^[?&][^=]*=/.test(next)
	);
}

type Fence = { char: string; length: number };

/** An opening fence, including an info string. A line of only backticks inside the info is not one. */
function openingFence(line: string): Fence | null {
	const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
	if (!match) return null;
	const marker = match[2] ?? '';
	if (marker.startsWith('`') && (match[3] ?? '').includes('`')) return null;
	return { char: marker[0] ?? '', length: marker.length };
}

function closesFence(line: string, fence: Fence): boolean {
	const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
	if (!match) return false;
	const marker = match[1] ?? '';
	return marker[0] === fence.char && marker.length >= fence.length;
}

/**
 * Join a URL a paste wrapped across lines. The break is not a new paragraph:
 * `https://shop.example/item?` then `_id=…` is one address.
 */
export function joinWrappedHttpUrls(text: string): string {
	if (!/[\r\n]/.test(text) || !/https?:\/\//i.test(text)) return text;
	const normalized = text.replace(/\r\n?/g, '\n');
	const lines = normalized.split('\n');
	const joined: string[] = [];
	let fence: Fence | null = null;
	for (let index = 0; index < lines.length; index++) {
		let line = lines[index] ?? '';
		// A fenced snippet may wrap a command on purpose. Joining it would rewrite code.
		if (fence) {
			joined.push(line);
			if (closesFence(line, fence)) fence = null;
			continue;
		}
		const opened = openingFence(line);
		if (opened) {
			fence = opened;
			joined.push(line);
			continue;
		}
		while (index + 1 < lines.length && continuesWrappedUrl(line, lines[index + 1] ?? '')) {
			line += lines[++index] ?? '';
		}
		joined.push(line);
	}
	const result = joined.join('\n');
	// A note that only used CRLF, and had nothing to join, keeps its own breaks.
	return result === normalized ? text : result;
}

export type { LinkPreview };

export type LocalLinkCard = {
	url: string;
	hostname: string;
	/** Readable name read from the URL's shape; the hostname when the path says nothing. */
	title: string;
	/** Hostname and path without the scheme, for the secondary line. */
	address: string;
};

/** Punctuation and closing quotes that end the sentence around a URL, not the URL. */
const AFTER_URL = /[.,!?;:…“”‘’„»]+$/;

/** Follow the Markdown marks a line's next stretch of text opens and closes: `**` in `**see `. */
function followMarks(open: Set<string>, text: string): void {
	for (const match of text.matchAll(/[*_~]+/g)) {
		if (open.delete(match[0])) continue;
		// `snake_case` opens nothing.
		if (!/[\p{L}\p{N}]/u.test(text[match.index - 1] ?? '')) open.add(match[0]);
	}
}

/** The URL without the marks that close around it. Its own last `_` or `*` stays. */
function withoutClosingMarks(url: string, open: ReadonlySet<string>): string {
	const marks = /[*_~]+$/.exec(url)?.[0] ?? '';
	for (let length = marks.length; length > 0; length--) {
		const opening = [...marks.slice(-length)].reverse().join('');
		if (open.has(opening)) return url.slice(0, -length);
	}
	return url;
}

/**
 * The address without what the sentence and its Markdown put behind it. A bracket goes
 * only when the URL opened none: `Rust_(programming_language)` keeps its own.
 */
function cleanUrl(raw: string, open: ReadonlySet<string>): string {
	let url = raw;
	for (;;) {
		let next = withoutClosingMarks(url.replace(AFTER_URL, ''), open);
		if (next.endsWith(')') && next.split(')').length > next.split('(').length)
			next = next.slice(0, -1);
		if (next === url) return url;
		url = next;
	}
}

/** One spelling of an HTTP(S) address, fragment included: it can name a section or a note. */
export function normalizePreviewUrl(value: string): string | null {
	try {
		const url = new URL(value);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
		return url.href;
	} catch {
		return null;
	}
}

/** Returns unique HTTP(S) URLs in the order they appear in a note. */
export function extractHttpUrls(text: string): string[] {
	const urls: string[] = [];
	const seen = new Set<string>();

	const joined = joinWrappedHttpUrls(text);
	// The marks open where the text has been read to: a line of many links is read once.
	const open = new Set<string>();
	let read = 0;
	for (const match of joined.matchAll(HTTP_URL_RE)) {
		const between = joined.slice(read, match.index);
		const line = between.lastIndexOf('\n') + 1;
		if (line > 0) open.clear();
		followMarks(open, between.slice(line));
		const value = cleanUrl(match[0], open);
		read = match.index + value.length;
		const href = normalizePreviewUrl(value);
		if (!href || seen.has(href)) continue;
		seen.add(href);
		urls.push(href);
	}

	return urls;
}

function decodeSegment(segment: string): string {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
}

/** Turns a URL slug into words, or null when it looks like an ID rather than a name. */
function slugWords(segment: string): string | null {
	const words = decodeSegment(segment)
		.replace(/\.[a-z0-9]{1,5}$/i, '')
		.replace(/[-_+]+/g, ' ')
		.trim();
	// Too short to name anything ("p", "en"), or no letters at all.
	if (words.length < 3 || !/\p{L}/u.test(words)) return null;
	// Opaque IDs: long runs without spaces that mix letters and digits.
	if (!words.includes(' ') && /\d/.test(words) && words.length > 8) return null;
	if (/^(index|default|home)$/i.test(words)) return null;
	return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}

/** Best local guess at what a link points to, read from its path alone. */
function readableTitle(host: string, url: URL): string {
	const parts = url.pathname.split('/').filter(Boolean);
	for (const segment of parts.toReversed()) {
		const words = slugWords(segment);
		if (words) return words;
	}
	return host;
}

/** Build a deterministic card from the URL alone. This function never performs I/O. */
export function localLinkCard(value: string): LocalLinkCard | null {
	const normalized = normalizePreviewUrl(value);
	if (!normalized) return null;
	const parsed = new URL(normalized);
	const hostname = parsed.hostname.replace(/^www\./i, '');
	const pathAndQuery = `${parsed.pathname}${parsed.search}`;
	return {
		url: normalized,
		hostname,
		title: readableTitle(hostname, parsed),
		address: pathAndQuery === '/' ? hostname : `${hostname}${pathAndQuery}`
	};
}
