import { describe, expect, it } from 'vitest';
import { loadEvalSuite, selfTestSuite } from '../../scripts/evalRules.ts';

describe('AGENTS.md rule eval suite', () => {
	it('calibrates every grader against golden pass and fail fixtures', () => {
		const suite = loadEvalSuite();
		expect(suite.cases.length).toBeGreaterThanOrEqual(4);
		expect(selfTestSuite(suite)).toEqual([]);
	});
});
