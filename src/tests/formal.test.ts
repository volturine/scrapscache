import { describe, expect, it } from 'vitest';
import { modelCheckSyncProtocol, verifyZ3Proofs } from '../../scripts/verifyFormal.ts';

describe('formal verification', () => {
	it('exhaustively model-checks all reachable SyncProtocol states with zero invariant violations', () => {
		const summary = modelCheckSyncProtocol(2);
		expect(summary.violations).toEqual([]);
		expect(summary.exploredStates).toBeGreaterThan(100);
	});

	it('verifies all 4 Z3 SMT theorems when z3 is installed', () => {
		const result = verifyZ3Proofs();
		if (result.ran) {
			expect(result.ok, result.output).toBe(true);
			expect(result.theorems).toBe(4);
		}
	});
});
