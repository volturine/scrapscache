/**
 * What @sveltejs/adapter-cloudflare builds the app's server for: the Workers
 * runtime it targets and the binding it serves static assets from (ASSETS, which
 * the adapter adds). Only the build reads it. The Worker is deployed from
 * wrangler.jsonc, whose entry cf/app.ts wraps the built server, so these values
 * must match that file.
 */
export default {
	worker: {
		name: 'scrapscache',
		compatibilityDate: '2026-08-28',
		compatibilityFlags: ['nodejs_compat']
	}
};
