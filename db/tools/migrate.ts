import { resolve } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from '../../src/core/db/database';
import { loadDotEnv, requireEnv } from './env';

export const MIGRATIONS_FOLDER = resolve(__dirname, '../migrations');

/** Aplica las migraciones pendientes con el rol dueño (MIGRATIONS_URL). */
export async function runMigrations(ownerUrl: string): Promise<void> {
  const { db, pool } = createDatabase(ownerUrl, 'pos-migrate');
  try {
    await migrate(db, {
      migrationsFolder: MIGRATIONS_FOLDER,
      migrationsSchema: 'pos_meta',
      migrationsTable: 'migrations',
    });
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  loadDotEnv();
  runMigrations(requireEnv('MIGRATIONS_URL'))
    .then(() => console.log('Migraciones aplicadas.'))
    .catch((error: unknown) => {
      console.error(
        'No se pudieron aplicar las migraciones:',
        error instanceof Error ? error.message : error,
      );
      process.exitCode = 1;
    });
}
