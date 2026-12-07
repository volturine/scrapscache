import ts from 'typescript';
import type { Plugin } from 'vite';

const V_FLAG = /^[dgimsuvy]*v[dgimsuvy]*$/;
const GLOBAL_RECEIVERS = new Set(['globalThis', 'window', 'self']);

function unwrapParens(node: ts.Expression): ts.Expression {
	let current = node;
	while (ts.isParenthesizedExpression(current)) current = current.expression;
	return current;
}

function isRegExpCallee(expression: ts.Expression): boolean {
	const target = unwrapParens(expression);
	if (ts.isIdentifier(target)) return target.text === 'RegExp';
	if (ts.isPropertyAccessExpression(target)) {
		return (
			target.name.text === 'RegExp' &&
			ts.isIdentifier(target.expression) &&
			GLOBAL_RECEIVERS.has(target.expression.text)
		);
	}
	if (ts.isElementAccessExpression(target)) {
		return (
			ts.isStringLiteralLike(target.argumentExpression) &&
			target.argumentExpression.text === 'RegExp' &&
			ts.isIdentifier(target.expression) &&
			GLOBAL_RECEIVERS.has(target.expression.text)
		);
	}
	return false;
}

function snippet(sourceFile: ts.SourceFile, node: ts.Node): string {
	const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
	const text = node.getText(sourceFile).replace(/\s+/g, ' ');
	const clipped = text.length > 80 ? `${text.slice(0, 77)}...` : text;
	return `line ${line + 1}: ${clipped}`;
}

/**
 * Find the first `v`-flag regular expression literal or `RegExp(..., flags)` call
 * in emitted JavaScript. iOS 16.4 WebKit throws a `SyntaxError` on the `v` flag,
 * and Vite lowers `/…/v` literals to `new RegExp(…, "v")` rather than failing.
 */
export function findVFlagRegex(code: string, filename = 'chunk.js'): string | null {
	const sourceFile = ts.createSourceFile(
		filename,
		code,
		ts.ScriptTarget.Latest,
		false,
		ts.ScriptKind.JS
	);
	let found: string | null = null;

	const visit = (node: ts.Node) => {
		if (found) return;
		if (ts.isRegularExpressionLiteral(node)) {
			const flags = node.text.slice(node.text.lastIndexOf('/') + 1);
			if (V_FLAG.test(flags)) {
				found = snippet(sourceFile, node);
				return;
			}
		} else if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && node.arguments) {
			const flagsArg = node.arguments[1];
			if (flagsArg && isRegExpCallee(node.expression)) {
				const arg = unwrapParens(flagsArg);
				if (ts.isStringLiteralLike(arg) && V_FLAG.test(arg.text)) {
					found = snippet(sourceFile, node);
					return;
				}
			}
		}
		ts.forEachChild(node, visit);
	};

	visit(sourceFile);
	return found;
}

/**
 * Fails any client production build (Node, Cloudflare, or Capacitor iOS) if an
 * emitted JS chunk builds a `v`-flag regex unsupported on Safari / iOS 16.4.
 */
export function iosFloorPlugin(): Plugin {
	return {
		name: 'ios-floor-regex-guard',
		enforce: 'post',
		apply: 'build',
		applyToEnvironment(environment) {
			return environment.name === 'client';
		},
		generateBundle(_options, bundle) {
			const offenders: string[] = [];
			for (const item of Object.values(bundle)) {
				if (item.type !== 'chunk') continue;
				const match = findVFlagRegex(item.code, item.fileName);
				if (match) offenders.push(`${item.fileName} (${match})`);
			}
			if (offenders.length > 0) {
				this.error(
					`Client bundle builds v-flag RegExp(s) unsupported on iOS 16.4:\n${offenders.join('\n')}`
				);
			}
		}
	};
}
