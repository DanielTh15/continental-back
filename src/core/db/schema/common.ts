import { snakeCase } from 'drizzle-orm/pg-core';
import { bigint, boolean, integer, timestamp, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/**
 * Esquema propio `pos` con nombres en snake_case (camelCase en TypeScript).
 * Lo crea y es dueño `pos_owner` (migraciones); la API entra como `pos_app`, que no es dueño:
 * así RLS aplica de verdad.
 */
export const pos = snakeCase.schema('pos');

/** Id uuid v7 generado en la API (core/ids.ts); el default de la base es solo respaldo. */
export const id = () =>
  uuid()
    .primaryKey()
    .default(sql`gen_random_uuid()`);

export const tenantRef = () => uuid().notNull();

export const createdAt = () =>
  timestamp({ withTimezone: true }).notNull().defaultNow();
export const updatedAt = () =>
  timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Dinero: pesos colombianos enteros (sin centavos). Exacto en JS hasta 9e15. */
export const cop = () => bigint({ mode: 'number' });

/** Porcentaje en puntos básicos: 800 = 8,00 %. */
export const bp = () => integer();

export const isActive = () => boolean().notNull().default(true);
export const sortOrder = () => integer().notNull().default(0);

/** Expresión (SQL) de una clave de imagen: un uuid en minúsculas. */
export const UUID_RE =
  "'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'";
