import { defineConfig } from 'drizzle-kit';

// Las migraciones las genera y aplica el dueño de las tablas (pos_owner), nunca la API.
const url = process.env.MIGRATIONS_URL;
if (!url) throw new Error('Falta MIGRATIONS_URL (ver .env.example)');

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/core/db/schema/index.ts',
  out: './db/migrations',
  schemaFilter: ['pos', 'pos_auth'],
  dbCredentials: { url },
  migrations: { schema: 'pos_meta', table: 'migrations' },
  verbose: true,
});
