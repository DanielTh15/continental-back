import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Module,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { InjectDrizzle } from '@nestjs/drizzle';
import { desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { Responde } from '../../core/api/responde';
import { AccessPolicy } from '../../core/auth/access.policy';
import { tenantScopeOf } from '../../core/auth/principal';
import { mainBranch } from '../../core/db/catalog-helpers';
import type { Database } from '../../core/db/database';
import {
  cashMovements,
  cashShifts,
  contingencyDays,
  EXPENSE_CATEGORIES,
  expenses,
  orders,
  paymentMethods,
  payments,
} from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import { percentOf } from '../../core/money/money';
import { InventoryModule, InventoryService } from '../inventory/inventory';
import { OrdersModule } from '../orders/orders.controller';
import { lineInputSchema } from '../orders/orders.schemas';
import { OrdersService } from '../orders/orders.service';
import { uuidParam } from '../platform/platform.schemas';
import { Avisa } from '../realtime/realtime';

/*
 * Modo contingencia (solo administrador). El día que la app falla todo se anota en papel con los
 * formatos impresos; después se digita aquí como una «jornada en papel». Mientras es borrador se
 * corrige cuantas veces haga falta. Al cargarla, en UNA transacción, se crean con la hora del papel:
 * el turno de caja ya cerrado (con su conteo), los pedidos cobrados (salen en ventas y descuentan
 * inventario por receta), las entradas de efectivo, los gastos y las compras, mermas y conteos.
 * Así entra a los informes del día que fue, marcado como contingencia.
 */

// ---- Contrato ---------------------------------------------------------------------------------

const id = z.string().uuid('Identificador inválido');
const hora = (msg: string) => z.iso.datetime({ message: msg, offset: true });
const pesos = (msg: string, min = 1) =>
  z
    .number({ message: msg })
    .int('Solo pesos enteros')
    .min(min, min ? 'Debe ser mayor que cero' : 'No puede ser negativo')
    .max(100_000_000, 'El valor es demasiado alto');

export const paperSaleSchema = z.strictObject({
  paperRef: z
    .string({ message: 'Escribe el número de la hoja' })
    .trim()
    .min(1, 'Escribe el número de la hoja')
    .max(20, 'El número de la hoja admite hasta 20 letras'),
  paperAt: hora('Escribe la hora del pedido'),
  type: z.enum(['MESA', 'LLEVAR'], { message: 'Elige mesa o para llevar' }),
  tableId: id.nullish(),
  customerName: z.string().trim().max(60).nullish(),
  lines: z
    .array(lineInputSchema, { message: 'Agrega al menos un plato' })
    .min(1, 'Agrega al menos un plato')
    .max(60, 'Un pedido admite hasta 60 platos'),
  /** Con qué pagó (el valor es el total del pedido con los precios de la carta). */
  methodId: id,
  tipCop: pesos('Escribe la propina', 0).default(0),
});

export const paperIncomeSchema = z.strictObject({
  at: hora('Escribe la hora de la entrada'),
  amountCop: pesos('Escribe el valor'),
  reason: z
    .string({ message: 'Escribe el motivo' })
    .trim()
    .min(3, 'Escribe el motivo (mínimo 3 letras)')
    .max(120, 'El motivo admite hasta 120 letras'),
});

export const paperExpenseSchema = z.strictObject({
  at: hora('Escribe la hora del gasto'),
  category: z.enum(EXPENSE_CATEGORIES, { message: 'Elige una categoría' }),
  description: z
    .string({ message: 'Escribe en qué se gastó' })
    .trim()
    .min(3, 'Escribe en qué se gastó (mínimo 3 letras)')
    .max(200),
  amountCop: pesos('Escribe el valor'),
  paidFrom: z.enum(['CAJA', 'OTRO'], {
    message: 'Elige si salió de la caja o de otro lado',
  }),
});

export const paperInventorySchema = z
  .strictObject({
    at: hora('Escribe la hora'),
    kind: z.enum(['COMPRA', 'MERMA', 'CONTEO'], {
      message: 'Elige compra, merma o conteo',
    }),
    ingredientId: id,
    qty: z
      .number({ message: 'Escribe la cantidad' })
      .int('Solo números enteros')
      .min(0, 'No puede ser negativa')
      .max(10_000_000),
    /** Compras: lo que costó en total. */
    totalCop: pesos('Escribe cuánto costó', 0).nullish(),
    note: z.string().trim().max(200).nullish(),
  })
  .refine((m) => m.kind === 'CONTEO' || m.qty > 0, {
    message: 'La cantidad debe ser mayor que cero',
    path: ['qty'],
  });

export const dayDataSchema = z.strictObject({
  sales: z.array(paperSaleSchema).max(500, 'Máximo 500 pedidos').default([]),
  incomes: z
    .array(paperIncomeSchema)
    .max(100, 'Máximo 100 entradas')
    .default([]),
  expenses: z
    .array(paperExpenseSchema)
    .max(200, 'Máximo 200 gastos')
    .default([]),
  inventory: z
    .array(paperInventorySchema)
    .max(500, 'Máximo 500 movimientos')
    .default([]),
});

export const dayInputSchema = z
  .strictObject({
    day: z.string().date('Escribe el día de la jornada'),
    openedAt: hora('Escribe la hora en que abrió la caja'),
    closedAt: hora('Escribe la hora en que cerró la caja'),
    openingFloatCop: pesos('Escribe la base de la caja', 0),
    countedCashCop: pesos('Escribe el efectivo contado', 0).nullish(),
    notes: z.string().trim().max(300).nullish(),
    data: dayDataSchema.default({
      sales: [],
      incomes: [],
      expenses: [],
      inventory: [],
    }),
  })
  .refine((d) => new Date(d.closedAt) >= new Date(d.openedAt), {
    message: 'La hora de cierre debe ser después de la apertura',
    path: ['closedAt'],
  });

export type DayInput = z.infer<typeof dayInputSchema>;
type DayData = z.infer<typeof dayDataSchema>;

const statusSchema = z.enum(['BORRADOR', 'CARGADA']);
const summarySchema = z.object({
  salesCount: z.number().int(),
  salesCop: z.number().int(),
  tipsCop: z.number().int(),
  cashSalesCop: z.number().int(),
  incomesCop: z.number().int(),
  expensesCop: z.number().int(),
  expensesFromCashCop: z.number().int(),
  inventoryMoves: z.number().int(),
  openingFloatCop: z.number().int(),
  expectedCashCop: z.number().int(),
  countedCashCop: z.number().int(),
  differenceCop: z.number().int(),
});
export type LoadSummary = z.infer<typeof summarySchema>;

const dayListItemSchema = z.object({
  id,
  number: z.number().int(),
  status: statusSchema,
  day: z.string(),
  salesCount: z.number().int(),
  incomesCount: z.number().int(),
  expensesCount: z.number().int(),
  inventoryCount: z.number().int(),
  updatedAt: z.string(),
  loadedAt: z.string().nullable(),
});
const dayViewSchema = z.object({
  id,
  number: z.number().int(),
  status: statusSchema,
  day: z.string(),
  openedAt: z.string(),
  closedAt: z.string(),
  openingFloatCop: z.number().int(),
  countedCashCop: z.number().int().nullable(),
  notes: z.string().nullable(),
  // Lo digitado tal cual se guardó (la forma la valida dayDataSchema al guardar).
  data: z.object({
    sales: z.array(z.record(z.string(), z.unknown())),
    incomes: z.array(z.record(z.string(), z.unknown())),
    expenses: z.array(z.record(z.string(), z.unknown())),
    inventory: z.array(z.record(z.string(), z.unknown())),
  }),
  loadedAt: z.string().nullable(),
  summary: summarySchema.nullable(),
});

// ---- Servicio ---------------------------------------------------------------------------------

/** Ensayo de la carga: se hace todo y se deshace, para ver los totales o el primer error. */
class Ensayo extends Error {
  constructor(readonly summary: LoadSummary) {
    super('ensayo');
  }
}

const MAX_DIAS = 60;

@Injectable()
export class ContingencyService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly orders: OrdersService,
    private readonly inventory: InventoryService,
  ) {}

  private run<T>(fn: (tx: Tx, tenantId: string, userId: string) => Promise<T>) {
    const scope = tenantScopeOf(this.auth.requireUser());
    return inTenant(this.db, scope, (tx) =>
      fn(tx, scope.tenantId, scope.userId!),
    );
  }

  private async lock(tx: Tx, tenantId: string) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${tenantId}, 47))`,
    );
  }

  list() {
    return this.run(async (tx) => {
      const rows = await tx
        .select()
        .from(contingencyDays)
        .where(ne(contingencyDays.status, 'DESCARTADA'))
        .orderBy(desc(contingencyDays.number))
        .limit(100);
      return {
        days: rows.map((r) => {
          const d = r.data as Partial<DayData>;
          return {
            id: r.id,
            number: r.number,
            status: r.status as 'BORRADOR' | 'CARGADA',
            day: r.day,
            salesCount: d.sales?.length ?? 0,
            incomesCount: d.incomes?.length ?? 0,
            expensesCount: d.expenses?.length ?? 0,
            inventoryCount: d.inventory?.length ?? 0,
            updatedAt: r.updatedAt.toISOString(),
            loadedAt: r.loadedAt?.toISOString() ?? null,
          };
        }),
      };
    });
  }

  get(dayId: string) {
    return this.run(async (tx) => {
      const r = await this.row(tx, dayId);
      if (r.status === 'DESCARTADA')
        throw new BusinessError(
          'NO_ENCONTRADO',
          'Esa jornada se descartó.',
          404,
        );
      return this.view(tx, r);
    });
  }

  create(body: DayInput) {
    this.checkWindow(body);
    return this.run(async (tx, tenantId, userId) => {
      await this.lock(tx, tenantId);
      const [{ next }] = (await tx
        .select({
          next: sql<number>`coalesce(max(${contingencyDays.number}), 0) + 1`.mapWith(
            Number,
          ),
        })
        .from(contingencyDays)) as [{ next: number }];
      const dayId = newId();
      await tx.insert(contingencyDays).values({
        id: dayId,
        tenantId,
        number: next,
        day: body.day,
        openedAt: new Date(body.openedAt),
        closedAt: new Date(body.closedAt),
        openingFloatCop: body.openingFloatCop,
        countedCashCop: body.countedCashCop ?? null,
        notes: body.notes ?? null,
        data: body.data,
        createdBy: userId,
      });
      return this.view(tx, await this.row(tx, dayId));
    });
  }

  update(dayId: string, body: DayInput) {
    this.checkWindow(body);
    return this.run(async (tx) => {
      const r = await this.row(tx, dayId, true);
      this.draftOnly(r.status);
      await tx
        .update(contingencyDays)
        .set({
          day: body.day,
          openedAt: new Date(body.openedAt),
          closedAt: new Date(body.closedAt),
          openingFloatCop: body.openingFloatCop,
          countedCashCop: body.countedCashCop ?? null,
          notes: body.notes ?? null,
          data: body.data,
          updatedAt: new Date(),
        })
        .where(eq(contingencyDays.id, dayId));
      return this.view(tx, await this.row(tx, dayId));
    });
  }

  remove(dayId: string) {
    return this.run(async (tx) => {
      const r = await this.row(tx, dayId, true);
      this.draftOnly(r.status);
      await tx
        .update(contingencyDays)
        .set({ status: 'DESCARTADA', updatedAt: new Date() })
        .where(eq(contingencyDays.id, dayId));
      return { ok: true as const };
    });
  }

  /** Revisar: hace la carga completa y la deshace. Devuelve los totales o el primer error. */
  async preview(dayId: string): Promise<LoadSummary> {
    try {
      await this.run(async (tx, tenantId, userId) => {
        const summary = await this.loadIn(tx, tenantId, userId, dayId);
        throw new Ensayo(summary);
      });
    } catch (e) {
      if (e instanceof Ensayo) return e.summary;
      throw e;
    }
    throw new Error('inalcanzable');
  }

  load(dayId: string): Promise<LoadSummary> {
    return this.run((tx, tenantId, userId) =>
      this.loadIn(tx, tenantId, userId, dayId),
    );
  }

  // ---- La carga ------------------------------------------------------------------------------

  private async loadIn(
    tx: Tx,
    tenantId: string,
    userId: string,
    dayId: string,
  ): Promise<LoadSummary> {
    await this.lock(tx, tenantId);
    const r = await this.row(tx, dayId, true);
    this.draftOnly(r.status);
    const data = dayDataSchema.parse(r.data);
    if (r.countedCashCop === null)
      throw new BusinessError(
        'FALTA_CONTEO',
        'Escribe el efectivo contado al cierre (hoja de cierre de caja).',
        422,
      );
    const open = r.openedAt.getTime();
    const close = r.closedAt.getTime();
    this.checkWindow({
      openedAt: r.openedAt.toISOString(),
      closedAt: r.closedAt.toISOString(),
    });
    const inDay = (iso: string, what: string) => {
      const t = new Date(iso).getTime();
      if (t < open || t > close)
        throw new BusinessError(
          'HORA_FUERA_DE_JORNADA',
          `${what}: la hora debe estar entre la apertura y el cierre de la caja.`,
          422,
        );
      return new Date(t);
    };
    const refs = data.sales.map((s) => s.paperRef.toLowerCase());
    const dup = refs.find((x, i) => refs.indexOf(x) !== i);
    if (dup)
      throw new BusinessError(
        'HOJA_REPETIDA',
        `La hoja ${dup} está dos veces en la jornada.`,
        422,
      );

    // 1. El turno de caja de la jornada, ya cerrado (se completa al final con lo esperado).
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${tenantId}, 43))`,
    );
    const [{ next }] = (await tx
      .select({
        next: sql<number>`coalesce(max(${cashShifts.number}), 0) + 1`.mapWith(
          Number,
        ),
      })
      .from(cashShifts)) as [{ next: number }];
    const shiftId = newId();
    const now = new Date();
    await tx.insert(cashShifts).values({
      id: shiftId,
      tenantId,
      branchId: await mainBranch(tx, tenantId),
      number: next,
      status: 'CLOSED',
      openedBy: userId,
      openedAt: r.openedAt,
      openingFloatCop: r.openingFloatCop,
      closedBy: userId,
      closedAt: r.closedAt,
      countedCashCop: r.countedCashCop,
      expectedCashCop: 0,
      differenceCop: 0,
      closeNotes: `Jornada en papel ${r.number} (contingencia)${r.notes ? ` · ${r.notes}` : ''}`,
      approvedBy: userId,
      approvedAt: now,
      approvalNotes: 'Cargada por el administrador desde el modo contingencia.',
      contingencyDayId: dayId,
    });

    // 2. Pedidos de papel, cobrados con la hora del papel.
    const methodIds = [...new Set(data.sales.map((s) => s.methodId))];
    const methods = methodIds.length
      ? await tx
          .select({
            id: paymentMethods.id,
            isCash: paymentMethods.isCash,
            feeBp: paymentMethods.feeBp,
          })
          .from(paymentMethods)
          .where(inArray(paymentMethods.id, methodIds))
      : [];
    const byMethod = new Map(methods.map((m) => [m.id, m]));
    let salesCop = 0;
    let tipsCop = 0;
    let cashSalesCop = 0;
    const sales = [...data.sales].sort((a, b) =>
      a.paperAt.localeCompare(b.paperAt),
    );
    for (const s of sales) {
      const what = `Pedido hoja ${s.paperRef}`;
      const at = inDay(s.paperAt, what);
      const m = byMethod.get(s.methodId);
      if (!m)
        throw new BusinessError(
          'MEDIO_INVALIDO',
          `${what}: ese medio de pago no existe.`,
          422,
        );
      let orderId: string;
      try {
        orderId = await this.orders.paperIn(
          tx,
          tenantId,
          userId,
          {
            paperRef: s.paperRef,
            paperAt: s.paperAt,
            type: s.type,
            tableId: s.tableId ?? null,
            customerName: s.customerName ?? null,
            lines: s.lines,
          },
          dayId,
        );
      } catch (e) {
        throw withPrefix(this.orders.paperError(e, s.paperRef), what);
      }
      const [o] = await tx
        .select({
          total: orders.totalCop,
          discount: orders.discountCop,
          fee: orders.deliveryFeeCop,
        })
        .from(orders)
        .where(eq(orders.id, orderId));
      const due = o!.total - o!.discount + o!.fee;
      const charged = due + s.tipCop;
      if (charged > 0)
        await tx.insert(payments).values({
          id: newId(),
          tenantId,
          orderId,
          shiftId,
          methodId: m.id,
          amountCop: due,
          tipCop: s.tipCop,
          feeCop: percentOf(charged, m.feeBp),
          tenderedCop: m.isCash ? charged : null,
          changeCop: m.isCash ? 0 : null,
          reference: `Contingencia hoja ${s.paperRef}`,
          requestKey: newId(),
          createdBy: userId,
          createdAt: at,
        });
      await tx
        .update(orders)
        .set({
          paidCop: due,
          tipCop: s.tipCop,
          status: 'CLOSED',
          closedAt: at,
          updatedAt: at,
        })
        .where(eq(orders.id, orderId));
      salesCop += due;
      tipsCop += s.tipCop;
      if (m.isCash) cashSalesCop += charged;
    }

    // 3. Entradas de efectivo a la caja.
    let incomesCop = 0;
    for (const [i, x] of data.incomes.entries()) {
      const at = inDay(x.at, `Entrada ${i + 1}`);
      await tx.insert(cashMovements).values({
        id: newId(),
        tenantId,
        shiftId,
        direction: 'IN',
        amountCop: x.amountCop,
        reason: `Contingencia: ${x.reason}`,
        source: 'MANUAL',
        createdBy: userId,
        createdAt: at,
      });
      incomesCop += x.amountCop;
    }

    // 4. Gastos (lo pagado de la caja también sale del turno).
    let expensesCop = 0;
    let expensesFromCashCop = 0;
    for (const [i, x] of data.expenses.entries()) {
      const at = inDay(x.at, `Gasto ${i + 1}`);
      const expenseId = newId();
      await tx.insert(expenses).values({
        id: expenseId,
        tenantId,
        category: x.category,
        description: x.description,
        amountCop: x.amountCop,
        paidFrom: x.paidFrom,
        createdBy: userId,
        createdAt: at,
        contingencyDayId: dayId,
      });
      if (x.paidFrom === 'CAJA') {
        await tx.insert(cashMovements).values({
          id: newId(),
          tenantId,
          shiftId,
          direction: 'OUT',
          amountCop: x.amountCop,
          reason: `Gasto: ${x.description}`.slice(0, 140),
          source: 'GASTO',
          sourceId: expenseId,
          createdBy: userId,
          createdAt: at,
        });
        expensesFromCashCop += x.amountCop;
      }
      expensesCop += x.amountCop;
    }

    // 5. Inventario en orden de hora: compras, mermas y conteos.
    const moves = data.inventory
      .map((x, i) => ({ ...x, n: i + 1 }))
      .sort((a, b) => a.at.localeCompare(b.at));
    for (const x of moves) {
      const what = `Inventario ${x.n}`;
      const stamp = { at: inDay(x.at, what), contingencyDayId: dayId };
      try {
        if (x.kind === 'COMPRA')
          await this.inventory.purchaseIn(
            tx,
            tenantId,
            userId,
            {
              ingredientId: x.ingredientId,
              qty: x.qty,
              totalCop: x.totalCop ?? 0,
              note: x.note ?? 'Compra (contingencia)',
            },
            stamp,
          );
        else if (x.kind === 'MERMA')
          await this.inventory.wasteIn(
            tx,
            tenantId,
            userId,
            {
              ingredientId: x.ingredientId,
              qty: x.qty,
              reason:
                x.note && x.note.length >= 3 ? x.note : 'Merma (contingencia)',
            },
            stamp,
          );
        else
          await this.inventory.countIn(
            tx,
            tenantId,
            userId,
            {
              items: [{ ingredientId: x.ingredientId, countedQty: x.qty }],
              note: x.note ? `Contingencia · ${x.note}` : 'Contingencia',
            },
            stamp,
          );
      } catch (e) {
        throw withPrefix(e, what);
      }
    }

    // 6. Cierre: lo esperado contra lo contado en la hoja.
    const expected =
      r.openingFloatCop + cashSalesCop + incomesCop - expensesFromCashCop;
    const counted = r.countedCashCop;
    await tx
      .update(cashShifts)
      .set({ expectedCashCop: expected, differenceCop: counted - expected })
      .where(eq(cashShifts.id, shiftId));
    const summary: LoadSummary = {
      salesCount: sales.length,
      salesCop,
      tipsCop,
      cashSalesCop,
      incomesCop,
      expensesCop,
      expensesFromCashCop,
      inventoryMoves: moves.length,
      openingFloatCop: r.openingFloatCop,
      expectedCashCop: expected,
      countedCashCop: counted,
      differenceCop: counted - expected,
    };
    await tx
      .update(contingencyDays)
      .set({
        status: 'CARGADA',
        loadedAt: now,
        loadedBy: userId,
        shiftId,
        data: { ...data, summary },
        updatedAt: now,
      })
      .where(eq(contingencyDays.id, dayId));
    return summary;
  }

  // ---- Ayudas --------------------------------------------------------------------------------

  private checkWindow(b: { openedAt: string; closedAt: string }) {
    const now = Date.now();
    if (new Date(b.closedAt).getTime() > now + 5 * 60_000)
      throw new BusinessError(
        'HORA_INVALIDA',
        'La jornada no puede terminar en el futuro.',
        422,
      );
    if (new Date(b.openedAt).getTime() < now - MAX_DIAS * 86_400_000)
      throw new BusinessError(
        'HORA_INVALIDA',
        `Solo se pueden digitar jornadas de los últimos ${MAX_DIAS} días.`,
        422,
      );
  }

  private draftOnly(status: string) {
    if (status !== 'BORRADOR')
      throw new BusinessError(
        'YA_CARGADA',
        'Esta jornada ya se cargó: lo que se corrija va por caja, gastos o inventario.',
        409,
      );
  }

  private async row(tx: Tx, dayId: string, forUpdate = false) {
    const q = tx
      .select()
      .from(contingencyDays)
      .where(eq(contingencyDays.id, dayId));
    const [r] = forUpdate ? await q.for('update') : await q;
    if (!r)
      throw new BusinessError(
        'NO_ENCONTRADO',
        'No encontramos esa jornada.',
        404,
      );
    return r;
  }

  private view(_tx: Tx, r: typeof contingencyDays.$inferSelect) {
    const raw = r.data as Partial<DayData> & { summary?: LoadSummary };
    const { summary, ...rest } = raw;
    return {
      id: r.id,
      number: r.number,
      status: r.status as 'BORRADOR' | 'CARGADA',
      day: r.day,
      openedAt: r.openedAt.toISOString(),
      closedAt: r.closedAt.toISOString(),
      openingFloatCop: r.openingFloatCop,
      countedCashCop: r.countedCashCop,
      notes: r.notes,
      data: dayDataSchema.parse(rest),
      loadedAt: r.loadedAt?.toISOString() ?? null,
      summary: summary ?? null,
    };
  }
}

