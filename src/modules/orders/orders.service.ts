import { Injectable } from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import {
  depleteLines,
  onLinesFired,
  reverseLines,
} from '../inventory/inventory';
import type { z } from 'zod';
import type {
  kitchenBoardSchema,
  openOrdersSchema,
  orderSchema,
} from '../../core/api/contract';
import type { Principal } from '../../core/auth/principal';
import { tenantScopeOf } from '../../core/auth/principal';
import { mainBranch } from '../../core/db/catalog-helpers';
import type { Database } from '../../core/db/database';
import {
  diningTables,
  kitchenStations,
  memberships,
  menuCategories,
  modifierGroups,
  modifiers,
  orderEvents,
  orderLineModifiers,
  orderLines,
  orderRequests,
  orders,
  orderTables,
  productModifierGroups,
  products,
  productVariants,
  tenantSettings,
  users,
} from '../../core/db/schema';
import { inTenant, pgConstraint, pgErrorCode, type Tx } from '../../core/db/tx';
import { readSettings } from '../settings/settings';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import type {
  AddLines,
  CreateOrder,
  PaperOrder,
  KitchenStatus,
  LineInput,
  Reassign,
  SetTables,
  VoidInput,
} from './orders.schemas';

/** Contrato: src/core/api/contract.ts. */
export type OrderView = z.infer<typeof orderSchema>;
export type OpenOrders = z.infer<typeof openOrdersSchema>;
export type KitchenBoard = z.infer<typeof kitchenBoardSchema>;
type KitchenLineStatus =
  KitchenBoard['tickets'][number]['lines'][number]['status'];

type DeliveryStatus = 'PENDIENTE' | 'EN_CAMINO' | 'ENTREGADO';

/** Lo que falta por cobrar: platos − descuento + domicilio − pagado (nunca negativo). */
export function dueOf(o: {
  totalCop: number;
  discountCop: number;
  deliveryFeeCop: number;
  paidCop: number;
}): number {
  return Math.max(0, o.totalCop - o.discountCop + o.deliveryFeeCop - o.paidCop);
}

const notFound = () =>
  new BusinessError('NO_ENCONTRADO', 'No encontramos ese pedido.', 404);

const natural = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

/** Precio con la promoción DESCUENTO aplicada (redondeado a la centena, como se cobra). */
export function promoPrice(
  priceCop: number,
  kind: string | null,
  pct: number | null,
): number {
  if (kind !== 'DESCUENTO' || !pct) return priceCop;
  return Math.round((priceCop * (100 - pct)) / 100 / 100) * 100;
}

/** En promoción: con 2x1, descuento o combo, o en una categoría «Promociones». */
export function isPromo(kind: string | null, categoryName: string): boolean {
  return !!kind || /^promo/i.test(categoryName.trim());
}

export interface PricedLine {
  id: string;
  input: LineInput;
  stationId: string | null;
  productName: string;
  variantName: string;
  categoryName: string;
  unitPriceCop: number;
  modifiersCop: number;
  lineTotalCop: number;
  mods: { id: string; name: string; priceDeltaCop: number; qty: number }[];
  /** En promoción (2x1, descuento, combo o en la categoría Promociones): sin códigos de descuento. */
  promo: boolean;
}

/**
 * Pedidos del mesero y comandas de cocina. Los precios salen SIEMPRE de la carta vigente (el
 * cuerpo no trae precios); cada envío lleva una clave de idempotencia; nada se borra, se anula.
 */
