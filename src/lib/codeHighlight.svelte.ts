import type { CodeToken } from './markdown.js';
import { createCodeHighlighter } from './codeHighlight.js';

let grammarVersion = $state(0);

const highlighter = createCodeHighlighter({
	onGrammarLoaded() {
		grammarVersion += 1;
	}
});

export function codeHighlightVersion(): number {
	return grammarVersion;
}

export function highlightCodeBlock(code: string, language: string): CodeToken[][] {
	void grammarVersion;
	return highlighter.highlightCodeBlock(code, language);
}
