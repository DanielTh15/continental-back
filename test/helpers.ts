import { createDatabase, type DatabaseHandle } from '../src/core/db/database';

/** Conexión como la API (pos_app, con RLS). */
export const appDb = (): DatabaseHandle =>
  createDatabase(requireTestEnv('DATABASE_URL'), 'pos-test-app');

/** Conexión como dueño (pos_owner, sin RLS): solo para preparar datos y revisar la base. */
export const ownerDb = (): DatabaseHandle =>
  createDatabase(requireTestEnv('MIGRATIONS_URL'), 'pos-test-owner');

function requireTestEnv(name: 'DATABASE_URL' | 'MIGRATIONS_URL'): string {
  const v = process.env[name];
  if (!v || !/\/pos_test(\?|$)/.test(v))
    throw new Error(`${name} de pruebas debe apuntar a pos_test`);
  return v;
}
