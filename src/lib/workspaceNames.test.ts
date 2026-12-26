import { describe, expect, it, vi } from 'vitest';
import { randomWorkspaceName } from './workspaceNames';

describe('randomWorkspaceName', () => {
	it('produces two capitalised words', () => {
		for (let i = 0; i < 200; i += 1) {
			expect(randomWorkspaceName()).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
		}
	});

	it('numbers a name rather than repeating one that is taken', () => {
		vi.spyOn(Math, 'random').mockReturnValue(0);
		const name = randomWorkspaceName();

		expect(randomWorkspaceName([name])).toBe(`${name} 2`);
		expect(randomWorkspaceName([name, `${name} 2`])).toBe(`${name} 3`);
	});
});