@Injectable()
export class OrdersService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
  ) {}

  private run<T>(
    fn: (tx: Tx, tenantId: string, user: Principal) => Promise<T>,
  ): Promise<T> {
    const user = this.auth.requireUser();
    const scope = tenantScopeOf(user);
    return inTenant(this.db, scope, (tx) => fn(tx, scope.tenantId, user));
  }

  /**
   * Envíos del mismo restaurante en fila (bloqueo de la transacción): numerar pedidos, ocupar
   * mesas y revisar la clave de idempotencia sin carreras. Un restaurante envía pocos por segundo.
   */
  private async lock(tx: Tx, tenantId: string) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${tenantId}, 42))`,
    );
  }

  private async seenKey(tx: Tx, tenantId: string, key: string) {
    const [r] = await tx
      .select({ orderId: orderRequests.orderId })
      .from(orderRequests)
      .where(
        and(eq(orderRequests.tenantId, tenantId), eq(orderRequests.key, key)),
      );
    return r?.orderId ?? null;
  }

  // ---- Mesero -----------------------------------------------------------------------------------

  async create(key: string, body: CreateOrder): Promise<OrderView> {
    try {
      return await this.run(async (tx, tenantId, user) => {
        await this.lock(tx, tenantId);
        const seen = await this.seenKey(tx, tenantId, key);
        if (seen) return this.read(tx, tenantId, seen);

        let table: { id: string; label: string } | undefined;
        if (body.type === 'MESA') {
          [table] = await tx
            .select({ id: diningTables.id, label: diningTables.label })
            .from(diningTables)
            .where(
              and(
                eq(diningTables.id, body.tableId!),
                eq(diningTables.isActive, true),
              ),
            );
          if (!table)
            throw new BusinessError(
              'NO_ENCONTRADO',
              'No encontramos esa mesa.',
              404,
            );
          await this.assertTableFree(tx, table);
        }

        const priced = await this.price(tx, body.lines);
        const [{ next }] = (await tx
          .select({
            next: sql<number>`coalesce(max(${orders.number}), 0) + 1`.mapWith(
              Number,
            ),
          })
          .from(orders)
          .where(eq(orders.tenantId, tenantId))) as [{ next: number }];
        const orderId = newId();
        await tx.insert(orders).values({
          id: orderId,
          tenantId,
          branchId: await mainBranch(tx, tenantId),
          number: next,
          type: body.type,
          waiterId: user.id,
          customerName: body.customerName ?? null,
          notes: body.notes ?? null,
          totalCop: 0,
          batches: 0,
          ...(body.delivery
            ? {
                deliveryPhone: body.delivery.phone,
                deliveryAddress: body.delivery.address,
                deliveryReference: body.delivery.reference ?? null,
                deliveryStatus: 'PENDIENTE',
                deliveryFeeCop:
                  body.delivery.feeCop ??
                  (await readSettings(tx, tenantId)).deliveryFeeDefaultCop,
              }
            : {}),
        });
        if (table)
          await tx
            .insert(orderTables)
            .values({ tenantId, orderId, tableId: table.id });
        await this.insertBatch(tx, tenantId, orderId, 1, priced, user.id);
        await tx
          .insert(orderRequests)
          .values({ tenantId, key, orderId, batch: 1 });
        await this.event(tx, tenantId, orderId, user.id, 'PEDIDO_CREADO', {
          number: next,
          type: body.type,
          table: table?.label ?? null,
          lines: priced.length,
        });
        return this.read(tx, tenantId, orderId);
      });
    } catch (error) {
      throw this.explain(error);
    }
  }

  /**
   * Contingencia: carga una comanda de papel. Sale con la hora del papel, ya entregada (no pasa por
   * cocina), descuenta inventario y queda abierta para cobrarla en el turno. La misma hoja no entra
   * dos veces.
   */
  async createPaper(body: PaperOrder): Promise<OrderView> {
    const at = new Date(body.paperAt);
    if (
      at.getTime() > Date.now() + 5 * 60_000 ||
      at.getTime() < Date.now() - 7 * 86_400_000
    )
      throw new BusinessError(
        'HORA_INVALIDA',
        'La hora de la hoja debe ser de los últimos 7 días (y no en el futuro).',
        422,
      );
    try {
      return await this.run(async (tx, tenantId, user) => {
        const orderId = await this.paperIn(tx, tenantId, user.id, body);
        return this.read(tx, tenantId, orderId);
      });
    } catch (error) {
      throw this.paperError(error, body.paperRef);
    }
  }

  /** Traduce la hoja repetida a un mensaje claro. */
  paperError(error: unknown, paperRef: string) {
    if (
      pgErrorCode(error) === '23505' &&
      pgConstraint(error) === 'orders_paper_ref_uq'
    )
      return new BusinessError(
        'HOJA_REPETIDA',
        `La hoja ${paperRef} ya se cargó.`,
        409,
      );
    return this.explain(error);
  }

  /**
   * Crea la comanda de papel dentro de la transacción dada y devuelve su id. El modo contingencia
   * la usa con `contingencyDayId` para cargar una jornada completa de una vez.
   */
  async paperIn(
    tx: Tx,
    tenantId: string,
    userId: string,
    body: PaperOrder,
    contingencyDayId?: string,
  ): Promise<string> {
    const at = new Date(body.paperAt);
    const user = { id: userId };
    await this.lock(tx, tenantId);
    let table: { id: string; label: string } | undefined;
    if (body.type === 'MESA') {
      if (!body.tableId)
        throw new BusinessError('SIN_MESA', 'Elige la mesa de la hoja.', 422);
      [table] = await tx
        .select({ id: diningTables.id, label: diningTables.label })
        .from(diningTables)
        .where(eq(diningTables.id, body.tableId));
      if (!table)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos esa mesa.',
          404,
        );
    }
    const priced = await this.price(tx, body.lines);
    const [{ next }] = (await tx
      .select({
        next: sql<number>`coalesce(max(${orders.number}), 0) + 1`.mapWith(
          Number,
        ),
      })
      .from(orders)
      .where(eq(orders.tenantId, tenantId))) as [{ next: number }];
    const orderId = newId();
    await tx.insert(orders).values({
      id: orderId,
      tenantId,
      branchId: await mainBranch(tx, tenantId),
      number: next,
      type: body.type,
      waiterId: user.id,
      customerName: body.customerName ?? null,
      totalCop: 0,
      batches: 0,
      source: 'MANUAL',
      paperAt: at,
      paperRef: body.paperRef,
      openedAt: at,
      contingencyDayId: contingencyDayId ?? null,
    });
    // La mesa queda anotada pero no ocupada: el papel es de un momento que ya pasó.
    if (table)
      await tx
        .insert(orderTables)
        .values({ tenantId, orderId, tableId: table.id, isOpen: false });
    await this.insertBatch(tx, tenantId, orderId, 1, priced, user.id);
    await tx
      .update(orderLines)
      .set({ status: 'ENTREGADO', firedAt: at })
      .where(eq(orderLines.orderId, orderId));
    await depleteLines(
      tx,
      tenantId,
      priced.map((p) => p.id),
      user.id,
      contingencyDayId ? { at, contingencyDayId } : undefined,
    );
    await this.event(tx, tenantId, orderId, user.id, 'PEDIDO_CREADO', {
      number: next,
      type: body.type,
      table: table?.label ?? null,
      lines: priced.length,
      paperRef: body.paperRef,
    });
    return orderId;
  }

  async addLines(
    orderId: string,
    key: string,
    body: AddLines,
  ): Promise<OrderView> {
    return this.run(async (tx, tenantId, user) => {
      await this.lock(tx, tenantId);
      const seen = await this.seenKey(tx, tenantId, key);
      if (seen) {
        if (seen !== orderId)
          throw new BusinessError(
            'CLAVE_REPETIDA',
            'Esa clave de envío ya se usó en otro pedido.',
            409,
          );
        return this.read(tx, tenantId, orderId);
      }
      const order = await this.openOrder(tx, orderId);
      const priced = await this.price(tx, body.lines);
      const batch = order.batches + 1;
      await this.insertBatch(tx, tenantId, orderId, batch, priced, user.id);
      await tx.insert(orderRequests).values({ tenantId, key, orderId, batch });
      await this.event(tx, tenantId, orderId, user.id, 'PLATOS_AGREGADOS', {
        batch,
        lines: priced.length,
      });
      return this.read(tx, tenantId, orderId);
    });
  }

  async get(orderId: string): Promise<OrderView> {
    return this.run((tx, tenantId) => this.read(tx, tenantId, orderId));
  }

  async listOpen(): Promise<OpenOrders> {
    return this.run(async (tx) => {
      const rows = await tx
        .select({
          id: orders.id,
          number: orders.number,
          type: orders.type,
          waiterId: orders.waiterId,
          waiterName: users.fullName,
          customerName: orders.customerName,
          totalCop: orders.totalCop,
          discountCop: orders.discountCop,
          deliveryFeeCop: orders.deliveryFeeCop,
          paidCop: orders.paidCop,
          deliveryStatus: orders.deliveryStatus,
          billRequestedAt: orders.billRequestedAt,
          openedAt: orders.openedAt,
        })
        .from(orders)
        .innerJoin(users, eq(users.id, orders.waiterId))
        .where(eq(orders.status, 'OPEN'))
        .orderBy(asc(orders.number));
      const ids = rows.map((r) => r.id);
      const tables = await this.tablesOf(tx, ids);
      const counts = ids.length
        ? await tx
            .select({
              orderId: orderLines.orderId,
              lineCount:
                sql<number>`count(*) filter (where ${orderLines.status} <> 'ANULADO')`.mapWith(
                  Number,
                ),
              readyCount:
                sql<number>`count(*) filter (where ${orderLines.status} = 'LISTO')`.mapWith(
                  Number,
                ),
            })
            .from(orderLines)
            .where(inArray(orderLines.orderId, ids))
            .groupBy(orderLines.orderId)
        : [];
      const countOf = new Map(counts.map((c) => [c.orderId, c]));
      return {
        orders: rows.map((r) => ({
          id: r.id,
          number: r.number,
          type: r.type as OrderView['type'],
          tables: tables.get(r.id) ?? [],
          waiter: { id: r.waiterId, name: r.waiterName },
          customerName: r.customerName,
          totalCop: r.totalCop,
          dueCop: dueOf(r),
          deliveryStatus: r.deliveryStatus as DeliveryStatus | null,
          billRequestedAt: r.billRequestedAt?.toISOString() ?? null,
          openedAt: r.openedAt.toISOString(),
          lineCount: countOf.get(r.id)?.lineCount ?? 0,
          readyCount: countOf.get(r.id)?.readyCount ?? 0,
        })),
      };
    });
  }

  async requestBill(orderId: string): Promise<OrderView> {
    return this.run(async (tx, tenantId, user) => {
      await this.openOrder(tx, orderId);
      await tx
        .update(orders)
        .set({ billRequestedAt: new Date() })
        .where(eq(orders.id, orderId));
      await this.event(tx, tenantId, orderId, user.id, 'CUENTA_PEDIDA', null);
      return this.read(tx, tenantId, orderId);
    });
  }

  /** Anula un plato con motivo. Si la cocina ya lo había empezado queda marcado (merma). */
  async voidLine(
    orderId: string,
    lineId: string,
    body: VoidInput,
  ): Promise<OrderView> {
    return this.run(async (tx, tenantId, user) => {
      await this.openOrder(tx, orderId);
      const [line] = await tx
        .select({ status: orderLines.status, name: orderLines.productName })
        .from(orderLines)
        .where(and(eq(orderLines.id, lineId), eq(orderLines.orderId, orderId)));
      if (!line)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese plato en el pedido.',
          404,
        );
      if (line.status === 'ANULADO')
        throw new BusinessError(
          'YA_ANULADO',
          'Ese plato ya estaba anulado.',
          409,
        );
      await tx
        .update(orderLines)
        .set({
          status: 'ANULADO',
          voidedAt: new Date(),
          voidedBy: user.id,
          voidReason: body.reason,
          voidedAfterStart: line.status !== 'PENDIENTE',
        })
        .where(eq(orderLines.id, lineId));
      if (line.status === 'PENDIENTE')
        await reverseLines(tx, tenantId, [lineId], user.id);
      await this.recomputeTotal(tx, orderId);
      await this.event(tx, tenantId, orderId, user.id, 'PLATO_ANULADO', {
        lineId,
        product: line.name,
        reason: body.reason,
        afterStart: line.status !== 'PENDIENTE',
      });
      return this.read(tx, tenantId, orderId);
    });
  }

  /** Anula el pedido completo (caja o administración): libera la mesa. */
  async voidOrder(orderId: string, body: VoidInput): Promise<OrderView> {
    return this.run(async (tx, tenantId, user) => {
      const o = await this.openOrder(tx, orderId);
      if (o.paidCop > 0)
        throw new BusinessError(
          'PEDIDO_CON_PAGOS',
          'Ese pedido ya tiene pagos: anula primero los pagos (con autorización) y después el pedido.',
          409,
        );
      const now = new Date();
      const pending = await tx
        .select({ id: orderLines.id })
        .from(orderLines)
        .where(
          and(
            eq(orderLines.orderId, orderId),
            eq(orderLines.status, 'PENDIENTE'),
          ),
        );
      await tx
        .update(orderLines)
        .set({
          status: 'ANULADO',
          voidedAt: now,
          voidedBy: user.id,
          voidReason: body.reason,
          voidedAfterStart: sql`${orderLines.status} <> 'PENDIENTE'`,
        })
        .where(
          and(
            eq(orderLines.orderId, orderId),
            sql`${orderLines.status} <> 'ANULADO'`,
          ),
        );
      await tx
        .update(orderTables)
        .set({ isOpen: false })
        .where(eq(orderTables.orderId, orderId));
      await tx
        .update(orders)
        .set({
          status: 'VOIDED',
          totalCop: 0,
          voidedAt: now,
          voidedBy: user.id,
          voidReason: body.reason,
          closedAt: now,
        })
        .where(eq(orders.id, orderId));
      await reverseLines(
        tx,
        tenantId,
        pending.map((l) => l.id),
        user.id,
      );
      await this.event(tx, tenantId, orderId, user.id, 'PEDIDO_ANULADO', {
        reason: body.reason,
      });
      return this.read(tx, tenantId, orderId);
    });
  }

  /**
   * Mover o unir mesas: el pedido queda en `tableIds` (una mesa = mover; varias = unir). Las mesas
   * nuevas deben estar libres; las que salen quedan libres. La comanda cambia de rótulo en cocina.
   */
  async setTables(orderId: string, body: SetTables): Promise<OrderView> {
    try {
      return await this.run(async (tx, tenantId, user) => {
        await this.lock(tx, tenantId);
        await this.openOrder(tx, orderId);
        const [o] = await tx
          .select({ type: orders.type })
          .from(orders)
          .where(eq(orders.id, orderId));
        if (o?.type !== 'MESA')
          throw new BusinessError(
            'NO_ES_DE_MESA',
            'Un pedido para llevar o domicilio no tiene mesa.',
            409,
          );
        const wanted = [...new Set(body.tableIds)];
        const found = await tx
          .select({ id: diningTables.id, label: diningTables.label })
          .from(diningTables)
          .where(
            and(
              inArray(diningTables.id, wanted),
              eq(diningTables.isActive, true),
            ),
          );
        if (found.length !== wanted.length)
          throw new BusinessError(
            'NO_ENCONTRADO',
            'No encontramos una de esas mesas.',
            404,
          );
        const current = await tx
          .select({ tableId: orderTables.tableId, isOpen: orderTables.isOpen })
          .from(orderTables)
          .where(eq(orderTables.orderId, orderId));
        const mine = new Set(
          current.filter((c) => c.isOpen).map((c) => c.tableId),
        );
        for (const t of found)
          if (!mine.has(t.id)) await this.assertTableFree(tx, t);
        const before = (await this.tablesOf(tx, [orderId])).get(orderId) ?? [];
        const now = new Date();
        // Las que salen: libres y ocultas en el pedido.
        await tx
          .update(orderTables)
          .set({ isOpen: false, removedAt: now })
          .where(
            and(
              eq(orderTables.orderId, orderId),
              eq(orderTables.isOpen, true),
              notInArray(orderTables.tableId, wanted),
            ),
          );
        for (const t of found)
          if (!mine.has(t.id))
            await tx
              .insert(orderTables)
              .values({ tenantId, orderId, tableId: t.id })
              .onConflictDoUpdate({
                target: [orderTables.orderId, orderTables.tableId],
                set: { isOpen: true, removedAt: null },
              });
        await this.event(tx, tenantId, orderId, user.id, 'MESAS_CAMBIADAS', {
          before: before.map((t) => t.label),
          after: found.map((t) => t.label),
        });
        return this.read(tx, tenantId, orderId);
      });
    } catch (error) {
      throw this.explain(error);
    }
  }

  /** Pasar el pedido a otro mesero (caja o administración). */
  async reassign(orderId: string, body: Reassign): Promise<OrderView> {
    return this.run(async (tx, tenantId, user) => {
      await this.openOrder(tx, orderId);
      const [w] = await tx
        .select({ id: users.id, name: users.fullName })
        .from(users)
        .innerJoin(memberships, eq(memberships.userId, users.id))
        .where(
          and(
            eq(users.id, body.waiterId),
            eq(memberships.tenantId, tenantId),
            eq(memberships.isActive, true),
            inArray(memberships.role, ['MESERO', 'CAJERO', 'ADMIN']),
          ),
        );
      if (!w)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'Esa persona no atiende mesas en este restaurante.',
          404,
        );
      await tx
        .update(orders)
        .set({ waiterId: w.id, updatedAt: new Date() })
        .where(eq(orders.id, orderId));
      await this.event(tx, tenantId, orderId, user.id, 'MESERO_CAMBIADO', {
        to: w.name,
      });
      return this.read(tx, tenantId, orderId);
    });
  }

  /** "Salió": el plato llegó a la mesa. Caja, administración o el mesero dueño del pedido. */
  async deliver(orderId: string, lineId: string): Promise<OrderView> {
    return this.run(async (tx, tenantId, user) => {
      const order = await this.openOrder(tx, orderId);
      if (user.role === 'MESERO' && order.waiterId !== user.id)
        throw new BusinessError(
          'NO_ES_TU_PEDIDO',
          'Ese pedido es de otro mesero: solo él, la caja o el administrador marcan que salió.',
          403,
        );
      const [line] = await tx
        .update(orderLines)
        .set({
          status: 'ENTREGADO',
          deliveredAt: new Date(),
          deliveredBy: user.id,
        })
        .where(
          and(
            eq(orderLines.id, lineId),
            eq(orderLines.orderId, orderId),
            inArray(orderLines.status, ['PENDIENTE', 'PREPARANDO', 'LISTO']),
          ),
        )
        .returning({ name: orderLines.productName });
      if (!line)
        throw new BusinessError(
          'PLATO_NO_DISPONIBLE',
          'Ese plato ya salió o está anulado.',
          409,
        );
      await this.event(tx, tenantId, orderId, user.id, 'PLATO_SALIO', {
        lineId,
        product: line.name,
      });
      return this.read(tx, tenantId, orderId);
    });
  }

  // ---- Cocina -----------------------------------------------------------------------------------

  async kitchenBoard(stationId?: string): Promise<KitchenBoard> {
    return this.run(async (tx, tenantId) => {
      const [cfg] = await tx
        .select({
          delayedMin: tenantSettings.kdsDelayedMin,
          lateMin: tenantSettings.kdsLateMin,
          bell: tenantSettings.kdsBellEnabled,
          recallMin: tenantSettings.kdsRecallMin,
        })
        .from(tenantSettings)
        .where(eq(tenantSettings.tenantId, tenantId));
      if (!cfg) throw new Error('El restaurante no tiene configuración');
      const stations = await tx
        .select({ id: kitchenStations.id, name: kitchenStations.name })
        .from(kitchenStations)
        .where(eq(kitchenStations.isActive, true))
        .orderBy(asc(kitchenStations.sort), asc(kitchenStations.name));
      const lines = await tx
        .select({
          id: orderLines.id,
          orderId: orderLines.orderId,
          batch: orderLines.batch,
          stationId: orderLines.stationId,
          productName: orderLines.productName,
          variantName: orderLines.variantName,
          qty: orderLines.qty,
          notes: orderLines.notes,
          status: orderLines.status,
          firedAt: orderLines.firedAt,
          voidReason: orderLines.voidReason,
          voidedAfterStart: orderLines.voidedAfterStart,
          number: orders.number,
          type: orders.type,
          customerName: orders.customerName,
        })
        .from(orderLines)
        .innerJoin(orders, eq(orders.id, orderLines.orderId))
        .where(
          and(
            or(
              and(
                eq(orders.status, 'OPEN'),
                inArray(orderLines.status, [
                  'PENDIENTE',
                  'PREPARANDO',
                  'LISTO',
                ]),
              ),
              // Lo anulado se sigue viendo un rato (tachado) para que la cocina se entere.
              and(
                eq(orderLines.status, 'ANULADO'),
                gt(
                  orderLines.voidedAt,
                  sql`now() - make_interval(mins => ${cfg.recallMin})`,
                ),
              ),
            ),
            stationId ? eq(orderLines.stationId, stationId) : undefined,
          ),
        )
        .orderBy(asc(orderLines.firedAt), asc(orderLines.id));
      const mods = await this.modsOf(
        tx,
        lines.map((l) => l.id),
      );
      const tables = await this.tablesOf(tx, [
        ...new Set(lines.map((l) => l.orderId)),
      ]);
      const stationName = new Map(stations.map((s) => [s.id, s.name]));
      const tickets = new Map<string, KitchenBoard['tickets'][number]>();
      for (const l of lines) {
        const k = `${l.orderId}:${l.stationId ?? '-'}:${l.batch}`;
        let t = tickets.get(k);
        if (!t) {
          t = {
            orderId: l.orderId,
            number: l.number,
            type: l.type as OrderView['type'],
            tables: (tables.get(l.orderId) ?? []).map((x) => x.label),
            customerName: l.customerName,
            station: l.stationId
              ? { id: l.stationId, name: stationName.get(l.stationId) ?? '' }
              : null,
            batch: l.batch,
            firedAt: l.firedAt.toISOString(),
            lines: [],
          };
          tickets.set(k, t);
        }
        t.lines.push({
          id: l.id,
          productName: l.productName,
          variantName: l.variantName,
          qty: l.qty,
          notes: l.notes,
          modifiers: (mods.get(l.id) ?? []).map((m) =>
            m.qty > 1 ? `${m.qty}× ${m.name}` : m.name,
          ),
          status: l.status as KitchenLineStatus,
          voidReason: l.voidReason,
          voidedAfterStart: l.voidedAfterStart ?? false,
        });
      }
      const { recallMin: _r, ...settings } = cfg;
      return { tickets: [...tickets.values()], stations, settings };
    });
  }

  async setKitchenStatus(
    lineId: string,
    body: KitchenStatus,
  ): Promise<{ updated: number }> {
    return this.run(async (tx, tenantId, user) => {
      const from =
        body.status === 'PREPARANDO'
          ? ['PENDIENTE']
          : ['PENDIENTE', 'PREPARANDO'];
      const now = new Date();
      const [line] = await tx
        .update(orderLines)
        .set(
          body.status === 'PREPARANDO'
            ? { status: 'PREPARANDO', startedAt: now }
            : { status: 'LISTO', readyAt: now },
        )
        .where(and(eq(orderLines.id, lineId), inArray(orderLines.status, from)))
        .returning({
          orderId: orderLines.orderId,
          name: orderLines.productName,
        });
      if (!line)
        throw new BusinessError(
          'PLATO_NO_DISPONIBLE',
          'Ese plato ya cambió de estado o fue anulado. Actualiza la pantalla.',
          409,
        );
      await this.event(
        tx,
        tenantId,
        line.orderId,
        user.id,
        body.status === 'LISTO' ? 'PLATO_LISTO' : 'PLATO_EN_PREPARACION',
        { lineId, product: line.name },
      );
      return { updated: 1 };
    });
  }

  // ---- Ayudantes --------------------------------------------------------------------------------

  private async assertTableFree(tx: Tx, table: { id: string; label: string }) {
    const [busy] = await tx
      .select({ orderId: orders.id, number: orders.number })
      .from(orderTables)
      .innerJoin(orders, eq(orders.id, orderTables.orderId))
      .where(
        and(eq(orderTables.tableId, table.id), eq(orderTables.isOpen, true)),
      );
    if (busy)
      throw new BusinessError(
        'MESA_OCUPADA',
        `La mesa ${table.label} ya tiene el pedido #${busy.number}. Agrega los platos a ese pedido.`,
        409,
        { orderId: busy.orderId, number: busy.number },
      );
  }

  private async openOrder(tx: Tx, orderId: string) {
    const [o] = await tx
      .select({
        status: orders.status,
        batches: orders.batches,
        waiterId: orders.waiterId,
        paidCop: orders.paidCop,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for('update');
    if (!o) throw notFound();
    if (o.status !== 'OPEN')
      throw new BusinessError(
        'PEDIDO_CERRADO',
        'Ese pedido ya está cerrado o anulado.',
        409,
      );
    return o;
  }

  /** Precios desde la carta vigente; valida agotados y adicionales (mínimo y máximo por grupo). */
  async price(tx: Tx, input: LineInput[]): Promise<PricedLine[]> {
    const variantIds = [...new Set(input.map((l) => l.variantId))];
    const variants = await tx
      .select({
        id: productVariants.id,
        name: productVariants.name,
        priceCop: productVariants.priceCop,
        variantActive: productVariants.isActive,
        productId: products.id,
        productName: products.name,
        productActive: products.isActive,
        soldOut: products.isSoldOut,
        promoKind: products.promoKind,
        promoPct: products.promoPct,
        categoryName: menuCategories.name,
        categoryActive: menuCategories.isActive,
        stationId: menuCategories.stationId,
      })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .innerJoin(menuCategories, eq(menuCategories.id, products.categoryId))
      .where(inArray(productVariants.id, variantIds));
    const byId = new Map(variants.map((v) => [v.id, v]));
    const productIds = [...new Set(variants.map((v) => v.productId))];
    const allowed = productIds.length
      ? await tx
          .select({
            productId: productModifierGroups.productId,
            groupId: modifierGroups.id,
            groupName: modifierGroups.name,
            min: modifierGroups.minSelect,
            max: modifierGroups.maxSelect,
            modifierId: modifiers.id,
            modifierName: modifiers.name,
            priceDeltaCop: modifiers.priceDeltaCop,
          })
          .from(productModifierGroups)
          .innerJoin(
            modifierGroups,
            eq(modifierGroups.id, productModifierGroups.groupId),
          )
          .innerJoin(modifiers, eq(modifiers.groupId, modifierGroups.id))
          .where(
            and(
              inArray(productModifierGroups.productId, productIds),
              eq(productModifierGroups.isActive, true),
              eq(modifierGroups.isActive, true),
              eq(modifiers.isActive, true),
            ),
          )
      : [];

    return input.map((line) => {
      const v = byId.get(line.variantId);
      if (!v || !v.variantActive || !v.productActive || !v.categoryActive)
        throw new BusinessError(
          'PLATO_NO_DISPONIBLE',
          'Uno de los platos ya no está en la carta. Actualiza la carta e inténtalo de nuevo.',
          422,
          { variantId: line.variantId },
        );
      if (v.soldOut)
        throw new BusinessError(
          'AGOTADO',
          `${v.productName} está agotado hoy.`,
          422,
          { variantId: line.variantId },
        );
      const options = allowed.filter((a) => a.productId === v.productId);
      const mods = line.modifierIds.map((mid) => {
        const m = options.find((o) => o.modifierId === mid);
        if (!m)
          throw new BusinessError(
            'ADICIONAL_NO_PERMITIDO',
            `Un adicional no se ofrece con ${v.productName}.`,
            422,
            { variantId: line.variantId, modifierId: mid },
          );
        return m;
      });
      const groups = new Map(options.map((o) => [o.groupId, o]));
      for (const g of groups.values()) {
        const n = mods.filter((m) => m.groupId === g.groupId).length;
        if (n < g.min || n > g.max)
          throw new BusinessError(
            'ADICIONALES_INVALIDOS',
            n < g.min
              ? `${v.productName}: elige al menos ${g.min} en «${g.groupName}».`
              : `${v.productName}: en «${g.groupName}» se eligen hasta ${g.max}.`,
            422,
            { variantId: line.variantId, groupId: g.groupId },
          );
      }
      const modifiersCop = mods.reduce((s, m) => s + m.priceDeltaCop, 0);
      const unitPriceCop = promoPrice(v.priceCop, v.promoKind, v.promoPct);
      return {
        id: newId(),
        input: line,
        stationId: v.stationId,
        // 2x1: la cocina ve «(2x1)» y prepara dos por cada uno.
        productName:
          v.promoKind === 'DOS_X_UNO'
            ? `${v.productName} (2x1)`
            : v.productName,
        variantName: v.name,
        categoryName: v.categoryName,
        unitPriceCop,
        modifiersCop,
        lineTotalCop: line.qty * (unitPriceCop + modifiersCop),
        promo: isPromo(v.promoKind, v.categoryName),
        mods: [...new Set(mods)].map((m) => ({
          id: m.modifierId,
          name: m.modifierName,
          priceDeltaCop: m.priceDeltaCop,
          qty: mods.filter((x) => x === m).length,
        })),
      };
    });
  }

  private async insertBatch(
    tx: Tx,
    tenantId: string,
    orderId: string,
    batch: number,
    priced: PricedLine[],
    userId: string | null,
  ) {
    await tx.insert(orderLines).values(
      priced.map((p) => ({
        id: p.id,
        tenantId,
        orderId,
        batch,
        stationId: p.stationId,
        variantId: p.input.variantId,
        productName: p.productName,
        variantName: p.variantName,
        categoryName: p.categoryName,
        qty: p.input.qty,
        unitPriceCop: p.unitPriceCop,
        modifiersCop: p.modifiersCop,
        lineTotalCop: p.lineTotalCop,
        notes: p.input.notes ?? null,
      })),
    );
    const mods = priced.flatMap((p) =>
      p.mods.map((m) => ({
        tenantId,
        lineId: p.id,
        modifierId: m.id,
        name: m.name,
        priceDeltaCop: m.priceDeltaCop,
        qty: m.qty,
      })),
    );
    if (mods.length) await tx.insert(orderLineModifiers).values(mods);
    await onLinesFired(
      tx,
      tenantId,
      priced.map((p) => p.id),
      userId,
    );
    await tx
      .update(orders)
      .set({ batches: batch })
      .where(eq(orders.id, orderId));
    await this.recomputeTotal(tx, orderId);
  }

  private async recomputeTotal(tx: Tx, orderId: string) {
    await tx
      .update(orders)
      .set({
        totalCop: sql`(select coalesce(sum(${orderLines.lineTotalCop}), 0) from ${orderLines}
          where ${orderLines.orderId} = ${orderId} and ${orderLines.status} <> 'ANULADO')`,
      })
      .where(eq(orders.id, orderId));
  }

  private async event(
    tx: Tx,
    tenantId: string,
    orderId: string,
    actorId: string,
    type: string,
    payload: Record<string, unknown> | null,
  ) {
    await tx
      .insert(orderEvents)
      .values({ id: newId(), tenantId, orderId, actorId, type, payload });
  }

  private async tablesOf(tx: Tx, orderIds: string[]) {
    const out = new Map<string, { id: string; label: string }[]>();
    if (!orderIds.length) return out;
    const rows = await tx
      .select({
        orderId: orderTables.orderId,
        id: diningTables.id,
        label: diningTables.label,
      })
      .from(orderTables)
      .innerJoin(diningTables, eq(diningTables.id, orderTables.tableId))
      .where(
        and(
          inArray(orderTables.orderId, orderIds),
          isNull(orderTables.removedAt),
        ),
      );
    for (const r of rows.sort((a, b) => natural.compare(a.label, b.label))) {
      const list = out.get(r.orderId) ?? [];
      list.push({ id: r.id, label: r.label });
      out.set(r.orderId, list);
    }
    return out;
  }

  private async modsOf(tx: Tx, lineIds: string[]) {
    const out = new Map<
      string,
      { id: string; name: string; priceDeltaCop: number; qty: number }[]
    >();
    if (!lineIds.length) return out;
    const rows = await tx
      .select({
        lineId: orderLineModifiers.lineId,
        id: orderLineModifiers.modifierId,
        name: orderLineModifiers.name,
        priceDeltaCop: orderLineModifiers.priceDeltaCop,
        qty: orderLineModifiers.qty,
      })
      .from(orderLineModifiers)
      .where(inArray(orderLineModifiers.lineId, lineIds));
    for (const r of rows) {
      const list = out.get(r.lineId) ?? [];
      list.push({
        id: r.id,
        name: r.name,
        priceDeltaCop: r.priceDeltaCop,
        qty: r.qty,
      });
      out.set(r.lineId, list);
    }
    return out;
  }

  private async read(
    tx: Tx,
    _tenantId: string,
    orderId: string,
  ): Promise<OrderView> {
    const [o] = await tx
      .select({
        id: orders.id,
        number: orders.number,
        type: orders.type,
        status: orders.status,
        waiterId: orders.waiterId,
        waiterName: users.fullName,
        customerName: orders.customerName,
        notes: orders.notes,
        totalCop: orders.totalCop,
        discountCop: orders.discountCop,
        discountReason: orders.discountReason,
        deliveryFeeCop: orders.deliveryFeeCop,
        tipCop: orders.tipCop,
        paidCop: orders.paidCop,
        deliveryPhone: orders.deliveryPhone,
        deliveryAddress: orders.deliveryAddress,
        deliveryReference: orders.deliveryReference,
        deliveryStatus: orders.deliveryStatus,
        riderName: orders.riderName,
        dispatchedAt: orders.dispatchedAt,
        deliveredAt: orders.deliveredAt,
        billRequestedAt: orders.billRequestedAt,
        openedAt: orders.openedAt,
        closedAt: orders.closedAt,
      })
      .from(orders)
      .innerJoin(users, eq(users.id, orders.waiterId))
      .where(eq(orders.id, orderId));
    if (!o) throw notFound();
    const lines = await tx
      .select()
      .from(orderLines)
      .where(eq(orderLines.orderId, orderId))
      .orderBy(asc(orderLines.batch), asc(orderLines.id));
    const mods = await this.modsOf(
      tx,
      lines.map((l) => l.id),
    );
    const tables = await this.tablesOf(tx, [orderId]);
    return {
      id: o.id,
      number: o.number,
      type: o.type as OrderView['type'],
      status: o.status as OrderView['status'],
      tables: tables.get(orderId) ?? [],
      waiter: { id: o.waiterId, name: o.waiterName },
      customerName: o.customerName,
      notes: o.notes,
      totalCop: o.totalCop,
      discountCop: o.discountCop,
      discountReason: o.discountReason,
      deliveryFeeCop: o.deliveryFeeCop,
      tipCop: o.tipCop,
      paidCop: o.paidCop,
      dueCop: dueOf(o),
      delivery:
        o.deliveryAddress && o.deliveryPhone
          ? {
              phone: o.deliveryPhone,
              address: o.deliveryAddress,
              reference: o.deliveryReference,
              status: (o.deliveryStatus ?? 'PENDIENTE') as DeliveryStatus,
              riderName: o.riderName,
              dispatchedAt: o.dispatchedAt?.toISOString() ?? null,
              deliveredAt: o.deliveredAt?.toISOString() ?? null,
            }
          : null,
      billRequestedAt: o.billRequestedAt?.toISOString() ?? null,
      openedAt: o.openedAt.toISOString(),
      closedAt: o.closedAt?.toISOString() ?? null,
      lines: lines.map((l) => ({
        id: l.id,
        batch: l.batch,
        productName: l.productName,
        variantName: l.variantName,
        qty: l.qty,
        unitPriceCop: l.unitPriceCop,
        modifiersCop: l.modifiersCop,
        lineTotalCop: l.lineTotalCop,
        notes: l.notes,
        status: l.status as OrderView['lines'][number]['status'],
        modifiers: mods.get(l.id) ?? [],
        firedAt: l.firedAt.toISOString(),
        voidReason: l.voidReason,
      })),
    };
  }

  /** Dos envíos casi simultáneos a la misma mesa: el índice único lo frena; se explica igual. */
  private explain(error: unknown): unknown {
    if (
      pgErrorCode(error) === '23505' &&
      pgConstraint(error) === 'order_tables_open_uq'
    )
      return new BusinessError(
        'MESA_OCUPADA',
        'Esa mesa ya tiene un pedido abierto. Agrega los platos a ese pedido.',
        409,
      );
    return error;
  }
}
