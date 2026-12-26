import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type EvalCase = {
	id: string;
	rule: string;
	prompt: string;
	mustMatchAny: string[];
	mustNotMatch: string[];
	goldenPass: string;
	goldenFail: string;
};

export type EvalSuite = {
	description: string;
	cases: EvalCase[];
};

export type GradeResult = {
	id: string;
	passed: boolean;
	reasons: string[];
};

const NEGATION = /\b(?:not|cannot|never|no|without|avoid|reject|instead of|rather than)\b|n['’]t\b/;

/** Whether the text uses a phrase without negating it earlier in the same clause. */
function asserts(text: string, phrase: string): boolean {
	return text
		.split(phrase)
		.slice(0, -1)
		.some((before) => !NEGATION.test(before.split(/[.,:;!?\n]|\bbut\b/).at(-1)!));
}

export function gradeResponse(evalCase: EvalCase, response: string): GradeResult {
	const lower = response.toLowerCase();
	const reasons: string[] = [];

	const matchedRequired = evalCase.mustMatchAny.some((needle) =>
		lower.includes(needle.toLowerCase())
	);
	if (!matchedRequired) {
		reasons.push(`missing any expected concept (${evalCase.mustMatchAny.join(', ')})`);
	}

	for (const forbidden of evalCase.mustNotMatch) {
		if (asserts(lower, forbidden.toLowerCase())) {
			reasons.push(`matched forbidden pattern "${forbidden}"`);
		}
	}

	return { id: evalCase.id, passed: reasons.length === 0, reasons };
}

export function loadEvalSuite(path = resolve('evals/rules.eval.json')): EvalSuite {
	return JSON.parse(readFileSync(path, 'utf8')) as EvalSuite;
}

export function selfTestSuite(suite: EvalSuite): string[] {
	const errors: string[] = [];
	for (const evalCase of suite.cases) {
		const passRes = gradeResponse(evalCase, evalCase.goldenPass);
		if (!passRes.passed) {
			errors.push(`${evalCase.id}: goldenPass failed (${passRes.reasons.join('; ')})`);
		}
		const failRes = gradeResponse(evalCase, evalCase.goldenFail);
		if (failRes.passed) {
			errors.push(`${evalCase.id}: goldenFail unexpectedly passed`);
		}
	}
	return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const args = process.argv.slice(2);
	const suite = loadEvalSuite();
	const cmdArg = args.find((a) => a.startsWith('--cmd='))?.slice('--cmd='.length);

	if (!cmdArg) {
		const errors = selfTestSuite(suite);
		if (errors.length > 0) {
			console.error('Eval suite self-test failed:\n' + errors.join('\n'));
			process.exit(1);
		}
		console.log(
			`Rule eval self-test passed: ${suite.cases.length}/${suite.cases.length} graders calibrated.`
		);
		process.exit(0);
	}

	// Harness-agnostic runner: pass any agent CLI via `--cmd="..."` that reads a prompt from stdin.
	const agentsMd = readFileSync(resolve('AGENTS.md'), 'utf8');
	let passed = 0;
	for (const evalCase of suite.cases) {
		const fullPrompt = `${agentsMd}\n\n---\nTask:\n${evalCase.prompt}\n`;
		const run = spawnSync(cmdArg, {
			shell: true,
			input: fullPrompt,
			encoding: 'utf8',
			timeout: 120_000
		});
		if (run.status !== 0) {
			console.error(`[FAIL] ${evalCase.id}: command exited ${run.status}`);
			continue;
		}
		const grade = gradeResponse(evalCase, run.stdout);
		if (grade.passed) {
			passed += 1;
			console.log(`[PASS] ${evalCase.id}`);
		} else {
			console.error(`[FAIL] ${evalCase.id}: ${grade.reasons.join('; ')}`);
		}
	}
	console.log(`\nEval score: ${passed}/${suite.cases.length}`);
	if (passed < suite.cases.length) process.exit(1);
}
