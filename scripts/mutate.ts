import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

export type Mutant = {
	id: number;
	line: number;
	start: number;
	end: number;
	original: string;
	replacement: string;
	description: string;
};

const BINARY_MUTATIONS = new Map<ts.SyntaxKind, Array<{ kind: string; text: string }>>([
	[
		ts.SyntaxKind.GreaterThanToken,
		[
			{ kind: 'cmp', text: '>=' },
			{ kind: 'cmp', text: '<=' }
		]
	],
	[
		ts.SyntaxKind.GreaterThanEqualsToken,
		[
			{ kind: 'cmp', text: '>' },
			{ kind: 'cmp', text: '<' }
		]
	],
	[
		ts.SyntaxKind.LessThanToken,
		[
			{ kind: 'cmp', text: '<=' },
			{ kind: 'cmp', text: '>=' }
		]
	],
	[
		ts.SyntaxKind.LessThanEqualsToken,
		[
			{ kind: 'cmp', text: '<' },
			{ kind: 'cmp', text: '>' }
		]
	],
	[ts.SyntaxKind.EqualsEqualsEqualsToken, [{ kind: 'eq', text: '!==' }]],
	[ts.SyntaxKind.ExclamationEqualsEqualsToken, [{ kind: 'eq', text: '===' }]],
	[ts.SyntaxKind.AmpersandAmpersandToken, [{ kind: 'logic', text: '||' }]],
	[ts.SyntaxKind.BarBarToken, [{ kind: 'logic', text: '&&' }]]
]);

/** Collect semantic AST mutants for a TypeScript source file. */
export function collectMutants(source: string, filename = 'target.ts'): Mutant[] {
	const sf = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
	const mutants: Mutant[] = [];
	let id = 0;

	const visit = (node: ts.Node) => {
		if (ts.isBinaryExpression(node)) {
			const ops = BINARY_MUTATIONS.get(node.operatorToken.kind);
			if (ops) {
				const start = node.operatorToken.getStart(sf);
				const end = node.operatorToken.getEnd();
				const original = source.slice(start, end);
				const line = sf.getLineAndCharacterOfPosition(start).line + 1;
				for (const op of ops) {
					mutants.push({
						id: ++id,
						line,
						start,
						end,
						original,
						replacement: op.text,
						description: `line ${line}: "${original}" -> "${op.text}"`
					});
				}
			}
		} else if (
			node.kind === ts.SyntaxKind.TrueKeyword ||
			node.kind === ts.SyntaxKind.FalseKeyword
		) {
			// Skip type nodes (e.g. `secret?: true` literal types)
			if (!ts.isLiteralTypeNode(node.parent)) {
				const start = node.getStart(sf);
				const end = node.getEnd();
				const original = source.slice(start, end);
				const replacement = original === 'true' ? 'false' : 'true';
				const line = sf.getLineAndCharacterOfPosition(start).line + 1;
				mutants.push({
					id: ++id,
					line,
					start,
					end,
					original,
					replacement,
					description: `line ${line}: "${original}" -> "${replacement}"`
				});
			}
		}
		ts.forEachChild(node, visit);
	};

	visit(sf);
	return mutants;
}

export function applyMutant(source: string, mutant: Mutant): string {
	return source.slice(0, mutant.start) + mutant.replacement + source.slice(mutant.end);
}

type RunOptions = {
	targetFile: string;
	testFiles: string[];
	minScore: number;
	limit?: number;
};

function runTests(args: string[]): Promise<{ status: number | null; output: string }> {
	return new Promise((done, fail) => {
		const child = spawn('npx', ['vitest', 'run', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
		let output = '';
		child.stdout.on('data', (chunk) => (output += chunk));
		child.stderr.on('data', (chunk) => (output += chunk));
		child.on('error', fail);
		child.on('close', (status) => done({ status, output }));
	});
}

async function runMutationSuite(options: RunOptions): Promise<boolean> {
	const absTarget = resolve(options.targetFile);
	const original = readFileSync(absTarget, 'utf8');
	const allMutants = collectMutants(original, options.targetFile);
	const mutants = options.limit ? allMutants.slice(0, options.limit) : allMutants;

	console.log(
		`Mutation testing ${options.targetFile}: ${mutants.length} mutant(s) against ${options.testFiles.join(', ')}`
	);

	// Baseline sanity check: tests must pass before mutating
	const baseline = await runTests(options.testFiles);
	if (baseline.status !== 0) {
		console.error('Baseline tests failed before mutation testing:\n' + baseline.output);
		return false;
	}

	let killed = 0;
	const survived: Mutant[] = [];

	const restore = () => writeFileSync(absTarget, original, 'utf8');
	// A signal ends the process without running `finally`.
	const interrupted = () => {
		restore();
		process.exit(1);
	};
	const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
	for (const signal of signals) process.once(signal, interrupted);

	try {
		for (const mutant of mutants) {
			writeFileSync(absTarget, applyMutant(original, mutant), 'utf8');
			const res = await runTests(['--bail=1', ...options.testFiles]);
			if (res.status !== 0) {
				killed += 1;
			} else {
				survived.push(mutant);
			}
		}
	} finally {
		restore();
		for (const signal of signals) process.off(signal, interrupted);
	}

	const score = mutants.length === 0 ? 100 : (killed / mutants.length) * 100;
	console.log(
		`Result for ${options.targetFile}: ${killed}/${mutants.length} killed (${score.toFixed(1)}%, min ${options.minScore}%)`
	);
	if (survived.length > 0) {
		console.log('Survived mutants:');
		for (const m of survived) console.log(`  - #${m.id} ${m.description}`);
	}
	return score >= options.minScore;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const args = process.argv.slice(2);
	const targetArg = args.find((a) => a.startsWith('--target='))?.slice('--target='.length);
	const testArg = args.find((a) => a.startsWith('--tests='))?.slice('--tests='.length);
	const limitArg = args.find((a) => a.startsWith('--limit='))?.slice('--limit='.length);
	const minArg = args.find((a) => a.startsWith('--min='))?.slice('--min='.length);

	const suites: RunOptions[] = targetArg
		? [
				{
					targetFile: targetArg,
					testFiles: testArg ? testArg.split(',') : [targetArg.replace(/\.ts$/, '.test.ts')],
					minScore: minArg ? Number(minArg) : 80,
					...(limitArg ? { limit: Number(limitArg) } : {})
				}
			]
		: [
				{
					targetFile: 'src/lib/model/clock.ts',
					testFiles: ['src/lib/model/clock.test.ts'],
					minScore: 80,
					...(limitArg ? { limit: Number(limitArg) } : {})
				}
			];

	for (const suite of suites) {
		if (!(await runMutationSuite(suite))) process.exit(1);
	}
}
