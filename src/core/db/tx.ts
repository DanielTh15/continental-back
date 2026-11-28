import { sql } from 'drizzle-orm';
import type { Database } from './database';

export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface TenantScope {
  tenantId: string;
  userId?: string | null;
}

const RETRYABLE = new Set(['40001', '40P01']); // serialization_failure, deadlock_detected

export function pgErrorCode(error: unknown): string | undefined {
  for (
    let e = error as { code?: unknown; cause?: unknown } | undefined;
    e;
    e = e.cause as typeof e
  ) {
    if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code))
      return e.code;
  }
  return undefined;
}

/**
 * Transacción con el contexto del restaurante para RLS (`app.tenant_id`, `app.user_id`),
 * válido solo dentro de la transacción. Reintenta una vez ante un conflicto de concurrencia.
 * Nunca esperes una llamada HTTP ni a un usuario aquí dentro.
 */
export async function inTenant<T>(
  db: Database,
  scope: TenantScope,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const run = () =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.tenant_id', ${scope.tenantId}, true), set_config('app.user_id', ${scope.userId ?? ''}, true)`,
      );
      return fn(tx);
    });
  try {
    return await run();
  } catch (error) {
    const code = pgErrorCode(error);
    if (code && RETRYABLE.has(code)) return run();
    throw error;
  }
}
