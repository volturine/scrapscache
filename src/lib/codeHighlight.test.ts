import hljsCore from 'highlight.js/lib/core';
import bashLang from 'highlight.js/lib/languages/bash';
import javascriptLang from 'highlight.js/lib/languages/javascript';
import pythonLang from 'highlight.js/lib/languages/python';
import shellLang from 'highlight.js/lib/languages/shell';
import xmlLang from 'highlight.js/lib/languages/xml';
import { describe, expect, it, vi } from 'vitest';
import {
	createCodeHighlighter,
	MAX_HIGHLIGHT_CHARS,
	MAX_HIGHLIGHT_LINES,
	resolveCodeLanguage,
	tokensFromHighlightHtml,
	type CodeLanguageId,
	type HighlighterCore
} from './codeHighlight.js';

function createRealCore(): HighlighterCore {
	// highlight.js/lib/core exports a singleton with newInstance() for isolated tests.
	return (hljsCore as unknown as { newInstance: () => HighlighterCore }).newInstance();
}

describe('resolveCodeLanguage', () => {
	it('resolves all supported languages and aliases case-insensitively', () => {
		const cases: [string, CodeLanguageId][] = [
			['bash', 'bash'],
			['SH', 'bash'],
			['shell', 'bash'],
			['zsh', 'bash'],
			['console', 'shell'],
			['ShellSession', 'shell'],
			['c', 'c'],
			['h', 'c'],
			['cpp', 'cpp'],
			['C++', 'cpp'],
			['cc', 'cpp'],
			['hpp', 'cpp'],
			['csharp', 'csharp'],
			['cs', 'csharp'],
			['C#', 'csharp'],
			['css', 'css'],
			['scss', 'scss'],
			['diff', 'diff'],
			['patch', 'diff'],
			['dockerfile', 'dockerfile'],
			['Docker', 'dockerfile'],
			['go', 'go'],
			['golang', 'go'],
			['graphql', 'graphql'],
			['gql', 'graphql'],
			['ini', 'ini'],
			['TOML', 'ini'],
			['java', 'java'],
			['javascript', 'javascript'],
			['js', 'javascript'],
			['JSX', 'javascript'],
			['mjs', 'javascript'],
			['cjs', 'javascript'],
			['json', 'json'],
			['jsonc', 'json'],
			['json5', 'json'],
			['kotlin', 'kotlin'],
			['kt', 'kotlin'],
			['lua', 'lua'],
			['makefile', 'makefile'],
			['make', 'makefile'],
			['mk', 'makefile'],
			['markdown', 'markdown'],
			['md', 'markdown'],
			['php', 'php'],
			['Python', 'python'],
			['py', 'python'],
			['ruby', 'ruby'],
			['rb', 'ruby'],
			['rust', 'rust'],
			['rs', 'rust'],
			['SQL', 'sql'],
			['swift', 'swift'],
			['TypeScript', 'typescript'],
			['TS', 'typescript'],
			['tsx', 'typescript'],
			['mts', 'typescript'],
			['cts', 'typescript'],
			['xml', 'xml'],
			['HTML', 'xml'],
			['svg', 'xml'],
			['svelte', 'xml'],
			['vue', 'xml'],
			['yaml', 'yaml'],
			['YML', 'yaml']
		];

		for (const [input, expected] of cases) {
			expect(resolveCodeLanguage(input), input).toBe(expected);
		}
	});

	it('uses only the first word of fence info', () => {
		expect(resolveCodeLanguage('ts title="x"')).toBe('typescript');
		expect(resolveCodeLanguage('  Python linenums=1  ')).toBe('python');
	});

	it('returns null for empty, plain, unknown, and prototype names', () => {
		for (const input of ['', '   ', 'text', 'plain', 'unknown', 'toString', 'constructor']) {
			expect(resolveCodeLanguage(input), input).toBeNull();
		}
	});
});

