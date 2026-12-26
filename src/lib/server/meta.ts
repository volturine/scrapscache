/** What both deployments' databases share. */
type Db = {
	readonly ready: Promise<void>;
	readonly ops: {
		execute(statement: { sql: string; args: string[] }): Promise<{ rows: unknown[] }>;
	};
};

export async function getMeta(db: Db, key: string): Promise<string | null> {
	await db.ready;
	const row = (await db.ops.execute({ sql: 'SELECT value FROM meta WHERE key = ?', args: [key] }))
		.rows[0] as { value?: string } | undefined;
	return row?.value ?? null;
}

export async function setMeta(db: Db, key: string, value: string): Promise<void> {
	await db.ready;
	await db.ops.execute({
		sql: `INSERT INTO meta(key, value) VALUES (?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		args: [key, value]
	});
}

/** Persist a generated value exactly once and return the winning value when
 * multiple processes initialize the same metadata concurrently. */
export async function setMetaIfAbsent(db: Db, key: string, value: string): Promise<string> {
	await db.ready;
	const row = (
		await db.ops.execute({
			sql: `INSERT INTO meta(key, value) VALUES (?, ?)
				ON CONFLICT(key) DO UPDATE SET value = meta.value
				RETURNING value`,
			args: [key, value]
		})
	).rows[0] as { value: string };
	return row.value;
}
