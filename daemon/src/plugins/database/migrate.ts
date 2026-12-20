import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { Pool } from 'pg';

import type { Database } from './client.ts';

import { fileURLToPath } from 'node:url';

const migrationsFolder = fileURLToPath(new URL('../../../drizzle/', import.meta.url));

export async function assertMigrationsCurrent(db: Database) {
  const local = readMigrationFiles({ migrationsFolder });
  if (!local.length) throw new Error('Database migrations are missing');
  const result = await db.execute<{ hash: string }>(sql`select hash from drizzle.__drizzle_migrations`);
  const applied = new Set(result.rows.map((row) => row.hash));
  if (local.some((migration) => !applied.has(migration.hash))) {
    throw new Error('Database migrations are out of date; run pnpm db:migrate');
  }
}

export async function migrateDatabase(pool: Pool) {
  const client = await pool.connect();
  try {
    // Session lock serializes deployment jobs; migrate runs its own transaction.
    await client.query('select pg_advisory_lock(1330138458)');
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    // Destroy this dedicated connection to release the lock even after errors.
    client.release(true);
  }
}
