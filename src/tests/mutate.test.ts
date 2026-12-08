import { describe, expect, it } from 'vitest';
import { applyMutant, collectMutants } from '../../scripts/mutate.ts';

describe('AST mutation generator', () => {
	it('generates operator and boolean mutants without mutating literal type annotations', () => {
		const source = `
			type Flag = { ok: true };
			export function check(a: number, b: number): boolean {
				if (a > b && a !== 0) return true;
				return false;
			}
		`;
		const mutants = collectMutants(source);
		expect(mutants.some((m) => m.original === '>' && m.replacement === '>=')).toBe(true);
		expect(mutants.some((m) => m.original === '&&' && m.replacement === '||')).toBe(true);
		expect(mutants.some((m) => m.original === '!==' && m.replacement === '===')).toBe(true);
		// Must not mutate `ok: true` in type definition
		expect(mutants.filter((m) => m.original === 'true')).toHaveLength(1);

		const first = mutants[0];
		const mutated = applyMutant(source, first);
		expect(mutated).not.toBe(source);
		expect(mutated.length).toBe(source.length - first.original.length + first.replacement.length);
	});
});