/** Antepone dónde está el problema («Pedido hoja 12: …») al mensaje del error de negocio. */
function withPrefix(e: unknown, what: string) {
  if (e instanceof BusinessError && !e.message.startsWith(what))
    return new BusinessError(
      e.code,
      `${what}: ${e.message}`,
      e.status,
      e.details,
    );
  return e;
}

// ---- HTTP ---------------------------------------------------------------------------------------

@Controller('contingency')
@Can(AccessPolicy, 'contingency')
export class ContingencyController {
  constructor(private readonly svc: ContingencyService) {}

  @Get('days')
  @Responde(z.object({ days: z.array(dayListItemSchema) }))
  list() {
    return this.svc.list();
  }

  @Post('days')
  @Responde(dayViewSchema, { status: 201 })
  create(@Body({ schema: dayInputSchema }) body: DayInput) {
    return this.svc.create(body);
  }

  @Get('days/:id')
  @Responde(dayViewSchema)
  get(@Param('id', { schema: uuidParam }) dayId: string) {
    return this.svc.get(dayId);
  }

  @Put('days/:id')
  @Responde(dayViewSchema)
  update(
    @Param('id', { schema: uuidParam }) dayId: string,
    @Body({ schema: dayInputSchema }) body: DayInput,
  ) {
    return this.svc.update(dayId, body);
  }

  @Delete('days/:id')
  @Responde(z.object({ ok: z.literal(true) }))
  remove(@Param('id', { schema: uuidParam }) dayId: string) {
    return this.svc.remove(dayId);
  }

  /** Revisa la jornada sin guardar nada: totales de ventas, caja e inventario, o el primer error. */
  @Post('days/:id/preview')
  @HttpCode(200)
  @Responde(summarySchema)
  preview(@Param('id', { schema: uuidParam }) dayId: string) {
    return this.svc.preview(dayId);
  }

  /** Carga la jornada: queda en ventas, caja, gastos, inventario e informes con la hora del papel. */
  @Post('days/:id/load')
  @HttpCode(200)
  @Avisa('caja', 'pedidos')
  @Responde(summarySchema)
  load(@Param('id', { schema: uuidParam }) dayId: string) {
    return this.svc.load(dayId);
  }
}

@Module({
  imports: [OrdersModule, InventoryModule],
  controllers: [ContingencyController],
  providers: [ContingencyService],
})
export class ContingencyModule {}
