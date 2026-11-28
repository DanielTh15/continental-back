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

/** Nombre de la restricción que falló (p. ej. 'products_name_uq'), para explicar el choque. */
export function pgConstraint(error: unknown): string | undefined {
  for (
    let e = error as { constraint?: unknown; cause?: unknown } | undefined;
    e;
    e = e.cause as typeof e
  ) {
    if (typeof e.constraint === 'string') return e.constraint;
  }
  return undefined;
}

interface Context {
  tenantId?: string;
  userId?: string | null;
  platform?: boolean;
}

/**
 * Transacción con el contexto de RLS (`app.tenant_id`, `app.user_id`, `app.platform`), válido solo
 * dentro de la transacción. Reintenta una vez ante un conflicto de concurrencia.
 * Nunca esperes una llamada HTTP ni a un usuario aquí dentro.
 */
async function withContext<T>(
  db: Database,
  ctx: Context,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const run = () =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.tenant_id', ${ctx.tenantId ?? ''}, true),
                   set_config('app.user_id', ${ctx.userId ?? ''}, true),
                   set_config('app.platform', ${ctx.platform ? 'on' : ''}, true)`,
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

/** Operaciones de un restaurante: solo ve y toca lo de ese restaurante. */
export function inTenant<T>(
  db: Database,
  scope: TenantScope,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return withContext(
    db,
    { tenantId: scope.tenantId, userId: scope.userId },
    fn,
  );
}

/**
 * Operaciones del super administrador sobre la plataforma (restaurantes, sus administradores,
 * soporte). Úsala SOLO detrás de la política `platform` (AccessPolicy).
 */
export function inPlatform<T>(
  db: Database,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return withContext(db, { userId, platform: true }, fn);
}

/** Operaciones de una persona sobre sí misma (cambiar su clave), sin restaurante. */
export function asUser<T>(
  db: Database,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return withContext(db, { userId }, fn);
}
