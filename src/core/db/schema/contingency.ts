import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { cop, createdAt, id, pos, tenantRef } from './common';
import { tenants, users } from './platform';

/*
 * Modo contingencia (solo administrador). Cuando la app no está (sin luz, sin internet, falla), el
 * día se lleva en papel. Después el administrador digita la «jornada en papel»: primero queda como
 * borrador (se puede corregir) y al cargarla se crean, con la fecha y hora del papel, el turno de
 * caja ya cerrado, los pedidos cobrados, las entradas y salidas de efectivo, los gastos y los
 * movimientos de inventario. Todo lo creado queda marcado con `contingency_day_id`.
 */

/** DESCARTADA: un borrador que se botó (nada se borra de la base). */
export const CONTINGENCY_STATUSES = [
  'BORRADOR',
  'CARGADA',
  'DESCARTADA',
] as const;

export const contingencyDays = pos.table(
  'contingency_days',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    /** Número consecutivo por restaurante (Jornada 1, 2…). */
    number: integer().notNull(),
    status: text().notNull().default('BORRADOR'),
    /** Día de la jornada (hora de Colombia). */
    day: date({ mode: 'string' }).notNull(),
    /** Hora de apertura y cierre de la caja en papel. */
    openedAt: timestamp({ withTimezone: true }).notNull(),
    closedAt: timestamp({ withTimezone: true }).notNull(),
    openingFloatCop: cop().notNull().default(0),
    /** Efectivo contado al cerrar (lo que dice la hoja de cierre). */
    countedCashCop: cop(),
    notes: text(),
    /** Pedidos, entradas, gastos e inventario digitados (ver contingency.ts del módulo). */
    data: jsonb()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    loadedBy: uuid().references(() => users.id),
    loadedAt: timestamp({ withTimezone: true }),
    /** El turno de caja que se creó al cargarla. */
    shiftId: uuid(),
  },
  (t) => [
    index('contingency_days_day_idx').on(t.tenantId, t.day),
    check(
      'contingency_days_status',
      sql`${t.status} in ('BORRADOR', 'CARGADA', 'DESCARTADA')`,
    ),
    check(
      'contingency_days_loaded',
      sql`(${t.status} = 'CARGADA') = (${t.loadedAt} is not null)`,
    ),
    check('contingency_days_hours', sql`${t.closedAt} >= ${t.openedAt}`),
    check('contingency_days_float', sql`${t.openingFloatCop} >= 0`),
  ],
);
