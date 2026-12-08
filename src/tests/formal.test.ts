import { describe, expect, it } from 'vitest';
import { modelCheckSyncProtocol, verifyZ3Proofs } from '../../scripts/verifyFormal.ts';

describe('formal verification', () => {
	it('exhaustively model-checks all reachable SyncProtocol states with zero invariant violations', () => {
		const summary = modelCheckSyncProtocol(2);
		expect(summary.violations).toEqual([]);
		expect(summary.exploredStates).toBeGreaterThan(100);
	});

	it('proves every Z3 SMT theorem in formal/sync_invariants.smt2', () => {
		const result = verifyZ3Proofs();
		expect(result.ok, result.output).toBe(true);
		expect(result.proved).toBe(result.expected);
		expect(result.expected).toBeGreaterThan(0);
	});
});
