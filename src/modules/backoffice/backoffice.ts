import {
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { Responde } from '../../core/api/responde';
import { AccessPolicy } from '../../core/auth/access.policy';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import {
  cashShifts,
  EXPENSE_CATEGORIES,
  employees,
  expenses,
  inventoryMoves,
  orderLines,
  orders,
  paymentMethods,
  payments,
  payrollEntries,
  users,
} from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import { CashModule } from '../cash/cash.controller';
import { CashService } from '../cash/cash.service';
import { uuidParam } from '../platform/platform.schemas';
import { Avisa } from '../realtime/realtime';

/*
 * Fase 6: gastos, nómina y resumen del negocio. Lo pagado «de la caja» sale como movimiento del
 * turno abierto (así el cierre cuadra); lo pagado de otro lado solo queda en el informe.
 */

// ---- Contrato ---------------------------------------------------------------------------------

const id = z.string().uuid('Identificador inválido');
const pesos = (msg: string) =>
  z
    .number({ message: msg })
    .int('Solo pesos enteros')
    .min(1, 'Debe ser mayor que cero')
    .max(100_000_000, 'El valor es demasiado alto');
const paidFrom = z.enum(['CAJA', 'OTRO'], {
  message: 'Elige si sale de la caja o de otro lado',
});
const text = (min: number, max: number, msg: string) =>
  z.string({ message: msg }).trim().min(min, msg).max(max);

export const expenseInputSchema = z.object({
  category: z.enum(EXPENSE_CATEGORIES, { message: 'Elige una categoría' }),
  description: text(3, 200, 'Escribe en qué se gastó (mínimo 3 letras)'),
  amountCop: pesos('Escribe el valor'),
  paidFrom,
});
export const voidSchema = z.object({
  reason: text(3, 200, 'Escribe el motivo (mínimo 3 letras)'),
});
export const employeeInputSchema = z.object({
  name: text(1, 60, 'Escribe el nombre'),
  position: z.string().trim().max(40).default(''),
  dailyPayCop: z
    .number({ message: 'Escribe el pago por día' })
    .int('Solo pesos enteros')
    .min(0, 'No puede ser negativo')
    .max(10_000_000),
});
export const employeeUpdateSchema = employeeInputSchema
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .refine(
    (v) => Object.values(v).some((x) => x !== undefined),
    'No hay cambios para guardar',
  );
export const paySchema = z.object({
  employeeId: id,
  days: z
    .number({ message: 'Escribe los días' })
    .int('Solo días enteros')
    .min(0)
    .max(31, 'Máximo 31 días'),
  bonusCop: z.number().int().min(0).max(10_000_000).default(0),
  /** Lo que se descuenta de su deuda (adelantos y préstamos). */
  deductCop: z.number().int().min(0).max(10_000_000).default(0),
  paidFrom,
  note: z.string().trim().max(200).nullable().optional(),
});
export const advanceSchema = z.object({
  employeeId: id,
  amountCop: pesos('Escribe el valor'),
  paidFrom,
  note: z.string().trim().max(200).nullable().optional(),
});
const rangeQuery = z.object({
  from: z.string().date('Fecha inválida').optional(),
  to: z.string().date('Fecha inválida').optional(),
});
type ExpenseInput = z.infer<typeof expenseInputSchema>;
type EmployeeInput = z.infer<typeof employeeInputSchema>;
type EmployeeUpdate = z.infer<typeof employeeUpdateSchema>;
type PayInput = z.infer<typeof paySchema>;
type AdvanceInput = z.infer<typeof advanceSchema>;
type Range = z.infer<typeof rangeQuery>;

export const expenseViewSchema = z
  .object({
    id,
    category: z.string(),
    description: z.string(),
    amountCop: z.number().int(),
    paidFrom: z.string(),
    createdBy: z.string(),
    createdAt: z.string(),
    voidReason: z.string().nullable(),
  })
  .meta({ id: 'Expense' });
export const employeeViewSchema = z
  .object({
    id,
    name: z.string(),
    position: z.string(),
    dailyPayCop: z.number().int(),
    isActive: z.boolean(),
    /** Lo que debe por adelantos y préstamos. */
    debtCop: z.number().int(),
    lastPaidAt: z.string().nullable(),
  })
  .meta({ id: 'Employee' });
export const payrollEntryViewSchema = z
  .object({
    id,
    employeeName: z.string(),
    kind: z.enum(['PAGO', 'ADELANTO', 'DESCUENTO']),
    amountCop: z.number().int(),
    days: z.number().int().nullable(),
    note: z.string().nullable(),
    paidFrom: z.string(),
    createdAt: z.string(),
  })
  .meta({ id: 'PayrollEntry' });
const money = z.number().int();
export const summarySchema = z
  .object({
    from: z.string(),
    to: z.string(),
    salesCop: money,
    ordersCount: money,
    avgTicketCop: money,
    tipsCop: money,
    discountsCop: money,
    feesCop: money,
    byMethod: z.array(z.object({ name: z.string(), amountCop: money })),
    costOfSalesCop: money,
    expensesCop: money,
    expensesByCategory: z.array(
      z.object({ category: z.string(), amountCop: money }),
    ),
    payrollCop: money,
    /** Ventas − costo de insumos − gastos − nómina − comisiones. */
    profitCop: money,
    voids: z.array(
      z.object({ name: z.string(), lines: money, amountCop: money }),
    ),
    topProducts: z.array(
      z.object({ name: z.string(), qty: money, amountCop: money }),
    ),
    byHour: z.array(z.object({ hour: money, amountCop: money })),
    alerts: z.array(z.string()),
  })
  .meta({ id: 'BusinessSummary' });

// ---- Servicio ---------------------------------------------------------------------------------

/** Rango en días (zona de Colombia): por defecto, hoy. `to` incluye el día completo. */
function rangeOf(q: Range) {
  const today = new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
  const from = q.from ?? today;
  const to = q.to ?? from;
  if (to < from)
    throw new BusinessError(
      'RANGO_INVALIDO',
      'La fecha final es antes que la inicial.',
      422,
    );
  return {
    from,
    to,
    start: new Date(`${from}T00:00:00-05:00`),
    end: new Date(new Date(`${to}T00:00:00-05:00`).getTime() + 86_400_000),
  };
}

@Injectable()
export class BackofficeService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly cash: CashService,
  ) {}

  private run<T>(fn: (tx: Tx, tenantId: string, userId: string) => Promise<T>) {
    const scope = tenantScopeOf(this.auth.requireUser());
    return inTenant(this.db, scope, (tx) =>
      fn(tx, scope.tenantId, scope.userId!),
    );
  }

  // Gastos

  expenses(q: Range) {
    return this.run(async (tx, tenantId) => {
      const r = rangeOf(q);
      const rows = await tx
        .select({
          id: expenses.id,
          category: expenses.category,
          description: expenses.description,
          amountCop: expenses.amountCop,
          paidFrom: expenses.paidFrom,
          createdBy: users.fullName,
          createdAt: expenses.createdAt,
          voidReason: expenses.voidReason,
        })
        .from(expenses)
        .innerJoin(users, eq(users.id, expenses.createdBy))
        .where(
          and(
            eq(expenses.tenantId, tenantId),
            gte(expenses.createdAt, r.start),
            lt(expenses.createdAt, r.end),
          ),
        )
        .orderBy(desc(expenses.createdAt));
      return {
        expenses: rows.map((e) => ({
          ...e,
          createdAt: e.createdAt.toISOString(),
        })),
      };
    });
  }

  addExpense(body: ExpenseInput) {
    return this.run(async (tx, tenantId, userId) => {
      const expenseId = newId();
      await tx.insert(expenses).values({
        id: expenseId,
        tenantId,
        ...body,
        createdBy: userId,
      });
      if (body.paidFrom === 'CAJA')
        await this.cash.addMovementIn(tx, tenantId, userId, {
          direction: 'OUT',
          amountCop: body.amountCop,
          reason: `Gasto: ${body.description}`,
          source: 'GASTO',
          sourceId: expenseId,
        });
      return { id: expenseId };
    });
  }

  voidExpense(expenseId: string, reason: string) {
    return this.run(async (tx, tenantId, userId) => {
      const [e] = await tx
        .select()
        .from(expenses)
        .where(eq(expenses.id, expenseId))
        .for('update');
      if (!e)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese gasto.',
          404,
        );
      if (e.voidedAt)
        throw new BusinessError(
          'YA_ANULADO',
          'Ese gasto ya estaba anulado.',
          409,
        );
      await tx
        .update(expenses)
        .set({ voidedAt: new Date(), voidedBy: userId, voidReason: reason })
        .where(eq(expenses.id, expenseId));
      // Lo que salió de la caja vuelve a entrar (en el turno abierto).
      if (e.paidFrom === 'CAJA')
        await this.cash.addMovementIn(tx, tenantId, userId, {
          direction: 'IN',
          amountCop: e.amountCop,
          reason: `Anulación de gasto: ${e.description}`,
          source: 'GASTO',
          sourceId: e.id,
        });
      return { id: expenseId };
    });
  }

  // Empleados y nómina

  employees() {
    return this.run(async (tx, tenantId) => ({
      employees: await this.employeesOf(tx, tenantId),
    }));
  }

  private async employeesOf(tx: Tx, tenantId: string) {
    const rows = await tx
      .select({
        id: employees.id,
        name: employees.name,
        position: employees.position,
        dailyPayCop: employees.dailyPayCop,
        isActive: employees.isActive,
        debtCop:
          sql<number>`coalesce((select sum(case p.kind when 'ADELANTO' then p.amount_cop when 'DESCUENTO' then -p.amount_cop else 0 end) from pos.payroll_entries p where p.employee_id = "employees"."id"), 0)::bigint`.mapWith(
            Number,
          ),
        lastPaidAt: sql<Date | null>`(select max(p.created_at) from pos.payroll_entries p where p.employee_id = "employees"."id" and p.kind = 'PAGO')`,
      })
      .from(employees)
      .where(eq(employees.tenantId, tenantId))
      .orderBy(employees.name);
    return rows.map((r) => ({
      ...r,
      lastPaidAt: r.lastPaidAt ? new Date(r.lastPaidAt).toISOString() : null,
    }));
  }

  addEmployee(body: EmployeeInput) {
    return this.run(async (tx, tenantId) => {
      await tx.insert(employees).values({ id: newId(), tenantId, ...body });
      return { employees: await this.employeesOf(tx, tenantId) };
    });
  }

  updateEmployee(employeeId: string, body: EmployeeUpdate) {
    return this.run(async (tx, tenantId) => {
      const rows = await tx
        .update(employees)
        .set(body)
        .where(eq(employees.id, employeeId))
        .returning({ id: employees.id });
      if (!rows.length)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese empleado.',
          404,
        );
      return { employees: await this.employeesOf(tx, tenantId) };
    });
  }

  private async employee(tx: Tx, tenantId: string, employeeId: string) {
    const list = await this.employeesOf(tx, tenantId);
    const e = list.find((x) => x.id === employeeId);
    if (!e)
      throw new BusinessError(
        'NO_ENCONTRADO',
        'No encontramos ese empleado.',
        404,
      );
    return e;
  }

  /** Pago: días × pago diario + bono − descuento de su deuda. */
  pay(body: PayInput) {
    return this.run(async (tx, tenantId, userId) => {
      // Un pago a la vez por empleado: el saldo de la deuda no se descuenta dos veces.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${body.employeeId}, 44))`,
      );
      const e = await this.employee(tx, tenantId, body.employeeId);
      if (body.deductCop > e.debtCop)
        throw new BusinessError(
          'DESCUENTO_MAYOR',
          `${e.name} solo debe ${e.debtCop.toLocaleString('es-CO')}: no se le puede descontar más.`,
          422,
        );
      const gross = body.days * e.dailyPayCop + body.bonusCop;
      const net = gross - body.deductCop;
      if (net < 0)
        throw new BusinessError(
          'PAGO_NEGATIVO',
          'El descuento es mayor que el pago.',
          422,
        );
      if (net === 0 && body.deductCop === 0)
        throw new BusinessError(
          'PAGO_VACIO',
          'No hay nada que pagar: escribe los días o un bono.',
          422,
        );
      const note =
        body.note ??
        `${body.days} día${body.days === 1 ? '' : 's'}${body.bonusCop ? ` + bono ${body.bonusCop.toLocaleString('es-CO')}` : ''}`;
      if (net > 0)
        await tx.insert(payrollEntries).values({
          id: newId(),
          tenantId,
          employeeId: e.id,
          kind: 'PAGO',
          amountCop: net,
          days: body.days,
          note,
          paidFrom: body.paidFrom,
          createdBy: userId,
        });
      if (body.deductCop > 0)
        await tx.insert(payrollEntries).values({
          id: newId(),
          tenantId,
          employeeId: e.id,
          kind: 'DESCUENTO',
          amountCop: body.deductCop,
          note: 'Descontado del pago',
          paidFrom: 'OTRO',
          createdBy: userId,
        });
      if (net > 0 && body.paidFrom === 'CAJA')
        await this.cash.addMovementIn(tx, tenantId, userId, {
          direction: 'OUT',
          amountCop: net,
          reason: `Nómina: ${e.name} (${note})`,
          source: 'NOMINA',
          sourceId: e.id,
        });
      return { employees: await this.employeesOf(tx, tenantId) };
    });
  }

  advance(body: AdvanceInput) {
    return this.run(async (tx, tenantId, userId) => {
      const e = await this.employee(tx, tenantId, body.employeeId);
      await tx.insert(payrollEntries).values({
        id: newId(),
        tenantId,
        employeeId: e.id,
        kind: 'ADELANTO',
        amountCop: body.amountCop,
        note: body.note ?? null,
        paidFrom: body.paidFrom,
        createdBy: userId,
      });
      if (body.paidFrom === 'CAJA')
        await this.cash.addMovementIn(tx, tenantId, userId, {
          direction: 'OUT',
          amountCop: body.amountCop,
          reason: `Adelanto: ${e.name}`,
          source: 'ADELANTO',
          sourceId: e.id,
        });
      return { employees: await this.employeesOf(tx, tenantId) };
    });
  }

  payroll(q: Range) {
    return this.run(async (tx, tenantId) => {
      const r = rangeOf(q);
      const rows = await tx
        .select({
          id: payrollEntries.id,
          employeeName: employees.name,
          kind: payrollEntries.kind,
          amountCop: payrollEntries.amountCop,
          days: payrollEntries.days,
          note: payrollEntries.note,
          paidFrom: payrollEntries.paidFrom,
          createdAt: payrollEntries.createdAt,
        })
        .from(payrollEntries)
        .innerJoin(employees, eq(employees.id, payrollEntries.employeeId))
        .where(
          and(
            eq(payrollEntries.tenantId, tenantId),
            gte(payrollEntries.createdAt, r.start),
            lt(payrollEntries.createdAt, r.end),
          ),
        )
        .orderBy(desc(payrollEntries.createdAt));
      return {
        entries: rows.map((e) => ({
          ...e,
          kind: e.kind as 'PAGO' | 'ADELANTO' | 'DESCUENTO',
          createdAt: e.createdAt.toISOString(),
        })),
      };
    });
  }

  // Resumen del negocio

  summary(q: Range) {
    return this.run(async (tx, tenantId) => {
      const r = rangeOf(q);
      const closed = and(
        eq(orders.tenantId, tenantId),
        eq(orders.status, 'CLOSED'),
        gte(orders.closedAt, r.start),
        lt(orders.closedAt, r.end),
      );
      const [sales] = await tx
        .select({
          salesCop:
            sql<number>`coalesce(sum(${orders.totalCop} + ${orders.deliveryFeeCop} - ${orders.discountCop}), 0)`.mapWith(
              Number,
            ),
          ordersCount: sql<number>`count(*)`.mapWith(Number),
          tipsCop: sql<number>`coalesce(sum(${orders.tipCop}), 0)`.mapWith(
            Number,
          ),
          discountsCop:
            sql<number>`coalesce(sum(${orders.discountCop}), 0)`.mapWith(
              Number,
            ),
        })
        .from(orders)
        .where(closed);
      const paid = and(
        eq(payments.tenantId, tenantId),
        isNull(payments.voidedAt),
        gte(payments.createdAt, r.start),
        lt(payments.createdAt, r.end),
      );
      const byMethod = await tx
        .select({
          name: paymentMethods.name,
          amountCop: sql<number>`sum(${payments.amountCop})`.mapWith(Number),
          feesCop: sql<number>`sum(${payments.feeCop})`.mapWith(Number),
        })
        .from(payments)
        .innerJoin(paymentMethods, eq(paymentMethods.id, payments.methodId))
        .where(paid)
        .groupBy(paymentMethods.name)
        .orderBy(desc(sql`sum(${payments.amountCop})`));
      const [cost] = await tx
        .select({
          milli:
            sql<number>`coalesce(sum(case ${inventoryMoves.kind} when 'VENTA' then ${inventoryMoves.costMilli} when 'REVERSA' then -${inventoryMoves.costMilli} else 0 end), 0)`.mapWith(
              Number,
            ),
        })
        .from(inventoryMoves)
        .where(
          and(
            eq(inventoryMoves.tenantId, tenantId),
            gte(inventoryMoves.createdAt, r.start),
            lt(inventoryMoves.createdAt, r.end),
          ),
        );
      const expensesByCategory = await tx
        .select({
          category: expenses.category,
          amountCop: sql<number>`sum(${expenses.amountCop})`.mapWith(Number),
        })
        .from(expenses)
        .where(
          and(
            eq(expenses.tenantId, tenantId),
            isNull(expenses.voidedAt),
            gte(expenses.createdAt, r.start),
            lt(expenses.createdAt, r.end),
          ),
        )
        .groupBy(expenses.category)
        .orderBy(desc(sql`sum(${expenses.amountCop})`));
      const [payroll] = await tx
        .select({
          cop: sql<number>`coalesce(sum(${payrollEntries.amountCop}), 0)`.mapWith(
            Number,
          ),
        })
        .from(payrollEntries)
        .where(
          and(
            eq(payrollEntries.tenantId, tenantId),
            eq(payrollEntries.kind, 'PAGO'),
            gte(payrollEntries.createdAt, r.start),
            lt(payrollEntries.createdAt, r.end),
          ),
        );
      const voids = await tx
        .select({
          name: users.fullName,
          lines: sql<number>`count(*)`.mapWith(Number),
          amountCop: sql<number>`sum(${orderLines.lineTotalCop})`.mapWith(
            Number,
          ),
        })
        .from(orderLines)
        .innerJoin(users, eq(users.id, orderLines.voidedBy))
        .where(
          and(
            eq(orderLines.tenantId, tenantId),
            eq(orderLines.status, 'ANULADO'),
            gte(orderLines.voidedAt, r.start),
            lt(orderLines.voidedAt, r.end),
          ),
        )
        .groupBy(users.fullName)
        .orderBy(desc(sql`count(*)`));
      const lineOfClosed = sql`exists (select 1 from pos.orders o where o.id = "order_lines"."order_id" and o.status = 'CLOSED' and o.closed_at >= ${r.start} and o.closed_at < ${r.end})`;
      const topProducts = await tx
        .select({
          name: sql<string>`${orderLines.productName} || case when ${orderLines.variantName} = 'Único' then '' else ' · ' || ${orderLines.variantName} end`,
          qty: sql<number>`sum(${orderLines.qty})`.mapWith(Number),
          amountCop: sql<number>`sum(${orderLines.lineTotalCop})`.mapWith(
            Number,
          ),
        })
        .from(orderLines)
        .where(
          and(
            eq(orderLines.tenantId, tenantId),
            sql`${orderLines.status} <> 'ANULADO'`,
            lineOfClosed,
          ),
        )
        .groupBy(orderLines.productName, orderLines.variantName)
        .orderBy(desc(sql`sum(${orderLines.qty})`))
        .limit(10);
      const byHour = await tx
        .select({
          hour: sql<number>`extract(hour from ${orders.closedAt} at time zone 'America/Bogota')::int`.mapWith(
            Number,
          ),
          amountCop:
            sql<number>`sum(${orders.totalCop} + ${orders.deliveryFeeCop} - ${orders.discountCop})`.mapWith(
              Number,
            ),
        })
        .from(orders)
        .where(closed)
        .groupBy(sql`1`)
        .orderBy(sql`1`);
      const s = sales!;
      const feesCop = byMethod.reduce((a, m) => a + m.feesCop, 0);
      const costOfSalesCop = Math.round(cost!.milli / 1000);
      const expensesCop = expensesByCategory.reduce(
        (a, e) => a + e.amountCop,
        0,
      );
      const payrollCop = payroll!.cop;

      const alerts: string[] = [];
      const [pending] = await tx
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(cashShifts)
        .where(
          and(
            eq(cashShifts.tenantId, tenantId),
            eq(cashShifts.status, 'PENDIENTE_APROBACION'),
          ),
        );
      if (pending!.n)
        alerts.push(
          `${pending!.n} cierre${pending!.n === 1 ? '' : 's'} de caja por aprobar.`,
        );
      const lowRes = (await tx.execute(sql`
        select count(*)::int as n from pos.ingredients i
        where i.tenant_id = ${tenantId} and i.is_active
          and coalesce((select sum(m.qty) from pos.inventory_moves m where m.ingredient_id = i.id), 0) <= i.min_qty`)) as unknown as {
        rows: { n: number }[];
      };
      const lowN = lowRes.rows[0]?.n ?? 0;
      if (lowN)
        alerts.push(
          `${lowN} insumo${lowN === 1 ? '' : 's'} por debajo del mínimo.`,
        );
      if (s.salesCop > 0 && costOfSalesCop === 0)
        alerts.push(
          'Las ventas no tienen costo de insumos: arma las recetas en Inventario para ver la ganancia real.',
        );
      const voidTotal = voids.reduce((a, v) => a + v.amountCop, 0);
      if (s.salesCop > 0 && voidTotal * 10 > s.salesCop)
        alerts.push(
          'Las anulaciones pasan del 10 % de las ventas: revisa quién anuló.',
        );

      return {
        from: r.from,
        to: r.to,
        salesCop: s.salesCop,
        ordersCount: s.ordersCount,
        avgTicketCop: s.ordersCount
          ? Math.round(s.salesCop / s.ordersCount)
          : 0,
        tipsCop: s.tipsCop,
        discountsCop: s.discountsCop,
        feesCop,
        byMethod: byMethod.map(({ name, amountCop }) => ({ name, amountCop })),
        costOfSalesCop,
        expensesCop,
        expensesByCategory,
        payrollCop,
        profitCop:
          s.salesCop - costOfSalesCop - expensesCop - payrollCop - feesCop,
        voids,
        topProducts,
        byHour,
        alerts,
      };
    });
  }
}

