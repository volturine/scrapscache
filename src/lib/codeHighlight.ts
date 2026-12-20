import type { HLJSApi, LanguageFn } from 'highlight.js';
import { highlightCodeLine, type CodeToken } from './markdown.js';

export type CodeLanguageId =
	| 'bash'
	| 'shell'
	| 'c'
	| 'cpp'
	| 'csharp'
	| 'css'
	| 'scss'
	| 'diff'
	| 'dockerfile'
	| 'go'
	| 'graphql'
	| 'ini'
	| 'java'
	| 'javascript'
	| 'json'
	| 'kotlin'
	| 'lua'
	| 'makefile'
	| 'markdown'
	| 'php'
	| 'python'
	| 'ruby'
	| 'rust'
	| 'sql'
	| 'swift'
	| 'typescript'
	| 'xml'
	| 'yaml';

export const MAX_HIGHLIGHT_CHARS = 20_000;
export const MAX_HIGHLIGHT_LINES = 600;
const DEFAULT_CACHE_LIMIT = 200;

const LANGUAGE_ALIASES = new Map<string, CodeLanguageId>([
	['bash', 'bash'],
	['sh', 'bash'],
	['shell', 'bash'],
	['zsh', 'bash'],
	['console', 'shell'],
	['shellsession', 'shell'],
	['c', 'c'],
	['h', 'c'],
	['cpp', 'cpp'],
	['c++', 'cpp'],
	['cc', 'cpp'],
	['hpp', 'cpp'],
	['csharp', 'csharp'],
	['cs', 'csharp'],
	['c#', 'csharp'],
	['css', 'css'],
	['scss', 'scss'],
	['diff', 'diff'],
	['patch', 'diff'],
	['dockerfile', 'dockerfile'],
	['docker', 'dockerfile'],
	['go', 'go'],
	['golang', 'go'],
	['graphql', 'graphql'],
	['gql', 'graphql'],
	['ini', 'ini'],
	['toml', 'ini'],
	['java', 'java'],
	['javascript', 'javascript'],
	['js', 'javascript'],
	['jsx', 'javascript'],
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
	['python', 'python'],
	['py', 'python'],
	['ruby', 'ruby'],
	['rb', 'ruby'],
	['rust', 'rust'],
	['rs', 'rust'],
	['sql', 'sql'],
	['swift', 'swift'],
	['typescript', 'typescript'],
	['ts', 'typescript'],
	['tsx', 'typescript'],
	['mts', 'typescript'],
	['cts', 'typescript'],
	['xml', 'xml'],
	['html', 'xml'],
	['svg', 'xml'],
	['svelte', 'xml'],
	['vue', 'xml'],
	['yaml', 'yaml'],
	['yml', 'yaml']
]);

/** Canonical highlight.js grammar id for a fence info word, or null when unsupported. */
export function resolveCodeLanguage(info: string): CodeLanguageId | null {
	const word =
		info
			.trim()
			.split(/[ \t]+/, 1)[0]
			?.toLowerCase() ?? '';
	if (!word) return null;
	return LANGUAGE_ALIASES.get(word) ?? null;
}

const SCOPE_KIND: Record<string, CodeToken['kind']> = {
	keyword: 'keyword',
	literal: 'keyword',
	meta: 'keyword',
	tag: 'keyword',
	name: 'keyword',
	'selector-tag': 'keyword',

	string: 'string',
	regexp: 'string',
	char: 'string',
	symbol: 'string',
	deletion: 'string',

	number: 'number',

	comment: 'comment',
	quote: 'comment',
	doctag: 'comment',

	title: 'title',
	section: 'title',
	'selector-class': 'title',
	'selector-id': 'title',
	addition: 'title',

	type: 'type',
	built_in: 'type',
	variable: 'type',
	attr: 'type',
	attribute: 'type',
	'template-variable': 'type',
	'selector-attr': 'type',
	'selector-pseudo': 'type'
};

function scopeToKind(classAttr: string): CodeToken['kind'] | null {
	const first = classAttr.trim().split(/\s+/, 1)[0] ?? '';
	if (!first.startsWith('hljs-')) return null;
	return SCOPE_KIND[first.slice(5)] ?? null;
}

const HTML_ENTITIES: Record<string, string> = {
	'&amp;': '&',
	'&lt;': '<',
	'&gt;': '>',
	'&quot;': '"',
	'&#x27;': "'"
};
const HTML_ENTITY_RE = /&(?:amp|lt|gt|quot|#x27);/g;
const HLJS_TAG_RE = /<span class="([^"]*)">|<\/span>/g;
const SHELL_FLAG_RE = /--[A-Za-z][\w-]*/g;
// highlight.js 11.13+ scopes shell options itself (`hljs-attr`, mapped to 'type').
const SHELL_FLAG_TOKEN_RE = /^--[A-Za-z][\w-]*$/;

