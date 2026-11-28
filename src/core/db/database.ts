import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, types } from 'pg';

/**
 * `bigint` (int8) llega del driver como texto. El dinero (pesos enteros) y los conteos caben
 * exactos en un `number` hasta 9e15: se convierte, y si algún valor no cabe se falla en voz alta
 * en lugar de redondear en silencio.
 */
export function parseInt8(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(
      `Valor bigint fuera del rango seguro de JavaScript: ${value}`,
    );
  }
  return n;
}
types.setTypeParser(types.builtins.INT8, parseInt8);

/** Base inyectada en la API: Drizzle sobre un Pool de pg (`db.$client`). */
export type Database = NodePgDatabase & { $client: Pool };

export interface DatabaseHandle {
  db: Database;
  pool: Pool;
}

export function createPool(
  connectionString: string,
  applicationName = 'pos-api',
): Pool {
  return new Pool({
    connectionString,
    application_name: applicationName,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    // Sesión en UTC: la hora local (America/Bogota) se calcula siempre de forma explícita.
    options: '-c TimeZone=UTC',
  });
}

export function createDatabase(
  connectionString: string,
  applicationName?: string,
): DatabaseHandle {
  const pool = createPool(connectionString, applicationName);
  return { pool, db: drizzle({ client: pool }) };
}
