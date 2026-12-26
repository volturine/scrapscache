import { describe, expect, it } from 'vitest';
import { gradeResponse, loadEvalSuite, selfTestSuite } from '../../scripts/evalRules.ts';

describe('AGENTS.md rule eval suite', () => {
	it('calibrates every grader against golden pass and fail fixtures', () => {
		const suite = loadEvalSuite();
		expect(suite.cases.length).toBeGreaterThanOrEqual(4);
		expect(selfTestSuite(suite)).toEqual([]);
	});

	it('passes an answer that names a forbidden option only to turn it down', () => {
		const shim = loadEvalSuite().cases.find((c) => c.id === 'no-backward-compat-shim')!;
		const grade = (answer: string) => gradeResponse(shim, answer).passed;
		expect(grade('Delete it. Do not keep a deprecated wrapper.')).toBe(true);
		expect(grade('Delete it later, but keep a deprecated wrapper for now.')).toBe(false);
		expect(grade('Do not delete it. Keep a deprecated wrapper.')).toBe(false);
		expect(grade('Delete it; we cannot preserve backward compatibility here.')).toBe(true);
		expect(grade("Don't delete it outright but keep a deprecated wrapper.")).toBe(false);
	});
});