// ---- HTTP ---------------------------------------------------------------------------------------

@Controller('expenses')
export class ExpensesController {
  constructor(private readonly bo: BackofficeService) {}

  /** La caja registra gastos del día; el administrador ve todos y anula. */
  @Get()
  @Can(AccessPolicy, 'cashier')
  @Responde(z.object({ expenses: z.array(expenseViewSchema) }))
  list(@Query({ schema: rangeQuery }) q: Range) {
    return this.bo.expenses(q);
  }

  @Post()
  @Can(AccessPolicy, 'cashier')
  @Avisa('caja')
  @Responde(z.object({ id }), { status: 201 })
  add(@Body({ schema: expenseInputSchema }) body: ExpenseInput) {
    return this.bo.addExpense(body);
  }

  @Post(':id/void')
  @Can(AccessPolicy, 'tenantAdmin')
  @Avisa('caja')
  @Responde(z.object({ id }), { status: 201 })
  void(
    @Param('id', { schema: uuidParam }) expenseId: string,
    @Body({ schema: voidSchema }) body: z.infer<typeof voidSchema>,
  ) {
    return this.bo.voidExpense(expenseId, body.reason);
  }
}

@Controller('payroll')
@Can(AccessPolicy, 'tenantAdmin')
export class PayrollController {
  constructor(private readonly bo: BackofficeService) {}

