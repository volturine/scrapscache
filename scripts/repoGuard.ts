import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseSvelte } from 'svelte/compiler';
import ts from 'typescript';

export type GuardViolation = {
	file: string;
	line: number;
	rule: string;
	message: string;
};

type FileRole = 'client' | 'server' | 'panda-style' | 'other';

const POST_16_4_STATIC_APIS = new Map<string, Set<string>>([
	['Promise', new Set(['withResolvers'])],
	['Array', new Set(['fromAsync'])],
	['Object', new Set(['groupBy'])],
	['Map', new Set(['groupBy'])],
	['RegExp', new Set(['escape'])],
	['Error', new Set(['isError'])]
]);

const POST_16_4_HTML_ATTRS = new Set([
	'popover',
	'popovertarget',
	'popovertargetaction',
	'closedby'
]);

const POST_16_4_CSS_PROPS = new Set([
	'anchorName',
	'positionAnchor',
	'anchor-name',
	'position-anchor'
]);

const SENSITIVE_LOG_IDENTIFIERS = new Set([
	'syncKey',
	'pairingCode',
	'passphrase',
	'plaintext',
	'ciphertext',
	'privateKey',
	'authPrivateKey',
	'secretKey',
	'encryptionKey',
	'accessToken',
	'adminToken'
]);

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const TRANSITION_ALL_RE = /(?:^|,)\s*all(?:\s|$)/i;
const CONSOLE_METHODS = new Set(['log', 'info', 'warn', 'error', 'debug']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.svelte-kit', 'build', 'styled-system', 'ios']);

function isTestFile(relPath: string): boolean {
	return /\.(?:test|spec)\.[cm]?[jt]s$/.test(relPath) || relPath.startsWith('src/tests/');
}

export function classifyFile(relPath: string): FileRole {
	const normalized = relPath.replaceAll('\\', '/');
	if (normalized === 'panda/styles.ts' || normalized === 'panda/recipes.ts') return 'panda-style';
	if (
		normalized.startsWith('src/lib/server/') ||
		normalized.startsWith('cf/') ||
		normalized === 'src/hooks.server.ts' ||
		/(?:^|\/)\+(?:server|page\.server|layout\.server)\.ts$/.test(normalized)
	) {
		return 'server';
	}
	if (normalized.startsWith('src/') || normalized === 'static/boot.js') {
		return 'client';
	}
	return 'other';
}

function lineOf(sourceFile: ts.SourceFile, pos: number, lineOffset = 0): number {
	return sourceFile.getLineAndCharacterOfPosition(pos).line + 1 + lineOffset;
}

function propertyNameText(name: ts.PropertyName): string | null {
	if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
		return name.text;
	}
	return null;
}

function stringLiteralText(expr: ts.Expression): string | null {
	if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
	return null;
}

function importSpecifiers(
	sourceFile: ts.SourceFile
): Array<{ specifier: string; line: number; typeOnly: boolean }> {
	const results: Array<{ specifier: string; line: number; typeOnly: boolean }> = [];
	const visit = (node: ts.Node) => {
		if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
			const typeOnly = Boolean(node.importClause?.isTypeOnly);
			results.push({
				specifier: node.moduleSpecifier.text,
				line: lineOf(sourceFile, node.getStart(sourceFile)),
				typeOnly
			});
		} else if (
			ts.isExportDeclaration(node) &&
			node.moduleSpecifier &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			results.push({
				specifier: node.moduleSpecifier.text,
				line: lineOf(sourceFile, node.getStart(sourceFile)),
				typeOnly: node.isTypeOnly
			});
		} else if (
			ts.isCallExpression(node) &&
			node.expression.kind === ts.SyntaxKind.ImportKeyword &&
			node.arguments.length > 0 &&
			ts.isStringLiteral(node.arguments[0])
		) {
			results.push({
				specifier: node.arguments[0].text,
				line: lineOf(sourceFile, node.getStart(sourceFile)),
				typeOnly: false
			});
		}
		ts.forEachChild(node, visit);
	};
	visit(sourceFile);
	return results;
}