describe('tokensFromHighlightHtml', () => {
	it('maps every documented highlight.js scope to the decided token kind', () => {
		const expected: [string, string][] = [
			['keyword', 'keyword'],
			['literal', 'keyword'],
			['meta', 'keyword'],
			['tag', 'keyword'],
			['name', 'keyword'],
			['selector-tag', 'keyword'],
			['string', 'string'],
			['regexp', 'string'],
			['char', 'string'],
			['symbol', 'string'],
			['deletion', 'string'],
			['number', 'number'],
			['comment', 'comment'],
			['quote', 'comment'],
			['doctag', 'comment'],
			['title', 'title'],
			['section', 'title'],
			['selector-class', 'title'],
			['selector-id', 'title'],
			['addition', 'title'],
			['type', 'type'],
			['built_in', 'type'],
			['variable', 'type'],
			['attr', 'type'],
			['attribute', 'type'],
			['template-variable', 'type'],
			['selector-attr', 'type'],
			['selector-pseudo', 'type']
		];

		for (const [scope, kind] of expected) {
			expect(tokensFromHighlightHtml(`<span class="hljs-${scope}">x</span>`, false), scope).toEqual(
				[[{ kind, text: 'x' }]]
			);
		}
	});

	it('uses the first class token for tiered scopes and leaves unmapped scopes plain at root', () => {
		expect(
			tokensFromHighlightHtml(
				'<span class="hljs-title function_">pls</span>(<span class="hljs-params">x</span>)<span class="hljs-punctuation">:</span>',
				false
			)
		).toEqual([
			[
				{ kind: 'title', text: 'pls' },
				{ kind: 'plain', text: '(x):' }
			]
		]);
		expect(
			tokensFromHighlightHtml(
				'<span class="language-xml"><span class="hljs-unknown">a</span></span>',
				false
			)
		).toEqual([[{ kind: 'plain', text: 'a' }]]);
	});

	it('applies innermost-wins and parent-inheritance nesting rules', () => {
		// $HOME inside a shell string is type; surrounding quotes/text stay string.
		expect(
			tokensFromHighlightHtml(
				'<span class="hljs-string">&quot;hi <span class="hljs-variable">$HOME</span>!&quot;</span>',
				false
			)
		).toEqual([
			[
				{ kind: 'string', text: '"hi ' },
				{ kind: 'type', text: '$HOME' },
				{ kind: 'string', text: '!"' }
			]
		]);

		// subst has no kind of its own and inherits string from the template literal; inner number overrides.
		expect(
			tokensFromHighlightHtml(
				'<span class="hljs-string">`a <span class="hljs-subst">${foo(<span class="hljs-number">1</span>)}</span>`</span>',
				false
			)
		).toEqual([
			[
				{ kind: 'string', text: '`a ${foo(' },
				{ kind: 'number', text: '1' },
				{ kind: 'string', text: ')}`' }
			]
		]);
	});

	it('decodes entities in one pass without double-decoding literal HTML or entities', () => {
		const html = '&lt;span class=&quot;hljs-keyword&quot;&gt;&amp;amp; &#x27;ok&#x27;&lt;/span&gt;';
		expect(tokensFromHighlightHtml(html, false)).toEqual([
			[{ kind: 'plain', text: `<span class="hljs-keyword">&amp; 'ok'</span>` }]
		]);
	});

	it('splits multi-line spans across lines and represents empty lines as empty arrays', () => {
		expect(
			tokensFromHighlightHtml(
				'<span class="hljs-comment">/* line 1\n\n * line 3 */</span>\n',
				false
			)
		).toEqual([
			[{ kind: 'comment', text: '/* line 1' }],
			[],
			[{ kind: 'comment', text: ' * line 3 */' }],
			[]
		]);
		expect(tokensFromHighlightHtml('', false)).toEqual([[]]);
		expect(tokensFromHighlightHtml('\n\n', false)).toEqual([[], [], []]);
	});

	it('merges adjacent tokens of the same kind', () => {
		expect(
			tokensFromHighlightHtml(
				'<span class="hljs-keyword">a</span><span class="hljs-literal">b</span>',
				false
			)
		).toEqual([[{ kind: 'keyword', text: 'ab' }]]);
	});

	it('splits --flags out of plain tokens only when shellFlags is enabled', () => {
		const html =
			'wrangler d1 --remote <span class="hljs-string">&quot;--kept&quot;</span> <span class="hljs-comment"># --ignored</span>';
		expect(tokensFromHighlightHtml(html, true)).toEqual([
			[
				{ kind: 'plain', text: 'wrangler d1 ' },
				{ kind: 'flag', text: '--remote' },
				{ kind: 'plain', text: ' ' },
				{ kind: 'string', text: '"--kept"' },
				{ kind: 'plain', text: ' ' },
				{ kind: 'comment', text: '# --ignored' }
			]
		]);
		expect(tokensFromHighlightHtml(html, false)).toEqual([
			[
				{ kind: 'plain', text: 'wrangler d1 --remote ' },
				{ kind: 'string', text: '"--kept"' },
				{ kind: 'plain', text: ' ' },
				{ kind: 'comment', text: '# --ignored' }
			]
		]);
	});
});

