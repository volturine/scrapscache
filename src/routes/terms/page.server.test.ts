import { afterEach, describe, expect, it } from 'vitest';
import { privateEnv } from '../../tests/env';
import { load } from './+page.server';

afterEach(() => {
	delete privateEnv.SCRAPSCACHE_SELLER;
});

describe('the seller named in the Terms', () => {
	it('is what the operator set, part by part', () => {
		privateEnv.SCRAPSCACHE_SELLER =
			' Example s.r.o. | Main Street 1, 811 01 Bratislava |  | VAT SK123 ';
		expect(load({} as never)).toEqual({
			seller: ['Example s.r.o.', 'Main Street 1, 811 01 Bratislava', 'VAT SK123']
		});
	});

	it('is nobody on a server that names none', () => {
		expect(load({} as never)).toEqual({ seller: [] });
	});
});
