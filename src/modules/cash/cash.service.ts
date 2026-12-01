import { Injectable } from '@nestjs/common';
import { AuthenticationContext, PasswordHasher } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import { AuditService } from '../../core/audit/audit.service';
import type { Principal } from '../../core/auth/principal';
import { tenantScopeOf } from '../../core/auth/principal';
import { mainBranch } from '../../core/db/catalog-helpers';
import type { Database } from '../../core/db/database';
import {
  cashCounts,
  cashMovements,
  cashShifts,
  customers,
  memberships,
  orderLines,
  orders,
  orderTables,
  paymentMethods,
  payments,
  users,
} from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import { includedTax, percentOf } from '../../core/money/money';
import { onOrderPaid } from '../inventory/inventory';
import { dueOf } from '../orders/orders.service';
import { readSettings } from '../settings/settings';
import type {
  ApproveInput,
  CloseShiftInput,
  closeResultSchema,
  currentShiftSchema,
  deliveriesSchema,
  deliveryCustomerSchema,
  DiscountInput,
  DispatchInput,
  MovementInput,
  movementsSchema,
  OpenShift,
  PayInput,
  paymentsSchema,
  shiftListSchema,
  shiftReportSchema,
  VoidPaymentInput,
} from './cash.schemas';

type CurrentShift = z.infer<typeof currentShiftSchema>;
type Movements = z.infer<typeof movementsSchema>;
type Payments = z.infer<typeof paymentsSchema>;
type CloseResult = z.infer<typeof closeResultSchema>;
type ShiftReport = z.infer<typeof shiftReportSchema>;
type ShiftList = z.infer<typeof shiftListSchema>;
type Deliveries = z.infer<typeof deliveriesSchema>;
type DeliveryCustomer = z.infer<typeof deliveryCustomerSchema>;
type ShiftStatus = 'OPEN' | 'PENDIENTE_APROBACION' | 'CLOSED';

const noShift = () =>
  new BusinessError(
    'CAJA_CERRADA',
    'No hay caja abierta. Abre el turno con la base para poder cobrar.',
    409,
  );
const orderNotFound = () =>
  new BusinessError('NO_ENCONTRADO', 'No encontramos ese pedido.', 404);

/**
 * Caja: turno con base, cobros (parcial, mixto, dividido, propina, devuelta), descuentos, entradas
 * y salidas, cierre a ciegas con aprobación, informes X/Z y domicilios. Todo cobro y cierre pasa
 * por el mismo bloqueo del restaurante: un cierre no se cruza con un pago.
 */
