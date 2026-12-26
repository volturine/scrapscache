import { cloudflareBindings } from './env';
import { batch, execute, type SqlStatement } from './d1';

export { getMeta, setMeta, setMetaIfAbsent } from '../meta';

export type DbClient = {
	execute(statement: string | SqlStatement): ReturnType<typeof execute>;
	batch(statements: SqlStatement[], mode?: 'read' | 'write'): ReturnType<typeof batch>;
};

export type Db = {
	readonly relay: DbClient;
	readonly ops: DbClient;
	readonly ready: Promise<void>;
};

function client(): DbClient {
	return {
		execute: (statement) => execute(cloudflareBindings().SCRAPSCACHE_DB, statement),
		batch: (statements) => batch(cloudflareBindings().SCRAPSCACHE_DB, statements)
	};
}

let singleton: Db | undefined;

export function getDb(): Db {
	if (!singleton) {
		const shared = client();
		singleton = {
			relay: shared,
			ops: shared,
			// Migrations create the schema before the Worker runs, so there is nothing to wait for.
			ready: Promise.resolve()
		};
	}
	return singleton;
}
