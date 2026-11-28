import { assertLocalDatabase, loadDotEnv, requireEnv } from '../db/tools/env';
import { resetDatabase } from '../db/tools/reset';

/** Antes de las pruebas de integración: pos_test vacía y con todas las migraciones. */
export default async function setup() {
  loadDotEnv();
  const ownerUrl = requireEnv('TEST_MIGRATIONS_URL');
  const appUrl = requireEnv('TEST_DATABASE_URL');
  // Doble seguro: las pruebas jamás tocan pos_dev.
  assertLocalDatabase(ownerUrl, ['pos_test']);
  assertLocalDatabase(appUrl, ['pos_test']);
  await resetDatabase(ownerUrl, ['pos_test']);
}
