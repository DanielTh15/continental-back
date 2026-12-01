import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { cop, createdAt, id, pos, tenantRef, updatedAt } from './common';
import { tenants, users } from './platform';

/*
 * Puntos Continental (fidelización). Reglas:
 *  - El cliente se registra en la carta (nombre, celular, dirección y un PIN de 4 dígitos); sin
 *    SMS por ahora. Sus puntos son del restaurante: cada restaurante tiene sus clientes.
 *  - Los movimientos no se editan ni se borran: el saldo es la suma (con vencimiento por orden de
 *    llegada: se gastan primero los puntos más viejos).
 *  - Para acumular o canjear, el cliente muestra un código que vence en minutos (QR o 8 letras).
 */

/** Reglas de los puntos de cada restaurante (Administración → Puntos Continental). */
export const loyaltySettings = pos.table(
  'loyalty_settings',
  {
    tenantId: uuid()
      .primaryKey()
      .references(() => tenants.id),
    enabled: boolean().notNull().default(false),
    /** Pesos pagados por cada punto que se gana (1 punto por cada $1.000). */
    copPerPoint: cop().notNull().default(1000),
    /** Lo que vale un punto al canjearlo ($10 de descuento). */
    pointValueCop: cop().notNull().default(10),
    /** Meses que dura un punto; 0 = no vencen. */
    expiryMonths: integer().notNull().default(12),
    /** Mínimo de puntos para canjear. */
    minRedeemPoints: integer().notNull().default(100),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'loyalty_settings_ranges',
      sql`${t.copPerPoint} between 1 and 1000000 and ${t.pointValueCop} between 1 and 100000
        and ${t.expiryMonths} between 0 and 120 and ${t.minRedeemPoints} between 1 and 1000000`,
    ),
  ],
);

export const customers = pos.table(
  'customers',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    name: text().notNull(),
    /** Solo dígitos, 10 (celular colombiano). */
    phone: text().notNull(),
    address: text(),
    pinHash: text().notNull(),
    isActive: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('customers_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('customers_phone_uq').on(t.tenantId, t.phone),
    check('customers_phone', sql`${t.phone} ~ '^3[0-9]{9}$'`),
    check(
      'customers_name_len',
      sql`char_length(btrim(${t.name})) between 2 and 80`,
    ),
    check('customers_address_len', sql`char_length(${t.address}) <= 160`),
  ],
);

/** Sesión del cliente en su celular (el token va guardado en el teléfono; aquí solo su hash). */
export const customerSessions = pos.table(
  'customer_sessions',
  {
    tokenHash: text().notNull(),
    tenantId: tenantRef().references(() => tenants.id),
    customerId: uuid().notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Al salir la sesión se cierra (no se borra: la API nunca borra). */
    revokedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.tokenHash] }),
    foreignKey({
      name: 'customer_sessions_customer_id_fk',
      columns: [t.customerId, t.tenantId],
      foreignColumns: [customers.id, customers.tenantId],
    }),
  ],
);

/** Código de un solo uso para canjear (vence en minutos): lo lee la caja con la cámara o a mano. */
export const loyaltyCodes = pos.table(
  'loyalty_codes',
  {
    tenantId: tenantRef().references(() => tenants.id),
    code: text().notNull(),
    customerId: uuid().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.code] }),
    check('loyalty_codes_code', sql`${t.code} ~ '^[A-Z2-9]{8}$'`),
    foreignKey({
      name: 'loyalty_codes_customer_id_fk',
      columns: [t.customerId, t.tenantId],
      foreignColumns: [customers.id, customers.tenantId],
    }),
  ],
);

export const LOYALTY_KINDS = ['ACUMULA', 'CANJE', 'AJUSTE'] as const;

/** Movimientos de puntos (inmutables). Positivos suman, negativos restan. */
export const loyaltyEntries = pos.table(
  'loyalty_entries',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    customerId: uuid().notNull(),
    kind: text().notNull(),
    points: integer().notNull(),
    /** Compra que dio los puntos, o descuento que se aplicó al canjear. */
    amountCop: cop().notNull().default(0),
    /** Vencimiento de los puntos ganados (null: no vencen). */
    expiresAt: timestamp({ withTimezone: true }),
    note: text(),
    byUserId: uuid().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('loyalty_entries_customer_idx').on(t.customerId, t.createdAt),
    foreignKey({
      name: 'loyalty_entries_customer_id_fk',
      columns: [t.customerId, t.tenantId],
      foreignColumns: [customers.id, customers.tenantId],
    }),
    foreignKey({
      name: 'loyalty_entries_by_user_fk',
      columns: [t.byUserId],
      foreignColumns: [users.id],
    }),
    check(
      'loyalty_entries_kind',
      sql`${t.kind} in ('ACUMULA', 'CANJE', 'AJUSTE')`,
    ),
    check(
      'loyalty_entries_sign',
      sql`(${t.kind} = 'ACUMULA' and ${t.points} > 0) or (${t.kind} = 'CANJE' and ${t.points} < 0) or (${t.kind} = 'AJUSTE' and ${t.points} <> 0)`,
    ),
    check('loyalty_entries_note_len', sql`char_length(${t.note}) <= 140`),
  ],
);
