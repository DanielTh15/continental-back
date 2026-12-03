import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, pos, tenantRef } from './common';
import { tenants } from './platform';

/*
 * Códigos de descuento (experimental). El administrador crea un código («CHRISTIAN») con un
 * porcentaje y unos cupos. El cliente lo escribe al pedir desde la carta (mesa o domicilio): cada
 * pedido que lo usa gasta un cupo, y al acabarse los cupos el código deja de servir. Si el pedido
 * se rechaza, el cupo vuelve.
 */
export const discountCodes = pos.table(
  'discount_codes',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    /** En mayúsculas y sin espacios: «CHRISTIAN». */
    code: text().notNull(),
    percent: integer().notNull(),
    maxUses: integer().notNull(),
    usedCount: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    createdBy: uuid(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('discount_codes_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('discount_codes_code_uq').on(t.tenantId, t.code),
    check('discount_codes_percent', sql`${t.percent} between 1 and 100`),
    check(
      'discount_codes_uses',
      sql`${t.maxUses} >= 1 and ${t.usedCount} >= 0 and ${t.usedCount} <= ${t.maxUses}`,
    ),
    check('discount_codes_code', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_-]{2,23}$'`),
  ],
);
