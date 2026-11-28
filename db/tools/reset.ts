import { Client } from 'pg';
import { assertLocalDatabase, loadDotEnv, requireEnv } from './env';
import { runMigrations } from './migrate';

/**
 * BORRA todo el esquema de la app y lo vuelve a crear con las migraciones.
 * Solo contra pos_dev o pos_test en este computador.
 */
export async function resetDatabase(
  ownerUrl: string,
  allowed: readonly string[] = ['pos_dev', 'pos_test'],
): Promise<void> {
  assertLocalDatabase(ownerUrl, allowed);
  const client = new Client({
    connectionString: ownerUrl,
    application_name: 'pos-reset',
  });
  await client.connect();
  try {
    await client.query('drop schema if exists pos cascade');
    await client.query('drop schema if exists pos_meta cascade');
    await client.query('drop schema if exists pos_auth cascade');
  } finally {
    await client.end();
  }
  await runMigrations(ownerUrl);
}

if (require.main === module) {
  loadDotEnv();
  const url = requireEnv('MIGRATIONS_URL');
  const { database } = assertLocalDatabase(url, ['pos_dev', 'pos_test']);
  resetDatabase(url)
    .then(() => console.log(`Base ${database} reiniciada y migrada.`))
    .catch((error: unknown) => {
      console.error(
        'No se pudo reiniciar la base:',
        error instanceof Error ? error.message : error,
      );
      process.exitCode = 1;
    });
}
