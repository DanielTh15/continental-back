import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, pos, tenantRef } from './common';
import { diningTables } from './catalog';
import { tenants } from './platform';

/*
 * Reservas (experimental). El cliente reserva desde la carta, con anticipación: día, hora, número
 * de personas y una mesa libre a esa hora. El personal la confirma, la cancela, marca que llegó
 * o que no vino. Una mesa no puede tener dos reservas vivas que se crucen en el tiempo.
 */

export const RESERVATION_STATUSES = [
  'PENDIENTE',
  'CONFIRMADA',
  'LLEGO',
  'CANCELADA',
  'NO_VINO',
] as const;

/** Las que ocupan la mesa: las demás ya no cuentan para la disponibilidad. */
export const LIVE_RESERVATION_STATUSES = ['PENDIENTE', 'CONFIRMADA'] as const;

export const reservations = pos.table(
  'reservations',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    tableId: uuid().notNull(),
    /** Número corto para hablar de ella por teléfono (R-12). */
    number: integer().notNull(),
    customerName: text().notNull(),
    phone: text().notNull(),
    partySize: integer().notNull(),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
    status: text().notNull().default('PENDIENTE'),
    notes: text(),
    /** Clave que manda el celular: reintentar no duplica la reserva. */
    clientKey: uuid().notNull(),
    decidedBy: uuid(),
    decidedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('reservations_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('reservations_client_key_uq').on(t.tenantId, t.clientKey),
    uniqueIndex('reservations_number_uq').on(t.tenantId, t.number),
    index('reservations_starts_idx').on(t.tenantId, t.startsAt),
    foreignKey({
      name: 'reservations_table_id_fk',
      columns: [t.tableId, t.tenantId],
      foreignColumns: [diningTables.id, diningTables.tenantId],
    }),
    check(
      'reservations_status',
      sql`${t.status} in ('PENDIENTE', 'CONFIRMADA', 'LLEGO', 'CANCELADA', 'NO_VINO')`,
    ),
    check('reservations_times', sql`${t.endsAt} > ${t.startsAt}`),
    check('reservations_party', sql`${t.partySize} between 1 and 50`),
    check(
      'reservations_texts',
      sql`char_length(${t.customerName}) between 2 and 80 and char_length(${t.phone}) <= 20 and (${t.notes} is null or char_length(${t.notes}) <= 200)`,
    ),
  ],
);