@Injectable()
export class CashService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly hasher: PasswordHasher,
    private readonly audit: AuditService,
  ) {}

  private run<T>(
    fn: (tx: Tx, tenantId: string, user: Principal) => Promise<T>,
  ) {
    const user = this.auth.requireUser();
    const scope = tenantScopeOf(user);
    return inTenant(this.db, scope, (tx) => fn(tx, scope.tenantId, user));
  }

  private async lock(tx: Tx, tenantId: string) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${tenantId}, 43))`,
    );
  }

  private async openShift(tx: Tx) {
    const [s] = await tx
      .select({
        id: cashShifts.id,
        openingFloatCop: cashShifts.openingFloatCop,
      })
      .from(cashShifts)
      .where(eq(cashShifts.status, 'OPEN'));
    return s ?? null;
  }

  // ---- Turno ------------------------------------------------------------------------------------

  current(): Promise<CurrentShift> {
    return this.run(async (tx) => {
      const [s] = await tx
        .select({
          id: cashShifts.id,
          number: cashShifts.number,
          status: cashShifts.status,
          openedAt: cashShifts.openedAt,
          openedBy: users.fullName,
          openingFloatCop: cashShifts.openingFloatCop,
          paymentsCount:
            sql<number>`(select count(*) from ${payments} where ${payments.shiftId} = ${cashShifts.id} and ${payments.voidedAt} is null)`.mapWith(
              Number,
            ),
        })
        .from(cashShifts)
        .innerJoin(users, eq(users.id, cashShifts.openedBy))
        .where(eq(cashShifts.status, 'OPEN'));
      return {
        shift: s
          ? {
              ...s,
              status: s.status as ShiftStatus,
              openedAt: s.openedAt.toISOString(),
            }
          : null,
      };
    });
  }

  async open(body: OpenShift): Promise<CurrentShift> {
    await this.run(async (tx, tenantId, user) => {
      await this.lock(tx, tenantId);
      if (await this.openShift(tx))
        throw new BusinessError(
          'CAJA_YA_ABIERTA',
          'Ya hay un turno de caja abierto.',
          409,
        );
      const s = await readSettings(tx, tenantId);
      if (
        body.openingFloatCop < s.openingFloatMinCop ||
        body.openingFloatCop > s.openingFloatMaxCop
      )
        throw new BusinessError(
          'BASE_FUERA_DE_RANGO',
          `La base debe estar entre $${s.openingFloatMinCop.toLocaleString('es-CO')} y $${s.openingFloatMaxCop.toLocaleString('es-CO')} (Administración → Ajustes).`,
          422,
        );
      const [{ next }] = (await tx
        .select({
          next: sql<number>`coalesce(max(${cashShifts.number}), 0) + 1`.mapWith(
            Number,
          ),
        })
        .from(cashShifts)) as [{ next: number }];
      await tx.insert(cashShifts).values({
        id: newId(),
        tenantId,
        branchId: await mainBranch(tx, tenantId),
        number: next,
        openedBy: user.id,
        openingFloatCop: body.openingFloatCop,
      });
    });
    return this.current();
  }

  /** Medios de pago activos, en su orden (la caja los muestra como botones). */
  methods() {
    return this.run(async (tx) => ({
      methods: await tx
        .select({
          id: paymentMethods.id,
          name: paymentMethods.name,
          isCash: paymentMethods.isCash,
          feeBp: paymentMethods.feeBp,
        })
        .from(paymentMethods)
        .where(eq(paymentMethods.isActive, true))
        .orderBy(asc(paymentMethods.sort), asc(paymentMethods.name)),
    }));
  }

  // ---- Entradas y salidas -----------------------------------------------------------------------

  movements(): Promise<Movements> {
    return this.run(async (tx) => {
      const shift = await this.openShift(tx);
      if (!shift) return { movements: [] };
      const rows = await tx
        .select({
          id: cashMovements.id,
          direction: cashMovements.direction,
          amountCop: cashMovements.amountCop,
          reason: cashMovements.reason,
          source: cashMovements.source,
          createdBy: users.fullName,
          createdAt: cashMovements.createdAt,
        })
        .from(cashMovements)
        .innerJoin(users, eq(users.id, cashMovements.createdBy))
        .where(eq(cashMovements.shiftId, shift.id))
        .orderBy(desc(cashMovements.createdAt));
      return {
        movements: rows.map((r) => ({
          ...r,
          direction: r.direction as 'IN' | 'OUT',
          createdAt: r.createdAt.toISOString(),
        })),
      };
    });
  }

  /** Para gastos y nómina (Fase 6): un movimiento en el turno abierto dentro de otra transacción. */
  async addMovementIn(
    tx: Tx,
    tenantId: string,
    userId: string,
    m: {
      direction: 'IN' | 'OUT';
      amountCop: number;
      reason: string;
      source: string;
      sourceId?: string;
    },
  ) {
    await this.lock(tx, tenantId);
    const shift = await this.openShift(tx);
    if (!shift) throw noShift();
    await tx.insert(cashMovements).values({
      id: newId(),
      tenantId,
      shiftId: shift.id,
      direction: m.direction,
      amountCop: m.amountCop,
      reason: m.reason,
      source: m.source,
      sourceId: m.sourceId ?? null,
      createdBy: userId,
    });
  }

  async addMovement(body: MovementInput): Promise<Movements> {
    await this.run((tx, tenantId, user) =>
      this.addMovementIn(tx, tenantId, user.id, { ...body, source: 'MANUAL' }),
    );
    return this.movements();
  }

  // ---- Cobrar -----------------------------------------------------------------------------------

  async discount(orderId: string, body: DiscountInput): Promise<void> {
    await this.run(async (tx, tenantId) => {
      const o = await this.lockOrder(tx, orderId);
      if (
        body.amountCop >
        o.totalCop + o.deliveryFeeCop - o.paidCop + o.discountCop
      )
        throw new BusinessError(
          'DESCUENTO_ALTO',
          'El descuento no puede ser mayor que lo que falta por cobrar.',
          422,
        );
      if (body.amountCop > 0 && !body.reason)
        throw new BusinessError(
          'FALTA_MOTIVO',
          'Escribe el motivo del descuento.',
          422,
        );
      await tx
        .update(orders)
        .set({
          discountCop: body.amountCop,
          discountReason: body.amountCop > 0 ? body.reason! : null,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, orderId));
      await this.audit.record(tx, {
        tenantId,
        action: 'DESCUENTO_APLICADO',
        entity: 'order',
        entityId: orderId,
        before: { discountCop: o.discountCop },
        after: { discountCop: body.amountCop },
        reason: body.reason ?? null,
      });
    });
  }

  /**
   * Uno o varios pagos (mixto o una parte de lo dividido). Con la misma clave, el segundo envío no
   * cobra otra vez. Si lo pagado llega al total, el pedido se cierra y su mesa queda libre.
   */
  async pay(
    orderId: string,
    key: string,
    body: PayInput,
  ): Promise<{ changeCop: number }> {
    return this.run(async (tx, tenantId, user) => {
      await this.lock(tx, tenantId);
      const [seen] = await tx
        .select({
          change: sql<number>`coalesce(sum(${payments.changeCop}), 0)`.mapWith(
            Number,
          ),
        })
        .from(payments)
        .where(and(eq(payments.requestKey, key)))
        .groupBy(payments.requestKey);
      if (seen) return { changeCop: seen.change };
      const shift = await this.openShift(tx);
      if (!shift) throw noShift();
      const o = await this.lockOrder(tx, orderId);
      const due = dueOf(o);
      const amount = body.payments.reduce((s, p) => s + p.amountCop, 0);
      if (amount > due)
        throw new BusinessError(
          'PAGO_MAYOR',
          `Se están cobrando $${amount.toLocaleString('es-CO')} y solo faltan $${due.toLocaleString('es-CO')}.`,
          422,
          { dueCop: due },
        );
      const methodIds = [...new Set(body.payments.map((p) => p.methodId))];
      const methods = await tx
        .select({
          id: paymentMethods.id,
          isCash: paymentMethods.isCash,
          feeBp: paymentMethods.feeBp,
        })
        .from(paymentMethods)
        .where(
          and(
            inArray(paymentMethods.id, methodIds),
            eq(paymentMethods.isActive, true),
          ),
        );
      const byId = new Map(methods.map((m) => [m.id, m]));
      let changeTotal = 0;
      let tipTotal = 0;
      for (const p of body.payments) {
        const m = byId.get(p.methodId);
        if (!m)
          throw new BusinessError(
            'MEDIO_INVALIDO',
            'Ese medio de pago no existe o está apagado.',
            422,
          );
        const charged = p.amountCop + p.tipCop;
        if (charged <= 0)
          throw new BusinessError(
            'PAGO_EN_CERO',
            'Cada pago debe ser mayor a $0.',
            422,
          );
        let tendered: number | null = null;
        let change: number | null = null;
        if (m.isCash) {
          tendered = p.tenderedCop ?? charged;
          if (tendered < charged)
            throw new BusinessError(
              'EFECTIVO_INSUFICIENTE',
              `Recibiste $${tendered.toLocaleString('es-CO')} y el pago es de $${charged.toLocaleString('es-CO')}.`,
              422,
            );
          change = tendered - charged;
          changeTotal += change;
        }
        tipTotal += p.tipCop;
        await tx.insert(payments).values({
          id: newId(),
          tenantId,
          orderId,
          shiftId: shift.id,
          methodId: m.id,
          amountCop: p.amountCop,
          tipCop: p.tipCop,
          feeCop: percentOf(charged, m.feeBp),
          tenderedCop: tendered,
          changeCop: change,
          reference: p.reference ?? null,
          requestKey: key,
          createdBy: user.id,
        });
      }
      const paid = o.paidCop + amount;
      const closes = dueOf({ ...o, paidCop: paid }) === 0;
      const now = new Date();
      await tx
        .update(orders)
        .set({
          paidCop: paid,
          tipCop: o.tipCop + tipTotal,
          updatedAt: now,
          ...(closes ? { status: 'CLOSED', closedAt: now } : {}),
        })
        .where(eq(orders.id, orderId));
      if (closes)
        await tx
          .update(orderTables)
          .set({ isOpen: false })
          .where(eq(orderTables.orderId, orderId));
      if (closes) await onOrderPaid(tx, tenantId, orderId, user.id);
      return { changeCop: changeTotal };
    });
  }

  orderPayments(orderId: string): Promise<Payments> {
    return this.run(async (tx) => {
      const rows = await tx
        .select({
          id: payments.id,
          method: paymentMethods.name,
          isCash: paymentMethods.isCash,
          amountCop: payments.amountCop,
          tipCop: payments.tipCop,
          feeCop: payments.feeCop,
          tenderedCop: payments.tenderedCop,
          changeCop: payments.changeCop,
          reference: payments.reference,
          createdAt: payments.createdAt,
          createdBy: users.fullName,
          voidedAt: payments.voidedAt,
          voidReason: payments.voidReason,
        })
        .from(payments)
        .innerJoin(paymentMethods, eq(paymentMethods.id, payments.methodId))
        .innerJoin(users, eq(users.id, payments.createdBy))
        .where(eq(payments.orderId, orderId))
        .orderBy(asc(payments.createdAt));
      return {
        payments: rows.map((r) => ({
          ...r,
          createdAt: r.createdAt.toISOString(),
          voidedAt: r.voidedAt?.toISOString() ?? null,
        })),
      };
    });
  }

  /**
   * Anular un pago (cobro equivocado o cambio de medio): un administrador, o el cajero con el PIN de
   * un administrador. Solo en el turno abierto. Si el pedido estaba cerrado, vuelve a quedar abierto.
   */
  async voidPayment(
    paymentId: string,
    body: VoidPaymentInput,
  ): Promise<{ orderId: string }> {
    return this.run(async (tx, tenantId, user) => {
      await this.lock(tx, tenantId);
      const authorizedBy = await this.authorize(
        tx,
        tenantId,
        user,
        body.pin ?? null,
      );
      const [p] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, paymentId))
        .for('update');
      if (!p)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese pago.',
          404,
        );
      if (p.voidedAt)
        throw new BusinessError(
          'PAGO_ANULADO',
          'Ese pago ya estaba anulado.',
          409,
        );
      const shift = await this.openShift(tx);
      if (!shift || shift.id !== p.shiftId)
        throw new BusinessError(
          'TURNO_CERRADO',
          'Ese pago es de un turno ya cerrado: no se puede anular.',
          409,
        );
      const [o] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, p.orderId))
        .for('update');
      if (!o) throw orderNotFound();
      if (o.status === 'VOIDED')
        throw new BusinessError(
          'PEDIDO_ANULADO',
          'El pedido está anulado.',
          409,
        );
      const now = new Date();
      await tx
        .update(payments)
        .set({
          voidedAt: now,
          voidedBy: user.id,
          authorizedBy,
          voidReason: body.reason,
        })
        .where(eq(payments.id, paymentId));
      await tx
        .update(orders)
        .set({
          paidCop: o.paidCop - p.amountCop,
          tipCop: o.tipCop - p.tipCop,
          status: 'OPEN',
          closedAt: null,
          updatedAt: now,
        })
        .where(eq(orders.id, o.id));
      if (o.status === 'CLOSED') {
        // Vuelve a ocupar sus mesas, si siguen libres.
        await tx.execute(sql`
          update ${orderTables} ot set is_open = true
          where ot.order_id = ${o.id} and ot.removed_at is null
            and not exists (select 1 from ${orderTables} x where x.table_id = ot.table_id and x.is_open)`);
      }
      await this.audit.record(tx, {
        tenantId,
        action: 'PAGO_ANULADO',
        entity: 'payment',
        entityId: paymentId,
        before: { amountCop: p.amountCop, tipCop: p.tipCop, orderId: o.id },
        after: { authorizedBy },
        reason: body.reason,
      });
      return { orderId: o.id };
    });
  }

  /** Quién autoriza: el mismo administrador, o el PIN de un administrador del restaurante. */
  private async authorize(
    tx: Tx,
    tenantId: string,
    user: Principal,
    pin: string | null,
  ) {
    if (user.role === 'ADMIN') return user.id;
    if (!pin)
      throw new BusinessError(
        'FALTA_PIN',
        'Para anular un pago se necesita el PIN de un administrador.',
        403,
      );
    const admins = await tx
      .select({
        id: users.id,
        pinHash: users.pinHash,
        lockedUntil: users.pinLockedUntil,
        failed: users.pinFailedCount,
      })
      .from(users)
      .innerJoin(memberships, eq(memberships.userId, users.id))
      .where(
        and(
          eq(memberships.tenantId, tenantId),
          eq(memberships.role, 'ADMIN'),
          eq(memberships.isActive, true),
          isNotNull(users.pinHash),
        ),
      );
    const now = Date.now();
    for (const a of admins) {
      if (a.lockedUntil && a.lockedUntil.getTime() > now) continue;
      if (await this.hasher.verify(pin, a.pinHash!)) {
        if (a.failed > 0)
          await tx
            .update(users)
            .set({ pinFailedCount: 0 })
            .where(eq(users.id, a.id));
        return a.id;
      }
    }
    // PIN equivocado: cuenta contra todos (5 fallos → 15 minutos bloqueado).
    for (const a of admins) {
      const failed = a.failed + 1;
      await tx
        .update(users)
        .set({
          pinFailedCount: failed >= 5 ? 0 : failed,
          pinLockedUntil:
            failed >= 5 ? new Date(now + 15 * 60_000) : a.lockedUntil,
        })
        .where(eq(users.id, a.id));
    }
    throw new BusinessError('PIN_INVALIDO', 'El PIN no es correcto.', 403);
  }

  /** El administrador define o cambia su PIN de autorización. */
  async setPin(pin: string): Promise<void> {
    const hash = await this.hasher.hash(pin);
    await this.run(async (tx, tenantId, user) => {
      await tx
        .update(users)
        .set({ pinHash: hash, pinFailedCount: 0, pinLockedUntil: null })
        .where(eq(users.id, user.id));
      await this.audit.record(tx, {
        tenantId,
        action: 'PIN_CAMBIADO',
        entity: 'user',
        entityId: user.id,
      });
    });
  }

  // ---- Cierre -----------------------------------------------------------------------------------

  /** Cierre a ciegas: el cajero cuenta; el sistema compara y decide si pide aprobación. */
  close(body: CloseShiftInput): Promise<CloseResult> {
    return this.run(async (tx, tenantId, user) => {
      await this.lock(tx, tenantId);
      const shift = await this.openShift(tx);
      if (!shift) throw noShift();
      const s = await readSettings(tx, tenantId);
      if (s.blockCloseWithOpenOrders) {
        const [open] = await tx
          .select({ n: sql<number>`count(*)`.mapWith(Number) })
          .from(orders)
          .where(eq(orders.status, 'OPEN'));
        if (open && open.n > 0)
          throw new BusinessError(
            'PEDIDOS_ABIERTOS',
            `Hay ${open.n} pedido${open.n === 1 ? '' : 's'} sin cobrar. Cóbralos o anúlalos antes de cerrar.`,
            409,
          );
      }
      const counted = body.counts.reduce(
        (t, c) => t + c.denominationCop * c.qty,
        0,
      );
      const expected = await this.expectedCash(
        tx,
        shift.id,
        shift.openingFloatCop,
      );
      const diff = counted - expected;
      const status: ShiftStatus =
        Math.abs(diff) > s.cashApprovalDiffCop
          ? 'PENDIENTE_APROBACION'
          : 'CLOSED';
      const now = new Date();
      for (const c of body.counts.filter((x) => x.qty > 0))
        await tx
          .insert(cashCounts)
          .values({ tenantId, shiftId: shift.id, ...c });
      await tx
        .update(cashShifts)
        .set({
          status,
          closedBy: user.id,
          closedAt: now,
          countedCashCop: counted,
          expectedCashCop: expected,
          differenceCop: diff,
          closeNotes: body.notes ?? null,
          ...(status === 'CLOSED' ? { approvedAt: now } : {}),
        })
        .where(eq(cashShifts.id, shift.id));
      return {
        status: status as CloseResult['status'],
        message:
          status === 'CLOSED'
            ? 'Caja cerrada. El administrador ve el informe Z.'
            : 'Caja cerrada. El conteo no cuadra con lo esperado: un administrador debe revisarlo y aprobarlo.',
      };
    });
  }

  private async expectedCash(tx: Tx, shiftId: string, float: number) {
    const [r] = await tx
      .execute<{ cash: string; ins: string; outs: string }>(
        sql`
      select
        coalesce((select sum(p.amount_cop + p.tip_cop) from ${payments} p
          join ${paymentMethods} m on m.id = p.method_id
          where p.shift_id = ${shiftId} and p.voided_at is null and m.is_cash), 0) as cash,
        coalesce((select sum(amount_cop) from ${cashMovements} where shift_id = ${shiftId} and direction = 'IN'), 0) as ins,
        coalesce((select sum(amount_cop) from ${cashMovements} where shift_id = ${shiftId} and direction = 'OUT'), 0) as outs`,
      )
      .then((x) => x.rows);
    return float + Number(r!.cash) + Number(r!.ins) - Number(r!.outs);
  }

  shifts(): Promise<ShiftList> {
    return this.run(async (tx) => {
      const rows = await tx
        .select({
          id: cashShifts.id,
          number: cashShifts.number,
          status: cashShifts.status,
          openedAt: cashShifts.openedAt,
          openedBy: users.fullName,
          closedAt: cashShifts.closedAt,
          expectedCashCop: cashShifts.expectedCashCop,
          countedCashCop: cashShifts.countedCashCop,
          differenceCop: cashShifts.differenceCop,
        })
        .from(cashShifts)
        .innerJoin(users, eq(users.id, cashShifts.openedBy))
        .orderBy(desc(cashShifts.number))
        .limit(60);
      return {
        shifts: rows.map((r) => ({
          ...r,
          status: r.status as ShiftStatus,
          openedAt: r.openedAt.toISOString(),
          closedAt: r.closedAt?.toISOString() ?? null,
        })),
      };
    });
  }

  /** Aprobar un cierre con diferencia. Si lo aprueba quien cerró, debe explicarlo (auditoría). */
  approve(shiftId: string, body: ApproveInput): Promise<{ ok: true }> {
    return this.run(async (tx, tenantId, user) => {
      const [s] = await tx
        .select()
        .from(cashShifts)
        .where(eq(cashShifts.id, shiftId))
        .for('update');
      if (!s)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese turno.',
          404,
        );
      if (s.status !== 'PENDIENTE_APROBACION')
        throw new BusinessError(
          'NO_PENDIENTE',
          'Ese turno no está esperando aprobación.',
          409,
        );
      if (s.closedBy === user.id && (body.notes?.length ?? 0) < 5)
        throw new BusinessError(
          'FALTA_EXPLICACION',
          'Cerraste tú esta caja: escribe una explicación para aprobarla (queda en la auditoría).',
          422,
        );
      await tx
        .update(cashShifts)
        .set({
          status: 'CLOSED',
          approvedBy: user.id,
          approvedAt: new Date(),
          approvalNotes: body.notes ?? null,
        })
        .where(eq(cashShifts.id, shiftId));
      await this.audit.record(tx, {
        tenantId,
        action: 'DESCUADRE_APROBADO',
        entity: 'cash_shift',
        entityId: shiftId,
        after: { differenceCop: s.differenceCop },
        reason: body.notes ?? null,
      });
      return { ok: true as const };
    });
  }

  /** Informe X (turno abierto) o Z (cerrado). Solo administración: trae el efectivo esperado. */
  report(shiftId: string): Promise<ShiftReport> {
    return this.run(async (tx, tenantId) => {
      const closer = alias(users, 'closer');
      const approver = alias(users, 'approver');
      const [s] = await tx
        .select({
          shift: cashShifts,
          openedBy: users.fullName,
          closedBy: closer.fullName,
          approvedBy: approver.fullName,
        })
        .from(cashShifts)
        .innerJoin(users, eq(users.id, cashShifts.openedBy))
        .leftJoin(closer, eq(closer.id, cashShifts.closedBy))
        .leftJoin(approver, eq(approver.id, cashShifts.approvedBy))
        .where(eq(cashShifts.id, shiftId));
      if (!s)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese turno.',
          404,
        );
      const settings = await readSettings(tx, tenantId);
      const byMethod = await tx
        .select({
          method: paymentMethods.name,
          isCash: paymentMethods.isCash,
          count: sql<number>`count(*)`.mapWith(Number),
          amountCop: sql<number>`sum(${payments.amountCop})`.mapWith(Number),
          tipCop: sql<number>`sum(${payments.tipCop})`.mapWith(Number),
          feeCop: sql<number>`sum(${payments.feeCop})`.mapWith(Number),
        })
        .from(payments)
        .innerJoin(paymentMethods, eq(paymentMethods.id, payments.methodId))
        .where(and(eq(payments.shiftId, shiftId), isNull(payments.voidedAt)))
        .groupBy(
          paymentMethods.name,
          paymentMethods.isCash,
          paymentMethods.sort,
        )
        .orderBy(asc(paymentMethods.sort));
      const [ord] = await tx
        .execute<{ n: string; disc: string; fees: string; lines: string }>(
          sql`
        select count(*) as n, coalesce(sum(o.discount_cop), 0) as disc,
               coalesce(sum(o.delivery_fee_cop), 0) as fees, coalesce(sum(o.total_cop), 0) as lines
        from ${orders} o
        where o.status = 'CLOSED' and exists (
          select 1 from ${payments} p where p.order_id = o.id and p.shift_id = ${shiftId} and p.voided_at is null)`,
        )
        .then((x) => x.rows);
      const [voided] = await tx
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(payments)
        .where(
          and(eq(payments.shiftId, shiftId), isNotNull(payments.voidedAt)),
        );
      const [mv] = await tx
        .select({
          ins: sql<number>`coalesce(sum(${cashMovements.amountCop}) filter (where ${cashMovements.direction} = 'IN'), 0)`.mapWith(
            Number,
          ),
          outs: sql<number>`coalesce(sum(${cashMovements.amountCop}) filter (where ${cashMovements.direction} = 'OUT'), 0)`.mapWith(
            Number,
          ),
        })
        .from(cashMovements)
        .where(eq(cashMovements.shiftId, shiftId));
      const sales = byMethod.reduce((t, m) => t + m.amountCop, 0);
      const sh = s.shift;
      return {
        kind: sh.status === 'OPEN' ? 'X' : 'Z',
        shift: {
          id: sh.id,
          number: sh.number,
          status: sh.status as ShiftStatus,
          openedAt: sh.openedAt.toISOString(),
          openedBy: s.openedBy,
          closedAt: sh.closedAt?.toISOString() ?? null,
          closedBy: s.closedBy,
          approvedBy: s.approvedBy,
          closeNotes: sh.closeNotes,
          approvalNotes: sh.approvalNotes,
        },
        byMethod,
        ordersClosed: Number(ord?.n ?? 0),
        salesCop: sales,
        discountsCop: Number(ord?.disc ?? 0),
        deliveryFeesCop: Number(ord?.fees ?? 0),
        tipsCop: byMethod.reduce((t, m) => t + m.tipCop, 0),
        feesCop: byMethod.reduce((t, m) => t + m.feeCop, 0),
        incCop: settings.incEnabled
          ? includedTax(sales, settings.incRateBp)
          : 0,
        voidedPayments: voided?.n ?? 0,
        movementsInCop: mv?.ins ?? 0,
        movementsOutCop: mv?.outs ?? 0,
        openingFloatCop: sh.openingFloatCop,
        expectedCashCop:
          sh.expectedCashCop ??
          (await this.expectedCash(tx, sh.id, sh.openingFloatCop)),
        countedCashCop: sh.countedCashCop,
        differenceCop: sh.differenceCop,
      };
    });
  }

  // ---- Domicilios -------------------------------------------------------------------------------

  /** Autocompletar por celular: el último domicilio a ese número o el cliente de Puntos. */
  customerByPhone(phone: string): Promise<DeliveryCustomer> {
    return this.run(async (tx) => {
      const [last] = await tx
        .select({
          name: orders.customerName,
          address: orders.deliveryAddress,
          reference: orders.deliveryReference,
        })
        .from(orders)
        .where(eq(orders.deliveryPhone, phone))
        .orderBy(desc(orders.openedAt))
        .limit(1);
      if (last) return { found: true, ...last };
      const [c] = await tx
        .select({ name: customers.name, address: customers.address })
        .from(customers)
        .where(eq(customers.phone, phone))
        .limit(1);
      if (c)
        return {
          found: true,
          name: c.name,
          address: c.address,
          reference: null,
        };
      return { found: false, name: null, address: null, reference: null };
    });
  }

  /** Tablero: domicilios abiertos y los entregados en las últimas 12 horas. */
  deliveries(): Promise<Deliveries> {
    return this.run(async (tx) => {
      const rows = await tx
        .select({
          orderId: orders.id,
          number: orders.number,
          status: orders.status,
          customerName: orders.customerName,
          phone: orders.deliveryPhone,
          address: orders.deliveryAddress,
          reference: orders.deliveryReference,
          deliveryStatus: orders.deliveryStatus,
          riderName: orders.riderName,
          totalCop: orders.totalCop,
          discountCop: orders.discountCop,
          deliveryFeeCop: orders.deliveryFeeCop,
          paidCop: orders.paidCop,
          openedAt: orders.openedAt,
          dispatchedAt: orders.dispatchedAt,
          deliveredAt: orders.deliveredAt,
          lineCount:
            sql<number>`(select count(*) from ${orderLines} l where l.order_id = ${orders.id} and l.status <> 'ANULADO')`.mapWith(
              Number,
            ),
          readyCount:
            sql<number>`(select count(*) from ${orderLines} l where l.order_id = ${orders.id} and l.status in ('LISTO', 'ENTREGADO'))`.mapWith(
              Number,
            ),
        })
        .from(orders)
        .where(
          and(
            eq(orders.type, 'DOMICILIO'),
            sql`${orders.status} <> 'VOIDED'`,
            sql`(${orders.deliveryStatus} <> 'ENTREGADO' or ${orders.deliveredAt} > now() - interval '12 hours' or ${orders.status} = 'OPEN')`,
          ),
        )
        .orderBy(asc(orders.openedAt));
      return {
        deliveries: rows.map((r) => ({
          orderId: r.orderId,
          number: r.number,
          status: r.status as 'OPEN' | 'CLOSED' | 'VOIDED',
          customerName: r.customerName,
          phone: r.phone!,
          address: r.address!,
          reference: r.reference,
          deliveryStatus: r.deliveryStatus as
            'PENDIENTE' | 'EN_CAMINO' | 'ENTREGADO',
          riderName: r.riderName,
          totalCop: r.totalCop,
          dueCop: dueOf(r),
          readyCount: r.readyCount,
          lineCount: r.lineCount,
          openedAt: r.openedAt.toISOString(),
          dispatchedAt: r.dispatchedAt?.toISOString() ?? null,
          deliveredAt: r.deliveredAt?.toISOString() ?? null,
        })),
      };
    });
  }

  /** Despachar: sale con el domiciliario; los platos quedan como entregados (salieron de cocina). */
  dispatch(orderId: string, body: DispatchInput): Promise<{ ok: true }> {
    return this.run(async (tx, tenantId, user) => {
      const o = await this.lockDelivery(tx, orderId);
      if (o.deliveryStatus !== 'PENDIENTE')
        throw new BusinessError(
          'YA_DESPACHADO',
          'Ese domicilio ya salió.',
          409,
        );
      const now = new Date();
      await tx
        .update(orders)
        .set({
          deliveryStatus: 'EN_CAMINO',
          riderName: body.riderName,
          dispatchedAt: now,
          updatedAt: now,
        })
        .where(eq(orders.id, orderId));
      await tx
        .update(orderLines)
        .set({ status: 'ENTREGADO', deliveredAt: now, deliveredBy: user.id })
        .where(
          and(
            eq(orderLines.orderId, orderId),
            inArray(orderLines.status, ['PENDIENTE', 'PREPARANDO', 'LISTO']),
          ),
        );
      void tenantId;
      return { ok: true as const };
    });
  }

  delivered(orderId: string): Promise<{ ok: true }> {
    return this.run(async (tx) => {
      const o = await this.lockDelivery(tx, orderId);
      if (o.deliveryStatus !== 'EN_CAMINO')
        throw new BusinessError(
          'NO_EN_CAMINO',
          'Primero despacha el domicilio.',
          409,
        );
      const now = new Date();
      await tx
        .update(orders)
        .set({ deliveryStatus: 'ENTREGADO', deliveredAt: now, updatedAt: now })
        .where(eq(orders.id, orderId));
      return { ok: true as const };
    });
  }

  // ---- Ayudantes --------------------------------------------------------------------------------

  private async lockOrder(tx: Tx, orderId: string) {
    const [o] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .for('update');
    if (!o) throw orderNotFound();
    if (o.status !== 'OPEN')
      throw new BusinessError(
        'PEDIDO_CERRADO',
        'Ese pedido ya está cobrado o anulado.',
        409,
      );
    return o;
  }

  private async lockDelivery(tx: Tx, orderId: string) {
    const [o] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .for('update');
    if (!o || o.type !== 'DOMICILIO')
      throw new BusinessError(
        'NO_ENCONTRADO',
        'No encontramos ese domicilio.',
        404,
      );
    if (o.status === 'VOIDED')
      throw new BusinessError(
        'PEDIDO_ANULADO',
        'Ese domicilio está anulado.',
        409,
      );
    return o;
  }
}