describe('createCodeHighlighter', () => {
	it('falls back without loading for unsupported or empty languages', () => {
		const loadCore = vi.fn(async () => createRealCore());
		const loadGrammar = vi.fn(async () => pythonLang);
		const highlighter = createCodeHighlighter({ loadCore, loadGrammar });

		expect(highlighter.highlightCodeBlock('def pls():\n    # note', '')).toEqual([
			[{ kind: 'plain', text: 'def pls():' }],
			[
				{ kind: 'plain', text: '    ' },
				{ kind: 'comment', text: '# note' }
			]
		]);
		expect(highlighter.highlightCodeBlock('def pls():', 'plain')).toEqual([
			[{ kind: 'plain', text: 'def pls():' }]
		]);
		expect(loadCore).not.toHaveBeenCalled();
		expect(loadGrammar).not.toHaveBeenCalled();
	});

	it('enforces character and line size caps with fallback and without loading', () => {
		const loadCore = vi.fn(async () => createRealCore());
		const loadGrammar = vi.fn(async () => pythonLang);
		const highlighter = createCodeHighlighter({ loadCore, loadGrammar });

		const tooManyChars = 'x'.repeat(MAX_HIGHLIGHT_CHARS + 1);
		const charResult = highlighter.highlightCodeBlock(tooManyChars, 'python');
		expect(charResult).toHaveLength(1);
		expect(charResult[0]).toEqual([{ kind: 'plain', text: tooManyChars }]);

		const tooManyLines = Array.from({ length: MAX_HIGHLIGHT_LINES + 1 }, () => 'x').join('\n');
		const lineResult = highlighter.highlightCodeBlock(tooManyLines, 'python');
		expect(lineResult).toHaveLength(MAX_HIGHLIGHT_LINES + 1);

		expect(loadCore).not.toHaveBeenCalled();
		expect(loadGrammar).not.toHaveBeenCalled();
	});

	it('loads core and each grammar once across concurrent calls, then highlights synchronously', async () => {
		let resolvePython!: (fn: typeof pythonLang) => void;
		const pythonPromise = new Promise<typeof pythonLang>((resolve) => {
			resolvePython = resolve;
		});
		const loadCore = vi.fn(async () => createRealCore());
		const loadGrammar = vi.fn(async (id: CodeLanguageId) => {
			if (id === 'python') return pythonPromise;
			if (id === 'javascript') return javascriptLang;
			throw new Error(`unexpected ${id}`);
		});
		const onGrammarLoaded = vi.fn();

		const highlighter = createCodeHighlighter({ loadCore, loadGrammar, onGrammarLoaded });
		const source = 'def pls():\n    return 1';

		// First two calls (e.g. two blocks on one screen) share one load and return fallback.
		const first = highlighter.highlightCodeBlock(source, 'python');
		const second = highlighter.highlightCodeBlock(source, 'PY');
		expect(first).toEqual([
			[{ kind: 'plain', text: 'def pls():' }],
			[{ kind: 'plain', text: '    return 1' }]
		]);
		expect(second).toEqual(first);
		expect(loadCore).toHaveBeenCalledTimes(1);
		expect(loadGrammar).toHaveBeenCalledTimes(1);
		expect(onGrammarLoaded).not.toHaveBeenCalled();

		resolvePython(pythonLang);
		await vi.waitFor(() => expect(onGrammarLoaded).toHaveBeenCalledWith('python'));
		expect(onGrammarLoaded).toHaveBeenCalledTimes(1);

		const highlighted = highlighter.highlightCodeBlock(source, 'python');
		expect(highlighted).toEqual([
			[
				{ kind: 'keyword', text: 'def' },
				{ kind: 'plain', text: ' ' },
				{ kind: 'title', text: 'pls' },
				{ kind: 'plain', text: '():' }
			],
			[
				{ kind: 'plain', text: '    ' },
				{ kind: 'keyword', text: 'return' },
				{ kind: 'plain', text: ' ' },
				{ kind: 'number', text: '1' }
			]
		]);

		// Cache hit returns the same array reference without re-running highlight.
		expect(highlighter.highlightCodeBlock(source, 'python')).toBe(highlighted);

		// Loading a second language reuses the already-loaded core.
		highlighter.highlightCodeBlock('const n = 2;', 'js');
		await vi.waitFor(() => expect(onGrammarLoaded).toHaveBeenCalledWith('javascript'));
		expect(loadCore).toHaveBeenCalledTimes(1);
	});

	it('does not retry a failed grammar load in a loop and keeps fallback colouring', async () => {
		const loadCore = vi.fn(async () => createRealCore());
		const loadGrammar = vi.fn(async () => {
			throw new Error('chunk unavailable');
		});
		const onGrammarLoaded = vi.fn();
		const highlighter = createCodeHighlighter({ loadCore, loadGrammar, onGrammarLoaded });

		highlighter.highlightCodeBlock('def a(): pass', 'python');
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();

		// Subsequent calls stay on fallback and never kick off another load.
		const afterFail = highlighter.highlightCodeBlock('def a(): pass', 'python');
		expect(afterFail).toEqual([[{ kind: 'plain', text: 'def a(): pass' }]]);
		expect(loadGrammar).toHaveBeenCalledTimes(1);
		expect(onGrammarLoaded).not.toHaveBeenCalled();
	});

	it('highlights multi-line constructs, shell flags, and HTML-looking code safely', async () => {
		const grammars = {
			python: pythonLang,
			javascript: javascriptLang,
			bash: bashLang,
			shell: shellLang,
			xml: xmlLang
		} as const;
		const onGrammarLoaded = vi.fn();
		const highlighter = createCodeHighlighter({
			loadCore: async () => createRealCore(),
			loadGrammar: async (id) => grammars[id as keyof typeof grammars],
			onGrammarLoaded
		});

		const pyDoc = '"""line one\nline two"""\nx = 1';
		highlighter.highlightCodeBlock(pyDoc, 'python');
		const jsComment = '/* first\n * second\n */\nconst a = 1;';
		highlighter.highlightCodeBlock(jsComment, 'js');
		const shellSession = '$ echo --verbose "hi $HOME"';
		highlighter.highlightCodeBlock(shellSession, 'console');
		const htmlCode = '<div class="x">&amp;</div>';
		highlighter.highlightCodeBlock(htmlCode, 'html');

		await vi.waitFor(() => expect(onGrammarLoaded).toHaveBeenCalledTimes(5));

		const pyTokens = highlighter.highlightCodeBlock(pyDoc, 'python');
		expect(pyTokens[0]).toEqual([{ kind: 'string', text: '"""line one' }]);
		expect(pyTokens[1]).toEqual([{ kind: 'string', text: 'line two"""' }]);

		const jsTokens = highlighter.highlightCodeBlock(jsComment, 'js');
		expect(jsTokens[0]).toEqual([{ kind: 'comment', text: '/* first' }]);
		expect(jsTokens[1]).toEqual([{ kind: 'comment', text: ' * second' }]);
		expect(jsTokens[2]).toEqual([{ kind: 'comment', text: ' */' }]);
		expect(jsTokens[3]?.[0]).toEqual({ kind: 'keyword', text: 'const' });

		const shTokens = highlighter.highlightCodeBlock(shellSession, 'console');
		expect(shTokens[0]).toContainEqual({ kind: 'flag', text: '--verbose' });
		expect(shTokens[0]).toContainEqual({ kind: 'type', text: '$HOME' });
		expect(shTokens[0].map((t) => t.text).join('')).toBe(shellSession);

		const xmlTokens = highlighter.highlightCodeBlock(htmlCode, 'html');
		expect(xmlTokens[0].map((t) => t.text).join('')).toBe(htmlCode);
	});
});
