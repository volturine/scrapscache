/** Text emoticons rewritten to an emoji when the user types a trailing space. */
const EMOTICON_EMOJI: Record<string, string> = {
	':)': '🙂',
	':-)': '🙂',
	':(': '😞',
	':-(': '😞',
	';)': '😉',
	';-)': '😉',
	':D': '😄',
	':d': '😄',
	':-D': '😄',
	':-d': '😄',
	':P': '😜',
	':p': '😜',
	':-P': '😜',
	':-p': '😜',
	':/': '😕',
	':-/': '😕',
	":'(": '😭',
	':|': '😐',
	':*': '😘',
	':o': '😮',
	':O': '😮',
	':-o': '😮',
	':-O': '😮',
	'<3': '❤️',
	'</3': '💔'
};

/**
 * The emoticon `text` ends with, if any, when it starts at a word boundary.
 * Returns the offset where the match starts and the emoji that replaces it.
 */
export function matchTrailingEmoticon(text: string): { start: number; emoji: string } | null {
	for (const [emoticon, emoji] of Object.entries(EMOTICON_EMOJI)) {
		if (!text.endsWith(emoticon)) continue;
		const start = text.length - emoticon.length;
		const before = start > 0 ? text[start - 1] : '';
		if (before && !/[\s([{]/.test(before)) continue;
		return { start, emoji };
	}
	return null;
}