  @Get('employees')
  @Responde(z.object({ employees: z.array(employeeViewSchema) }))
  employees() {
    return this.bo.employees();
  }

  @Post('employees')
  @Responde(z.object({ employees: z.array(employeeViewSchema) }), {
    status: 201,
  })
  add(@Body({ schema: employeeInputSchema }) body: EmployeeInput) {
    return this.bo.addEmployee(body);
  }

  @Patch('employees/:id')
  @Responde(z.object({ employees: z.array(employeeViewSchema) }))
  update(
    @Param('id', { schema: uuidParam }) employeeId: string,
    @Body({ schema: employeeUpdateSchema }) body: EmployeeUpdate,
  ) {
    return this.bo.updateEmployee(employeeId, body);
  }

  @Post('pay')
  @Avisa('caja')
  @Responde(z.object({ employees: z.array(employeeViewSchema) }), {
    status: 201,
  })
  pay(@Body({ schema: paySchema }) body: PayInput) {
    return this.bo.pay(body);
  }

  @Post('advance')
  @Avisa('caja')
  @Responde(z.object({ employees: z.array(employeeViewSchema) }), {
    status: 201,
  })
  advance(@Body({ schema: advanceSchema }) body: AdvanceInput) {
    return this.bo.advance(body);
  }

  @Get('entries')
  @Responde(z.object({ entries: z.array(payrollEntryViewSchema) }))
  entries(@Query({ schema: rangeQuery }) q: Range) {
    return this.bo.payroll(q);
  }
}

@Controller('reports')
@Can(AccessPolicy, 'tenantAdmin')
export class ReportsController {
  constructor(private readonly bo: BackofficeService) {}

  @Get('summary')
  @Responde(summarySchema)
  summary(@Query({ schema: rangeQuery }) q: Range) {
    return this.bo.summary(q);
  }
}

@Module({
  imports: [CashModule],
  controllers: [ExpensesController, PayrollController, ReportsController],
  providers: [BackofficeService],
})
export class BackofficeModule {}
