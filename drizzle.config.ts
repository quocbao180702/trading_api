import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/database/schema/app.schema.ts',
  out: './drizzle',
  schemaFilter: ['app'],
  migrations: {
    schema: 'app',
    table: '__drizzle_migrations',
  },
  dbCredentials: {
    url:
      process.env.DATABASE_URL ??
      'postgresql://api_app_rw:change_me@localhost:5432/crypto_ai',
  },
});