function decodeHtmlEntities(text: string): string {
	if (!text.includes('&')) return text;
	return text.replace(HTML_ENTITY_RE, (entity) => HTML_ENTITIES[entity] ?? entity);
}

function appendToken(line: CodeToken[], text: string, kind: CodeToken['kind']) {
	if (!text) return;
	const previous = line.at(-1);
	if (previous?.kind === kind) {
		previous.text += text;
		return;
	}
	line.push({ kind, text });
}

function splitShellFlags(line: CodeToken[]): CodeToken[] {
	const result: CodeToken[] = [];
	for (const token of line) {
		if (token.kind === 'type' && SHELL_FLAG_TOKEN_RE.test(token.text)) {
			appendToken(result, token.text, 'flag');
			continue;
		}
		if (token.kind !== 'plain' || !token.text.includes('--')) {
			appendToken(result, token.text, token.kind);
			continue;
		}
		let cursor = 0;
		for (const match of token.text.matchAll(SHELL_FLAG_RE)) {
			const index = match.index ?? 0;
			appendToken(result, token.text.slice(cursor, index), 'plain');
			const value = match[0] ?? '';
			appendToken(result, value, 'flag');
			cursor = index + value.length;
		}
		appendToken(result, token.text.slice(cursor), 'plain');
	}
	return result;
}

/**
 * Turn highlight.js's HTML `value` string into per-line text tokens. Never
 * passes HTML to the DOM; only decodes highlight.js's own tags and entities.
 */
export function tokensFromHighlightHtml(html: string, shellFlags: boolean): CodeToken[][] {
	const lines: CodeToken[][] = [[]];
	const kindStack: CodeToken['kind'][] = ['plain'];

	const pushRawText = (raw: string) => {
		if (!raw) return;
		const decoded = decodeHtmlEntities(raw);
		const kind = kindStack[kindStack.length - 1] ?? 'plain';
		const parts = decoded.split('\n');
		for (let i = 0; i < parts.length; i++) {
			if (i > 0) lines.push([]);
			const segment = parts[i];
			if (segment) appendToken(lines[lines.length - 1], segment, kind);
		}
	};

	let cursor = 0;
	for (const match of html.matchAll(HLJS_TAG_RE)) {
		const index = match.index ?? 0;
		if (index > cursor) pushRawText(html.slice(cursor, index));
		const classAttr = match[1];
		if (classAttr !== undefined) {
			const parentKind = kindStack[kindStack.length - 1] ?? 'plain';
			kindStack.push(scopeToKind(classAttr) ?? parentKind);
		} else if (kindStack.length > 1) {
			kindStack.pop();
		}
		cursor = index + (match[0]?.length ?? 0);
	}
	if (cursor < html.length) pushRawText(html.slice(cursor));

	return shellFlags ? lines.map(splitShellFlags) : lines;
}

const GRAMMAR_LOADERS: Record<CodeLanguageId, () => Promise<{ default: LanguageFn }>> = {
	bash: () => import('highlight.js/lib/languages/bash'),
	shell: () => import('highlight.js/lib/languages/shell'),
	c: () => import('highlight.js/lib/languages/c'),
	cpp: () => import('highlight.js/lib/languages/cpp'),
	csharp: () => import('highlight.js/lib/languages/csharp'),
	css: () => import('highlight.js/lib/languages/css'),
	scss: () => import('highlight.js/lib/languages/scss'),
	diff: () => import('highlight.js/lib/languages/diff'),
	dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
	go: () => import('highlight.js/lib/languages/go'),
	graphql: () => import('highlight.js/lib/languages/graphql'),
	ini: () => import('highlight.js/lib/languages/ini'),
	java: () => import('highlight.js/lib/languages/java'),
	javascript: () => import('highlight.js/lib/languages/javascript'),
	json: () => import('highlight.js/lib/languages/json'),
	kotlin: () => import('highlight.js/lib/languages/kotlin'),
	lua: () => import('highlight.js/lib/languages/lua'),
	makefile: () => import('highlight.js/lib/languages/makefile'),
	markdown: () => import('highlight.js/lib/languages/markdown'),
	php: () => import('highlight.js/lib/languages/php'),
	python: () => import('highlight.js/lib/languages/python'),
	ruby: () => import('highlight.js/lib/languages/ruby'),
	rust: () => import('highlight.js/lib/languages/rust'),
	sql: () => import('highlight.js/lib/languages/sql'),
	swift: () => import('highlight.js/lib/languages/swift'),
	typescript: () => import('highlight.js/lib/languages/typescript'),
	xml: () => import('highlight.js/lib/languages/xml'),
	yaml: () => import('highlight.js/lib/languages/yaml')
};

