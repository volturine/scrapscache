import * as fc from 'fast-check';
import hljsCore from 'highlight.js/lib/core';
import bashLang from 'highlight.js/lib/languages/bash';
import cssLang from 'highlight.js/lib/languages/css';
import jsonLang from 'highlight.js/lib/languages/json';
import pythonLang from 'highlight.js/lib/languages/python';
import rustLang from 'highlight.js/lib/languages/rust';
import sqlLang from 'highlight.js/lib/languages/sql';
import typescriptLang from 'highlight.js/lib/languages/typescript';
import xmlLang from 'highlight.js/lib/languages/xml';
import yamlLang from 'highlight.js/lib/languages/yaml';
import { describe, expect, it } from 'vitest';
import { tokensFromHighlightHtml, type HighlighterCore } from './codeHighlight.js';

const hljs = (hljsCore as unknown as { newInstance: () => HighlighterCore }).newInstance();
hljs.registerLanguage('python', pythonLang);
hljs.registerLanguage('typescript', typescriptLang);
hljs.registerLanguage('bash', bashLang);
hljs.registerLanguage('xml', xmlLang);
hljs.registerLanguage('json', jsonLang);
hljs.registerLanguage('rust', rustLang);
hljs.registerLanguage('css', cssLang);
hljs.registerLanguage('sql', sqlLang);
hljs.registerLanguage('yaml', yamlLang);

const LANGUAGES = [
	'python',
	'typescript',
	'bash',
	'xml',
	'json',
	'rust',
	'css',
	'sql',
	'yaml'
] as const;

const SCOPES = [
	'hljs-keyword',
	'hljs-string',
	'hljs-number',
	'hljs-comment',
	'hljs-title function_',
	'hljs-type',
	'hljs-built_in',
	'hljs-variable',
	'hljs-subst',
	'hljs-params',
	'hljs-operator',
	'language-xml'
] as const;

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#x27;');
}

const codeFragmentArb = fc.oneof(
	fc.string({ maxLength: 30 }),
	fc.constantFrom(
		'\n',
		'\n\n',
		'\t',
		'<span class="hljs-keyword">',
		'</span>',
		'&amp;',
		'&lt;script&gt;',
		'&#x27;',
		'"quoted"',
		"'single'",
		'--flag-1',
		'/* comment\nline */',
		'"""doc\nstring"""',
		'$HOME',
		'${x + 1}',
		'def fn(a): return 42 # ok'
	)
);

const codeBlockArb = fc
	.array(codeFragmentArb, { minLength: 0, maxLength: 16 })
	.map((parts) => parts.join('').replace(/\r/g, ''));

type HtmlTree = { html: string; text: string };

const htmlTreeArb: fc.Arbitrary<HtmlTree> = fc.letrec((tie) => ({
	leaf: codeFragmentArb.map((raw) => {
		const text = raw.replace(/\r/g, '');
		return { html: escapeHtml(text), text };
	}),
	node: fc.oneof(
		{ depthSize: 'small' },
		tie('leaf') as fc.Arbitrary<HtmlTree>,
		fc
			.record({
				scope: fc.constantFrom(...SCOPES),
				children: fc.array(tie('node') as fc.Arbitrary<HtmlTree>, { minLength: 0, maxLength: 4 })
			})
			.map(({ scope, children }) => ({
				html: `<span class="${scope}">${children.map((c) => c.html).join('')}</span>`,
				text: children.map((c) => c.text).join('')
			}))
	)
})).node;

function assertTokenInvariants(code: string, lines: ReturnType<typeof tokensFromHighlightHtml>) {
	const expectedLines = code.split('\n');
	expect(lines).toHaveLength(expectedLines.length);
	for (let i = 0; i < expectedLines.length; i++) {
		const row = lines[i];
		expect(row.map((token) => token.text).join('')).toBe(expectedLines[i]);
		for (let j = 0; j < row.length; j++) {
			expect(row[j].text.length).toBeGreaterThan(0);
			if (j > 0) expect(row[j].kind).not.toBe(row[j - 1].kind);
		}
	}
}

describe('codeHighlight properties (fast-check)', () => {
	it('preserves exact line count, exact line text, and merged non-empty tokens for arbitrary nested hljs HTML', () => {
		fc.assert(
			fc.property(htmlTreeArb, fc.boolean(), ({ html, text }, shellFlags) => {
				assertTokenInvariants(text, tokensFromHighlightHtml(html, shellFlags));
			}),
			{ numRuns: 200 }
		);
	});

	it('preserves exact line count and text across real highlight.js grammars', () => {
		fc.assert(
			fc.property(fc.constantFrom(...LANGUAGES), codeBlockArb, (language, code) => {
				const html = hljs.highlight(code, { language, ignoreIllegals: true }).value;
				const tokens = tokensFromHighlightHtml(html, language === 'bash');
				assertTokenInvariants(code, tokens);
			}),
			{ numRuns: 200 }
		);
	});
});
