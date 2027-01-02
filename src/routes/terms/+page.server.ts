import { SCRAPSCACHE_SELLER } from '$app/env/private';
import type { PageServerLoad } from './$types';

/**
 * Who sells the storage plans: the operator's name, address and register
 * numbers, which the law wants a buyer to be able to read. The operator sets
 * them; a server that sells nothing has none to show.
 */
export const load: PageServerLoad = () => ({
	seller: (SCRAPSCACHE_SELLER ?? '')
		.split('|')
		.map((part) => part.trim())
		.filter(Boolean)
});
