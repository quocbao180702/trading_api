import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

async function runMigrations(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required to run migrations.');
  }

  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 10_000,
  });

  try {
    const db = drizzle(pool);
    const migrationsFolder = path.resolve(import.meta.dirname, '../../drizzle');
    await migrate(db, {
      migrationsFolder,
      migrationsSchema: 'app',
      migrationsTable: '__drizzle_migrations',
    });
    console.log('Drizzle migrations applied successfully (schema: app).');
  } finally {
    await pool.end();
  }
}

await runMigrations();