function referencesSensitiveIdentifier(node: ts.Node): string | null {
	let found: string | null = null;
	const visit = (child: ts.Node) => {
		if (found) return;
		if (ts.isIdentifier(child) && SENSITIVE_LOG_IDENTIFIERS.has(child.text)) {
			// Ignore property key names in object literals like `{ secret: false }`; flag value expressions.
			const parent = child.parent;
			if (ts.isPropertyAssignment(parent) && parent.name === child) {
				visit(parent.initializer);
				return;
			}
			found = child.text;
			return;
		}
		ts.forEachChild(child, visit);
	};
	visit(node);
	return found;
}

function checkScriptAst(
	code: string,
	relPath: string,
	role: FileRole,
	options: { isSvelte: boolean; lineOffset?: number; checkPrivacy?: boolean }
): GuardViolation[] {
	const violations: GuardViolation[] = [];
	const lineOffset = options.lineOffset ?? 0;
	const kind =
		relPath.endsWith('.js') || relPath.endsWith('.mjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS;
	const sourceFile = ts.createSourceFile(relPath, code, ts.ScriptTarget.Latest, true, kind);

	// 1. Architecture & import boundaries
	for (const imp of importSpecifiers(sourceFile)) {
		if (role === 'client') {
			if (
				/(?:^|\/)(?:#|\$)?lib\/server(?:\/|$)/.test(imp.specifier) ||
				imp.specifier.startsWith('$env/static/private') ||
				imp.specifier.startsWith('$env/dynamic/private')
			) {
				violations.push({
					file: relPath,
					line: imp.line + lineOffset,
					rule: 'arch/no-server-import-in-client',
					message: `Client module must not import server module "${imp.specifier}".`
				});
			}
		} else if (role === 'server' && !imp.typeOnly) {
			if (
				imp.specifier === 'idb' ||
				/^#lib\/(?:db|stores|backupCrypto|syncPairing)(?:\/|\.|$)/.test(imp.specifier)
			) {
				violations.push({
					file: relPath,
					line: imp.line + lineOffset,
					rule: 'arch/no-client-state-in-server',
					message: `Server module must not import client-only module "${imp.specifier}".`
				});
			}
		}
	}

	// 2. AST walk for Safari 16.4 floor, Panda CSS contracts, and secret identifiers in console calls
	const checkStyleRules = role === 'panda-style' || options.isSvelte;
	const visit = (node: ts.Node) => {
		// Safari 16.4 floor: post-16.4 static APIs in client code
		if (
			role === 'client' &&
			ts.isPropertyAccessExpression(node) &&
			ts.isIdentifier(node.expression)
		) {
			const disallowed = POST_16_4_STATIC_APIS.get(node.expression.text);
			if (disallowed?.has(node.name.text)) {
				violations.push({
					file: relPath,
					line: lineOf(sourceFile, node.getStart(sourceFile), lineOffset),
					rule: 'ios-16-4/no-post-16-4-api',
					message: `${node.expression.text}.${node.name.text} is unsupported on Safari 16.4.`
				});
			}
		}

		// Panda: forbid cva()/sva() and named css() contracts inside .svelte files
		if (options.isSvelte && ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
			const callee = node.expression.text;
			if (callee === 'cva' || callee === 'sva') {
				violations.push({
					file: relPath,
					line: lineOf(sourceFile, node.getStart(sourceFile), lineOffset),
					rule: 'panda/no-svelte-style-contracts',
					message: `Move ${callee}() contract out of .svelte into panda/styles.ts or panda/recipes.ts.`
				});
			} else if (callee === 'css' && ts.isVariableDeclaration(node.parent)) {
				violations.push({
					file: relPath,
					line: lineOf(sourceFile, node.getStart(sourceFile), lineOffset),
					rule: 'panda/no-svelte-style-contracts',
					message: `Move named css() contract out of .svelte into panda/styles.ts.`
				});
			}
		}

		// Panda & CSS rules on object properties
		if (checkStyleRules && ts.isPropertyAssignment(node)) {
			const prop = propertyNameText(node.name);
			if (prop === '_hover') {
				violations.push({
					file: relPath,
					line: lineOf(sourceFile, node.getStart(sourceFile), lineOffset),
					rule: 'panda/no-raw-hover',
					message: 'Use `_hoverable` instead of `_hover` so touch devices do not stick on hover.'
				});
			}
			if (prop && POST_16_4_CSS_PROPS.has(prop)) {
				violations.push({
					file: relPath,
					line: lineOf(sourceFile, node.getStart(sourceFile), lineOffset),
					rule: 'ios-16-4/no-css-anchor',
					message: `CSS anchor positioning (${prop}) is unsupported on Safari 16.4.`
				});
			}
			if (prop === 'transition') {
				const value = stringLiteralText(node.initializer);
				if (value && TRANSITION_ALL_RE.test(value)) {
					violations.push({
						file: relPath,
						line: lineOf(sourceFile, node.getStart(sourceFile), lineOffset),
						rule: 'panda/no-transition-all',
						message: `Name transitioned properties explicitly instead of "${value}".`
					});
				}
			}
			if (role === 'panda-style') {
				const value = stringLiteralText(node.initializer);
				if (value && HEX_COLOR_RE.test(value.trim())) {
					violations.push({
						file: relPath,
						line: lineOf(sourceFile, node.getStart(sourceFile), lineOffset),
						rule: 'panda/no-raw-hex',
						message: `Use a semantic color token from panda/theme.ts instead of raw hex "${value}".`
					});
				}
			}
		}

		// Privacy: forbid console.* arguments that name a denylisted secret identifier.
		// Note content, error text, and other loggers are not covered; they stay a review concern.
		if (
			options.checkPrivacy &&
			ts.isCallExpression(node) &&
			ts.isPropertyAccessExpression(node.expression) &&
			ts.isIdentifier(node.expression.expression) &&
			node.expression.expression.text === 'console' &&
			CONSOLE_METHODS.has(node.expression.name.text)
		) {
			for (const arg of node.arguments) {
				const sensitive = referencesSensitiveIdentifier(arg);
				if (sensitive) {
					violations.push({
						file: relPath,
						line: lineOf(sourceFile, arg.getStart(sourceFile), lineOffset),
						rule: 'privacy/no-sensitive-console-log',
						message: `Do not log sensitive identifier "${sensitive}" via console.${node.expression.name.text}().`
					});
				}
			}
		}

		ts.forEachChild(node, visit);
	};

	visit(sourceFile);
	return violations;
}

function lineOfOffset(source: string, offset: number): number {
	let line = 1;
	for (let i = 0; i < offset && i < source.length; i++) {
		if (source.charCodeAt(i) === 10) line += 1;
	}
	return line;
}

function checkSvelteFile(source: string, relPath: string): GuardViolation[] {
	const violations: GuardViolation[] = [];
	const ast = parseSvelte(source, { modern: true, filename: relPath });

	if (ast.css) {
		violations.push({
			file: relPath,
			line: lineOfOffset(source, ast.css.start),
			rule: 'panda/no-svelte-style-block',
			message: 'Keep component visuals in Panda instead of Svelte <style> blocks.'
		});
	}

	const checkCode = (code: string, start: number) => {
		violations.push(
			...checkScriptAst(code, relPath, 'client', {
				isSvelte: true,
				lineOffset: lineOfOffset(source, start) - 1,
				checkPrivacy: true
			})
		);
	};

	const checkScriptBlock = (block: { start: number; end: number } | null | undefined) => {
		if (!block) return;
		const raw = source.slice(block.start, block.end);
		const openEnd = raw.indexOf('>');
		const closeStart = raw.lastIndexOf('</script');
		if (openEnd < 0 || closeStart <= openEnd) return;
		const contentStart = block.start + openEnd + 1;
		checkCode(source.slice(contentStart, block.start + closeStart), contentStart);
	};

	checkScriptBlock(ast.instance);
	checkScriptBlock(ast.module);

	// Walk template nodes: post-Safari-16.4 HTML attributes, and the script checks on
	// every expression. Svelte gives `loc` to expression nodes, not to its own.
	const walkNode = (node: unknown) => {
		if (!node || typeof node !== 'object') return;
		const record = node as Record<string, unknown>;
		// A declaration tag (`{@const …}`) is checked whole: some rules look at what is declared.
		if (record.type === 'VariableDeclaration') {
			const { start, end } = record as { start: number; end: number };
			checkCode(source.slice(start, end), start);
			return;
		}
		if (record.loc && typeof record.start === 'number' && typeof record.end === 'number') {
			checkCode(`(${source.slice(record.start, record.end)})`, record.start);
			return;
		}
		if (record.type === 'RegularElement' && Array.isArray(record.attributes)) {
			for (const attr of record.attributes as Array<Record<string, unknown>>) {
				if (attr.type === 'Attribute' && typeof attr.name === 'string') {
					const lower = attr.name.toLowerCase();
					if (POST_16_4_HTML_ATTRS.has(lower)) {
						violations.push({
							file: relPath,
							line: lineOfOffset(source, typeof attr.start === 'number' ? attr.start : 0),
							rule: 'ios-16-4/no-post-16-4-markup',
							message: `HTML attribute "${attr.name}" is unsupported on Safari 16.4.`
						});
					}
				}
			}
		}
		for (const value of Object.values(record)) {
			if (Array.isArray(value)) {
				for (const item of value) walkNode(item);
			} else if (value && typeof value === 'object') {
				walkNode(value);
			}
		}
	};
	walkNode(ast.fragment);

	return violations;
}

export function checkSource(relPath: string, source: string): GuardViolation[] {
	const normalized = relPath.replaceAll('\\', '/');
	if (isTestFile(normalized)) return [];
	if (normalized.endsWith('.svelte')) return checkSvelteFile(source, normalized);
	const role = classifyFile(normalized);
	if (role === 'other') return [];
	return checkScriptAst(source, normalized, role, {
		isSvelte: false,
		checkPrivacy: role === 'client' || role === 'server'
	});
}

const NODE_IMAGE_RE = /\bnode:[\w.-]+@sha256:[0-9a-f]{64}\b/g;
const DOCKERFILES = ['docker/Dockerfile', 'recipes/mcp-server/docker/Dockerfile'];

/**
 * Every stage of an image runs the same Node: one tag and digest throughout.
 * Dependabot updates `FROM` lines but not `COPY --from=`, which would otherwise
 * ship an older Node binary than the one the app was built and installed with.
 */
export function checkDockerfile(relPath: string, source: string): GuardViolation[] {
	const pins = [...source.matchAll(NODE_IMAGE_RE)];
	const first = pins[0]?.[0];
	return pins
		.filter((pin) => pin[0] !== first)
		.map((pin) => ({
			file: relPath,
			line: lineOfOffset(source, pin.index),
			rule: 'docker/one-node-image',
			message: `${pin[0]} differs from ${first}; pin every Node stage to the same image`
		}));
}

function collectFiles(rootDir: string, subdirs: string[]): string[] {
	const files: string[] = [];
	const walk = (dir: string) => {
		let entries: string[];
		try {
			entries = readdirSync(dir);
		} catch {
			return;
		}
		for (const name of entries) {
			if (SKIP_DIRS.has(name)) continue;
			const full = join(dir, name);
			const st = statSync(full);
			if (st.isDirectory()) {
				walk(full);
			} else {
				const ext = extname(name);
				if (ext === '.ts' || ext === '.js' || ext === '.mjs' || ext === '.svelte') {
					files.push(full);
				}
			}
		}
	};
	for (const sub of subdirs) {
		const target = join(rootDir, sub);
		try {
			const st = statSync(target);
			if (st.isDirectory()) walk(target);
			else files.push(target);
		} catch {
			// Skip absent optional paths
		}
	}
	return files.sort();
}

export function checkRepository(rootDir = process.cwd()): GuardViolation[] {
	const files = collectFiles(rootDir, ['src', 'panda', 'cf', 'static/boot.js']);
	const violations: GuardViolation[] = [];
	for (const file of files) {
		const relPath = relative(rootDir, file).replaceAll('\\', '/');
		const source = readFileSync(file, 'utf8');
		violations.push(...checkSource(relPath, source));
	}
	for (const relPath of DOCKERFILES) {
		violations.push(...checkDockerfile(relPath, readFileSync(join(rootDir, relPath), 'utf8')));
	}
	return violations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const violations = checkRepository(process.cwd());
	if (violations.length > 0) {
		for (const v of violations) {
			console.error(`${v.file}:${v.line} [${v.rule}] ${v.message}`);
		}
		console.error(`\nFound ${violations.length} repo guard violation(s).`);
		process.exit(1);
	}
	console.log('Repo guard passed with 0 violations.');
}
