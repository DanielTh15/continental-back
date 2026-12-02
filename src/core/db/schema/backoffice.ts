import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { cop, createdAt, id, isActive, pos, tenantRef } from './common';
import { tenants, users } from './platform';

/*
 * Gastos y nómina (Fase 6). Nada se borra: un gasto se anula con motivo; la nómina es un libro.
 * Lo que se paga «de la caja» también queda como salida en el turno abierto (cash_movements).
 */

export const EXPENSE_CATEGORIES = [
  'Insumos',
  'Servicios',
  'Arriendo',
  'Mantenimiento',
  'Transporte',
  'Aseo',
  'Otros',
] as const;

export const expenses = pos.table(
  'expenses',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    category: text().notNull(),
    description: text().notNull(),
    amountCop: cop().notNull(),
    /** CAJA: sale del efectivo del turno abierto. OTRO: banco, tarjeta, bolsillo del dueño. */
    paidFrom: text().notNull(),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    voidedAt: timestamp({ withTimezone: true }),
    voidedBy: uuid().references(() => users.id),
    voidReason: text(),
    /** Jornada en papel (modo contingencia) que creó este registro. */
    contingencyDayId: uuid(),
  },
  (t) => [
    index('expenses_created_idx').on(t.tenantId, t.createdAt),
    check('expenses_amount', sql`${t.amountCop} > 0`),
    check('expenses_paid_from', sql`${t.paidFrom} in ('CAJA', 'OTRO')`),
    check(
      'expenses_void',
      sql`(${t.voidedAt} is null) = (${t.voidReason} is null)`,
    ),
  ],
);

export const employees = pos.table(
  'employees',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    name: text().notNull(),
    position: text().notNull().default(''),
    /** Pago por día trabajado. */
    dailyPayCop: cop().notNull().default(0),
    isActive: isActive(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('employees_id_tenant').on(t.id, t.tenantId),
    check('employees_pay', sql`${t.dailyPayCop} >= 0`),
    check(
      'employees_name_len',
      sql`char_length(btrim(${t.name})) between 1 and 60`,
    ),
  ],
);

export const PAYROLL_KINDS = ['PAGO', 'ADELANTO', 'DESCUENTO'] as const;

/**
 * Libro de nómina: PAGO (lo que se le entregó por días y bonos), ADELANTO (plata prestada o
 * adelantada: aumenta lo que debe) y DESCUENTO (lo que se le descontó de un pago: baja la deuda).
 * Saldo que debe el empleado = adelantos − descuentos.
 */
export const payrollEntries = pos.table(
  'payroll_entries',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    employeeId: uuid().notNull(),
    kind: text().notNull(),
    amountCop: cop().notNull(),
    days: integer(),
    note: text(),
    paidFrom: text().notNull().default('OTRO'),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('payroll_employee_idx').on(t.employeeId, t.createdAt),
    foreignKey({
      name: 'payroll_entries_employee_id_fk',
      columns: [t.employeeId, t.tenantId],
      foreignColumns: [employees.id, employees.tenantId],
    }),
    check(
      'payroll_entries_kind',
      sql`${t.kind} in ('PAGO', 'ADELANTO', 'DESCUENTO')`,
    ),
    check('payroll_entries_amount', sql`${t.amountCop} > 0`),
    check('payroll_entries_paid_from', sql`${t.paidFrom} in ('CAJA', 'OTRO')`),
  ],
);
