import { index, jsonb, text, timestamp } from 'drizzle-orm/pg-core';
import { snakeCase } from 'drizzle-orm/pg-core';

/**
 * Esquema `pos_auth`: infraestructura de sesión (refresh tokens), no datos de un restaurante.
 * Va aparte de `pos` porque se usa antes de saber de qué restaurante es la persona (al renovar).
 * La API lee, inserta y actualiza; nunca borra. Solo se guarda el SHA-256 del token, nunca el token.
 */
export const posAuth = snakeCase.schema('pos_auth');

export const refreshTokens = posAuth.table(
  'refresh_tokens',
  {
    /** SHA-256 del token. */
    id: text().primaryKey(),
    familyId: text().notNull(),
    /** Texto (no uuid): el contrato del almacén admite cualquier identificador. */
    userId: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    familyExpiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    claims: jsonb(),
  },
  (t) => [
    index('refresh_tokens_family_idx').on(t.familyId),
    index('refresh_tokens_user_idx').on(t.userId),
  ],
);

export const revokedRefreshFamilies = posAuth.table(
  'revoked_refresh_families',
  {
    familyId: text().primaryKey(),
    revokedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
);