/** highlight.js's `shell` (Shell Session) delegates command bodies to `bash`. */
const GRAMMAR_DEPS: Partial<Record<CodeLanguageId, readonly CodeLanguageId[]>> = {
	shell: ['bash']
};

export type HighlighterCore = Pick<HLJSApi, 'highlight' | 'registerLanguage'>;

export type CodeHighlighterOptions = {
	loadCore?: () => Promise<HighlighterCore>;
	loadGrammar?: (id: CodeLanguageId) => Promise<LanguageFn>;
	onGrammarLoaded?: (id: CodeLanguageId) => void;
	cacheLimit?: number;
};

async function defaultLoadCore(): Promise<HighlighterCore> {
	const mod = await import('highlight.js/lib/core');
	return mod.default;
}

async function defaultLoadGrammar(id: CodeLanguageId): Promise<LanguageFn> {
	const mod = await GRAMMAR_LOADERS[id]();
	return mod.default;
}

function fallbackLines(code: string, language: string): CodeToken[][] {
	return code.split('\n').map((line) => (line ? highlightCodeLine(line, language) : []));
}

function exceedsLineCap(code: string): boolean {
	let lines = 1;
	for (let i = 0; i < code.length; i++) {
		if (code.charCodeAt(i) === 10) {
			lines += 1;
			if (lines > MAX_HIGHLIGHT_LINES) return true;
		}
	}
	return false;
}

export function createCodeHighlighter(options: CodeHighlighterOptions = {}) {
	const loadCore = options.loadCore ?? defaultLoadCore;
	const loadGrammar = options.loadGrammar ?? defaultLoadGrammar;
	const onGrammarLoaded = options.onGrammarLoaded;
	const cacheLimit = options.cacheLimit ?? DEFAULT_CACHE_LIMIT;

	let core: HighlighterCore | null = null;
	let corePromise: Promise<HighlighterCore | null> | null = null;
	let coreFailed = false;

	const loadedGrammars = new Set<CodeLanguageId>();
	const failedGrammars = new Set<CodeLanguageId>();
	const pendingGrammars = new Map<CodeLanguageId, Promise<boolean>>();
	const blockCache = new Map<string, CodeToken[][]>();

	function ensureCore(): Promise<HighlighterCore | null> {
		if (core) return Promise.resolve(core);
		if (coreFailed) return Promise.resolve(null);
		if (corePromise) return corePromise;
		corePromise = loadCore()
			.then((loaded) => {
				core = loaded;
				return loaded;
			})
			.catch(() => {
				coreFailed = true;
				return null;
			});
		return corePromise;
	}

	function ensureGrammar(id: CodeLanguageId): Promise<boolean> {
		if (loadedGrammars.has(id)) return Promise.resolve(true);
		if (failedGrammars.has(id) || coreFailed) return Promise.resolve(false);
		const existing = pendingGrammars.get(id);
		if (existing) return existing;

		const deps = GRAMMAR_DEPS[id] ?? [];
		const task = Promise.all([
			ensureCore(),
			Promise.all(deps.map((dep) => ensureGrammar(dep))),
			loadGrammar(id).catch(() => null)
		])
			.then(([hljs, depResults, grammarFn]) => {
				pendingGrammars.delete(id);
				if (!hljs || !grammarFn || depResults.some((ok) => !ok)) {
					failedGrammars.add(id);
					return false;
				}
				hljs.registerLanguage(id, grammarFn);
				loadedGrammars.add(id);
				onGrammarLoaded?.(id);
				return true;
			})
			.catch(() => {
				pendingGrammars.delete(id);
				failedGrammars.add(id);
				return false;
			});

		pendingGrammars.set(id, task);
		return task;
	}

	function highlightCodeBlock(code: string, language: string): CodeToken[][] {
		const id = resolveCodeLanguage(language);
		if (!id || code.length > MAX_HIGHLIGHT_CHARS || exceedsLineCap(code)) {
			return fallbackLines(code, language);
		}
		if (!core || !loadedGrammars.has(id)) {
			void ensureGrammar(id);
			return fallbackLines(code, language);
		}

		const cacheKey = `${id}\0${code}`;
		const cached = blockCache.get(cacheKey);
		if (cached) {
			blockCache.delete(cacheKey);
			blockCache.set(cacheKey, cached);
			return cached;
		}

		let tokens: CodeToken[][];
		try {
			const html = core.highlight(code, { language: id, ignoreIllegals: true }).value;
			tokens = tokensFromHighlightHtml(html, id === 'bash' || id === 'shell');
		} catch {
			return fallbackLines(code, language);
		}

		if (blockCache.size >= cacheLimit) {
			const oldest = blockCache.keys().next().value;
			if (oldest !== undefined) blockCache.delete(oldest);
		}
		blockCache.set(cacheKey, tokens);
		return tokens;
	}

	return { highlightCodeBlock };
}
