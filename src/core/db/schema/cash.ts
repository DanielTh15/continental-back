import { sql } from 'drizzle-orm';
import {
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
import { cop, createdAt, id, pos, tenantRef } from './common';
import { paymentMethods } from './catalog';
import { orders } from './orders';
import { branches, tenants, users } from './platform';

/*
 * Caja (Fase 4). Reglas:
 *  - Un turno abierto por sede. Se abre con una base; se cierra A CIEGAS (el cajero cuenta sin ver
 *    lo esperado). Si la diferencia pasa la tolerancia, queda por aprobar por un administrador.
 *  - Un turno cerrado no se reabre. Los pagos y movimientos no se borran: se anulan con motivo.
 *  - Efectivo esperado = base + pagos en efectivo − devueltas (ya descontadas) + entradas − salidas.
 */

export const SHIFT_STATUSES = [
  'OPEN',
  'PENDIENTE_APROBACION',
  'CLOSED',
] as const;

export const cashShifts = pos.table(
  'cash_shifts',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    branchId: uuid().notNull(),
    number: integer().notNull(),
    status: text().notNull().default('OPEN'),
    openedBy: uuid()
      .notNull()
      .references(() => users.id),
    openedAt: createdAt(),
    openingFloatCop: cop().notNull(),
    closedBy: uuid().references(() => users.id),
    closedAt: timestamp({ withTimezone: true }),
    countedCashCop: cop(),
    expectedCashCop: cop(),
    differenceCop: cop(),
    closeNotes: text(),
    approvedBy: uuid().references(() => users.id),
    approvedAt: timestamp({ withTimezone: true }),
    approvalNotes: text(),
    /** Jornada en papel (modo contingencia) que creó este registro. */
    contingencyDayId: uuid(),
  },
  (t) => [
    unique('cash_shifts_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('cash_shifts_number_uq').on(t.tenantId, t.number),
    // Un solo turno abierto por sede.
    uniqueIndex('cash_shifts_open_uq')
      .on(t.branchId)
      .where(sql`${t.status} = 'OPEN'`),
    foreignKey({
      name: 'cash_shifts_branch_id_fk',
      columns: [t.branchId, t.tenantId],
      foreignColumns: [branches.id, branches.tenantId],
    }),
    check(
      'cash_shifts_status',
      sql`${t.status} in ('OPEN', 'PENDIENTE_APROBACION', 'CLOSED')`,
    ),
    check('cash_shifts_float', sql`${t.openingFloatCop} >= 0`),
    check(
      'cash_shifts_closed_data',
      sql`(${t.status} = 'OPEN') = (${t.closedAt} is null) and (${t.closedAt} is null) = (${t.countedCashCop} is null)`,
    ),
  ],
);

/** Conteo del cierre por billete y moneda. */
export const cashCounts = pos.table(
  'cash_counts',
  {
    tenantId: tenantRef().references(() => tenants.id),
    shiftId: uuid().notNull(),
    denominationCop: integer().notNull(),
    qty: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.shiftId, t.denominationCop] }),
    foreignKey({
      name: 'cash_counts_shift_id_fk',
      columns: [t.shiftId, t.tenantId],
      foreignColumns: [cashShifts.id, cashShifts.tenantId],
    }),
    check(
      'cash_counts_values',
      sql`${t.denominationCop} > 0 and ${t.qty} between 0 and 100000`,
    ),
  ],
);

export const payments = pos.table(
  'payments',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    orderId: uuid().notNull(),
    shiftId: uuid().notNull(),
    methodId: uuid().notNull(),
    /** Lo que abona a la cuenta (sin propina). */
    amountCop: cop().notNull(),
    tipCop: cop().notNull().default(0),
    /** Comisión del medio (datáfono, Nequi...) sobre monto + propina. */
    feeCop: cop().notNull().default(0),
    /** Efectivo: con cuánto pagó y cuánto se devolvió. */
    tenderedCop: cop(),
    changeCop: cop(),
    reference: text(),
    /** Clave de idempotencia del cobro (el mismo cobro enviado dos veces entra una vez). */
    requestKey: uuid().notNull(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    voidedAt: timestamp({ withTimezone: true }),
    voidedBy: uuid().references(() => users.id),
    authorizedBy: uuid().references(() => users.id),
    voidReason: text(),
  },
  (t) => [
    index('payments_order_idx').on(t.orderId),
    index('payments_shift_idx').on(t.shiftId),
    index('payments_request_idx').on(t.tenantId, t.requestKey),
    foreignKey({
      name: 'payments_order_id_fk',
      columns: [t.orderId, t.tenantId],
      foreignColumns: [orders.id, orders.tenantId],
    }),
    foreignKey({
      name: 'payments_shift_id_fk',
      columns: [t.shiftId, t.tenantId],
      foreignColumns: [cashShifts.id, cashShifts.tenantId],
    }),
    foreignKey({
      name: 'payments_method_id_fk',
      columns: [t.methodId, t.tenantId],
      foreignColumns: [paymentMethods.id, paymentMethods.tenantId],
    }),
    check(
      'payments_amounts',
      sql`${t.amountCop} >= 0 and ${t.tipCop} >= 0 and ${t.amountCop} + ${t.tipCop} > 0 and ${t.feeCop} >= 0`,
    ),
    check(
      'payments_cash',
      sql`${t.changeCop} is null or (${t.tenderedCop} is not null and ${t.tenderedCop} = ${t.amountCop} + ${t.tipCop} + ${t.changeCop} and ${t.changeCop} >= 0)`,
    ),
    check(
      'payments_void',
      sql`(${t.voidedAt} is null) = (${t.voidReason} is null)`,
    ),
  ],
);

/** Entradas y salidas de efectivo del turno (gastos de caja, adelantos, cambio que trae el dueño). */
export const cashMovements = pos.table(
  'cash_movements',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    shiftId: uuid().notNull(),
    direction: text().notNull(),
    amountCop: cop().notNull(),
    reason: text().notNull(),
    /** MANUAL, GASTO, NOMINA o ADELANTO (Fase 6 enlaza el gasto o el pago). */
    source: text().notNull().default('MANUAL'),
    sourceId: uuid(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('cash_movements_shift_idx').on(t.shiftId),
    foreignKey({
      name: 'cash_movements_shift_id_fk',
      columns: [t.shiftId, t.tenantId],
      foreignColumns: [cashShifts.id, cashShifts.tenantId],
    }),
    check('cash_movements_direction', sql`${t.direction} in ('IN', 'OUT')`),
    check('cash_movements_amount', sql`${t.amountCop} > 0`),
    check(
      'cash_movements_source',
      sql`${t.source} in ('MANUAL', 'GASTO', 'NOMINA', 'ADELANTO')`,
    ),
    check(
      'cash_movements_reason_len',
      sql`char_length(btrim(${t.reason})) between 3 and 140`,
    ),
  ],
);
