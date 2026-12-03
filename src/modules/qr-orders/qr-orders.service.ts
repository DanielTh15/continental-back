import { Injectable } from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type {
  deliveryInfoSchema,
  deliveryRequestPublicSchema,
  deliveryRequestsSchema,
  qrRequestPublicSchema,
  qrRequestsSchema,
  qrSettingsViewSchema,
  qrTableSchema,
} from '../../core/api/contract';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import {
  diningTables,
  orders,
  orderTables,
  qrRequests,
  tenantSettings,
} from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { Realtime } from '../realtime/realtime';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import type { LineInput } from '../orders/orders.schemas';
import { type OrderView, OrdersService } from '../orders/orders.service';
import { PublicMenuService } from '../public-menu/public-menu';
import { releaseDiscount, takeDiscount } from '../discounts/discounts';
import type {
  DeliveryOrderInput,
  DeliverySettings,
  QrOrderInput,
  QrSettings,
  RejectInput,
} from './qr-orders.schemas';

export type QrRequestPublic = z.infer<typeof qrRequestPublicSchema>;
export type QrRequests = z.infer<typeof qrRequestsSchema>;
export type QrSettingsView = z.infer<typeof qrSettingsViewSchema>;
export type QrTable = z.infer<typeof qrTableSchema>;
export type DeliveryInfo = z.infer<typeof deliveryInfoSchema>;
export type DeliveryRequestPublic = z.infer<typeof deliveryRequestPublicSchema>;
export type DeliveryRequests = z.infer<typeof deliveryRequestsSchema>;

/** Datos del domicilio guardados con la solicitud. */
interface StoredDelivery {
  phone: string;
  address: string;
  zone: string | null;
  reference: string | null;
  payment: 'EFECTIVO' | 'TRANSFERENCIA' | 'TARJETA';
  cashForCop: number | null;
}

/** Un domicilio espera más que un pedido de mesa: la caja lo confirma por WhatsApp. */
export const DELIVERY_TTL_MIN = 120;
/** Domicilios esperando a la vez desde un mismo celular (freno al abuso). */
export const MAX_PENDING_PER_PHONE = 3;

const PAYMENT_LABEL: Record<StoredDelivery['payment'], string> = {
  EFECTIVO: 'Efectivo',
  TRANSFERENCIA: 'Transferencia',
  TARJETA: 'Tarjeta (datáfono)',
};

/** «Efectivo, paga con $50.000» o «Transferencia»: la nota del pedido para la caja. */
export function paymentNote(d: StoredDelivery): string {
  const cop = (v: number) => `$${new Intl.NumberFormat('es-CO').format(v)}`;
  return d.payment === 'EFECTIVO' && d.cashForCop
    ? `Pago: efectivo, paga con ${cop(d.cashForCop)}`
    : `Pago: ${PAYMENT_LABEL[d.payment].toLowerCase()}`;
}

/** Busca el barrio en la lista del restaurante (sin tildes ni mayúsculas). */
export function zoneFee(
  zones: { name: string; feeCop: number }[],
  zone: string | null | undefined,
  defaultFee: number,
): { name: string | null; feeCop: number } {
  const key = (v: string) =>
    v
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  const found = zone ? zones.find((z) => key(z.name) === key(zone)) : undefined;
  return found
    ? { name: found.name, feeCop: found.feeCop }
    : { name: zone?.trim() || null, feeCop: defaultFee };
}

/**
 * Cómo se compara el número de mesa que escribe el cliente con el nombre de la mesa: sin tildes,
 * mayúsculas, espacios ni la palabra «mesa», y sin ceros a la izquierda. «Mesa 4», «4» y «04» son
 * la misma; «Terraza 2» se escribe «terraza 2».
 */
export function tableKey(label: string): string {
  return label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/^\s*(mesa|mes|m)\b\.?/, '')
    .replace(/[\s#nº°.-]+/g, '')
    .replace(/^0+(?=\d)/, '');
}

/** Lo que se guarda de cada plato: lo pedido (para cobrarlo al aprobar) y lo que se muestra. */
interface StoredLine extends LineInput {
  productName: string;
  variantName: string;
  modifierNames: string[];
  lineTotalCop: number;
  /** En promoción: el código de descuento no le aplica. */
  promo?: boolean;
}

/** El código de descuento de una solicitud, como lo ven el cliente y el personal. */
const discountView = (r: {
  discountCode: string | null;
  discountPct: number;
  discountCop: number;
}) =>
  r.discountCode
    ? { code: r.discountCode, percent: r.discountPct, amountCop: r.discountCop }
    : null;

/**
 * Gasta un cupo del código, si el cliente escribió uno. Solo descuenta los platos normales: los
 * que están en promoción (2x1, descuento, combo) no tienen descuento con código.
 */
async function applyCode(
  tx: Tx,
  raw: string | null | undefined,
  lines: StoredLine[],
) {
  if (!raw) return null;
  const base = lines
    .filter((l) => !l.promo)
    .reduce((sum, l) => sum + l.lineTotalCop, 0);
  if (base === 0)
    throw new BusinessError(
      'CODIGO_SOLO_PRODUCTOS_NORMALES',
      'El código de descuento no aplica a productos en promoción o combo. Agrega un producto normal de la carta o quita el código.',
      422,
      { fieldErrors: { discountCode: 'No aplica a productos en promoción' } },
    );
  return takeDiscount(tx, raw, base);
}

/** Los platos guardados, como los ven el cliente y el mesero (con sus adiciones). */
const viewLines = (lines: unknown) =>
  (lines as StoredLine[]).map((l) => ({
    productName: l.productName,
    variantName: l.variantName,
    qty: l.qty,
    modifiers: l.modifierNames,
    notes: l.notes ?? null,
    lineTotalCop: l.lineTotalCop,
  }));

const notFound = () =>
  new BusinessError(
    'NO_ENCONTRADO',
    'No encontramos ese pedido de la carta.',
    404,
  );

/**
 * Pedidos que hace el cliente desde la carta (QR), sin iniciar sesión. Quedan «por aprobar»: el
 * mesero los revisa y, al aprobarlos, pasan a cocina como un pedido normal (con los precios de la
 * carta en ese momento). Si nadie los atiende en `qrTtlMin` minutos, vencen.
 */
/** Solicitudes pendientes que puede tener una misma mesa al tiempo (freno al abuso). */
export const MAX_PENDING_PER_TABLE = 3;

@Injectable()
export class QrOrdersService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly orders: OrdersService,
    private readonly carta: PublicMenuService,
    private readonly rt: Realtime,
  ) {}

  // ---- Cliente (público) ----------------------------------------------------------------------

  /** QR único: si el restaurante recibe pedidos desde la carta. */
  async ordering(code: string): Promise<{ ordering: boolean }> {
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, async (tx) => ({
      ordering: (await this.settings(tx, tenantId)).enabled,
    }));
  }

  /** La mesa que escribió el cliente («4» → «Mesa 4»). */
  async tableByNumber(code: string, numero: string): Promise<QrTable> {
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, async (tx) => {
      const t = await this.tableByLabel(tx, numero);
      const s = await this.settings(tx, tenantId);
      return { label: t.label, ordering: s.enabled };
    });
  }

  async table(code: string, token: string): Promise<QrTable> {
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, async (tx) => {
      const t = await this.tableByToken(tx, token);
      const s = await this.settings(tx, tenantId);
      return { label: t.label, ordering: s.enabled };
    });
  }

  async submit(code: string, body: QrOrderInput): Promise<QrRequestPublic> {
    const tenantId = await this.carta.tenantOf(code);
    const view = await this.submitIn(tenantId, body);
    this.rt.emit(tenantId, 'qr');
    return view;
  }

  private submitIn(tenantId: string, body: QrOrderInput) {
    return inTenant(this.db, { tenantId }, async (tx) => {
      const s = await this.settings(tx, tenantId);
      if (!s.enabled)
        throw new BusinessError(
          'PEDIDOS_QR_APAGADOS',
          'Este restaurante aún no recibe pedidos desde la carta. Pídele al mesero.',
          403,
        );
      // En fila con los envíos del restaurante: la clave y el límite de pendientes sin carreras.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${tenantId}, 42))`,
      );
      const [seen] = await tx
        .select({ id: qrRequests.id })
        .from(qrRequests)
        .where(eq(qrRequests.clientKey, body.key));
      if (seen) return this.publicView(tx, seen.id);

      const table = body.mesa
        ? await this.tableByToken(tx, body.mesa)
        : body.mesaNumero
          ? await this.tableByLabel(tx, body.mesaNumero)
          : null;
      if (!table && !body.customerName)
        throw new BusinessError(
          'NOMBRE_REQUERIDO',
          'Escribe tu nombre para llamarte cuando el pedido esté listo.',
          422,
        );
      const [{ pending }] = (await tx
        .select({ pending: sql<number>`count(*)`.mapWith(Number) })
        .from(qrRequests)
        .where(
          and(
            eq(qrRequests.kind, 'MESA'),
            eq(qrRequests.status, 'PENDIENTE'),
            gt(qrRequests.expiresAt, sql`now()`),
          ),
        )) as [{ pending: number }];
      if (pending >= s.maxPending)
        throw new BusinessError(
          'DEMASIADOS_PEDIDOS',
          'El restaurante tiene muchos pedidos por atender en este momento. Espera un momento o pídele al mesero.',
          429,
        );
      // Una mesa no llena la fila: como mucho MAX_PENDING_PER_TABLE solicitudes esperando a la vez.
      if (table) {
        const [{ mine }] = (await tx
          .select({ mine: sql<number>`count(*)`.mapWith(Number) })
          .from(qrRequests)
          .where(
            and(
              eq(qrRequests.tableId, table.id),
              eq(qrRequests.status, 'PENDIENTE'),
              gt(qrRequests.expiresAt, sql`now()`),
            ),
          )) as [{ mine: number }];
        if (mine >= MAX_PENDING_PER_TABLE)
          throw new BusinessError(
            'MESA_CON_PEDIDOS_PENDIENTES',
            'Tu mesa ya tiene pedidos esperando a que el mesero los revise. Espera un momento.',
            429,
          );
      }

      const lines = await this.storedLines(tx, body.lines);
      const discount = await applyCode(tx, body.discountCode, lines);
      const ticket = await this.nextTicket(tx);
      const id = newId();
      await tx.insert(qrRequests).values({
        id,
        tenantId,
        ticket,
        tableId: table?.id ?? null,
        customerName: body.customerName ?? null,
        lines,
        totalCop: lines.reduce((sum, l) => sum + l.lineTotalCop, 0),
        discountCodeId: discount?.id ?? null,
        discountCode: discount?.code ?? null,
        discountPct: discount?.percent ?? 0,
        discountCop: discount?.amountCop ?? 0,
        clientKey: body.key,
        expiresAt: sql`now() + make_interval(mins => ${s.ttlMin})`,
      });
      return this.publicView(tx, id);
    });
  }

  /** El cliente consulta su pedido con el id que recibió (un uuid: no se adivina). */
  async status(code: string, id: string): Promise<QrRequestPublic> {
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, (tx) => this.publicView(tx, id));
  }

  // ---- Domicilios por link (experimental) -----------------------------------------------------

  /** Lo que necesita el link de domicilios: si está encendido, el WhatsApp, costos y barrios. */
  async deliveryInfo(code: string): Promise<DeliveryInfo> {
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, (tx) =>
      this.deliverySettings(tx, tenantId),
    );
  }

  async submitDelivery(
    code: string,
    body: DeliveryOrderInput,
  ): Promise<DeliveryRequestPublic> {
    const tenantId = await this.carta.tenantOf(code);
    const view = await inTenant(this.db, { tenantId }, async (tx) => {
      const s = await this.deliverySettings(tx, tenantId);
      if (!s.enabled || !s.whatsapp)
        throw new BusinessError(
          'DOMICILIOS_APAGADOS',
          'Este restaurante no está recibiendo domicilios por aquí en este momento. Escríbenos por WhatsApp.',
          403,
        );
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${tenantId}, 42))`,
      );
      const [seen] = await tx
        .select({ id: qrRequests.id })
        .from(qrRequests)
        .where(eq(qrRequests.clientKey, body.key));
      if (seen) return this.deliveryPublicView(tx, tenantId, seen.id);

      const live = and(
        eq(qrRequests.kind, 'DOMICILIO'),
        eq(qrRequests.status, 'PENDIENTE'),
        gt(qrRequests.expiresAt, sql`now()`),
      );
      const [{ pending }] = (await tx
        .select({ pending: sql<number>`count(*)`.mapWith(Number) })
        .from(qrRequests)
        .where(live)) as [{ pending: number }];
      const { maxPending } = await this.settings(tx, tenantId);
      if (pending >= Math.max(maxPending, 10))
        throw new BusinessError(
          'DEMASIADOS_PEDIDOS',
          'Tenemos muchos domicilios por confirmar en este momento. Escríbenos por WhatsApp.',
          429,
        );
      const [{ mine }] = (await tx
        .select({ mine: sql<number>`count(*)`.mapWith(Number) })
        .from(qrRequests)
        .where(
          and(live, sql`${qrRequests.delivery} ->> 'phone' = ${body.phone}`),
        )) as [{ mine: number }];
      if (mine >= MAX_PENDING_PER_PHONE)
        throw new BusinessError(
          'CELULAR_CON_PEDIDOS_PENDIENTES',
          'Ya tienes domicilios esperando confirmación. Escríbenos por WhatsApp.',
          429,
        );

      const lines = await this.storedLines(tx, body.lines);
      const subtotal = lines.reduce((sum, l) => sum + l.lineTotalCop, 0);
      if (subtotal < s.minOrderCop)
        throw new BusinessError(
          'PEDIDO_MINIMO',
          `El pedido mínimo para domicilio es $${new Intl.NumberFormat('es-CO').format(s.minOrderCop)}.`,
          422,
        );
      const zone = zoneFee(s.zones, body.zone, s.feeCop);
      const discount = await applyCode(tx, body.discountCode, lines);
      const delivery: StoredDelivery = {
        phone: body.phone,
        address: body.address,
        zone: zone.name,
        reference: body.reference ?? null,
        payment: body.payment,
        cashForCop:
          body.payment === 'EFECTIVO' ? (body.cashForCop ?? null) : null,
      };
      const id = newId();
      await tx.insert(qrRequests).values({
        id,
        tenantId,
        ticket: await this.nextTicket(tx),
        kind: 'DOMICILIO',
        customerName: body.customerName,
        lines,
        totalCop: subtotal,
        delivery,
        deliveryFeeCop: zone.feeCop,
        discountCodeId: discount?.id ?? null,
        discountCode: discount?.code ?? null,
        discountPct: discount?.percent ?? 0,
        discountCop: discount?.amountCop ?? 0,
        clientKey: body.key,
        expiresAt: sql`now() + make_interval(mins => ${DELIVERY_TTL_MIN})`,
      });
      return this.deliveryPublicView(tx, tenantId, id);
    });
    this.rt.emit(tenantId, 'qr');
    return view;
  }

  /** Domicilios por confirmar (caja). */
  deliveryPending(): Promise<DeliveryRequests> {
    return this.run(async (tx) => {
      const rows = await tx
        .select({
          id: qrRequests.id,
          ticket: qrRequests.ticket,
          customerName: qrRequests.customerName,
          delivery: qrRequests.delivery,
          totalCop: qrRequests.totalCop,
          deliveryFeeCop: qrRequests.deliveryFeeCop,
          discountCode: qrRequests.discountCode,
          discountPct: qrRequests.discountPct,
          discountCop: qrRequests.discountCop,
          lines: qrRequests.lines,
          createdAt: qrRequests.createdAt,
          expiresAt: qrRequests.expiresAt,
        })
        .from(qrRequests)
        .where(
          and(
            eq(qrRequests.kind, 'DOMICILIO'),
            eq(qrRequests.status, 'PENDIENTE'),
            gt(qrRequests.expiresAt, sql`now()`),
          ),
        )
        .orderBy(asc(qrRequests.createdAt));
      return {
        requests: rows.map((r) => ({
          id: r.id,
          ticket: r.ticket,
          customerName: r.customerName,
          delivery: r.delivery as StoredDelivery,
          totalCop: r.totalCop,
          deliveryFeeCop: r.deliveryFeeCop,
          discount: discountView(r),
          grandTotalCop: r.totalCop - r.discountCop + r.deliveryFeeCop,
          createdAt: r.createdAt.toISOString(),
          expiresAt: r.expiresAt.toISOString(),
          lines: viewLines(r.lines),
        })),
      };
    });
  }

  getDeliverySettings(): Promise<DeliveryInfo> {
    return this.run((tx, _u, tenantId) => this.deliverySettings(tx, tenantId));
  }

  saveDeliverySettings(body: DeliverySettings): Promise<DeliveryInfo> {
    return this.run(async (tx, _u, tenantId) => {
      await tx
        .update(tenantSettings)
        .set({
          deliveryWebEnabled: body.enabled,
          deliveryWhatsapp: body.whatsapp,
          deliveryFeeDefaultCop: body.feeCop,
          deliveryMinOrderCop: body.minOrderCop,
          deliveryZones: body.zones,
        })
        .where(eq(tenantSettings.tenantId, tenantId));
      return this.deliverySettings(tx, tenantId);
    });
  }

  // ---- Mesero ---------------------------------------------------------------------------------

  async pending(): Promise<QrRequests> {
    return this.run(async (tx) => {
      const rows = await tx
        .select({
          id: qrRequests.id,
          ticket: qrRequests.ticket,
          tableId: qrRequests.tableId,
          tableLabel: diningTables.label,
          customerName: qrRequests.customerName,
          totalCop: qrRequests.totalCop,
          discountCode: qrRequests.discountCode,
          discountPct: qrRequests.discountPct,
          discountCop: qrRequests.discountCop,
          lines: qrRequests.lines,
          createdAt: qrRequests.createdAt,
          expiresAt: qrRequests.expiresAt,
        })
        .from(qrRequests)
        .leftJoin(diningTables, eq(diningTables.id, qrRequests.tableId))
        .where(
          and(
            eq(qrRequests.kind, 'MESA'),
            eq(qrRequests.status, 'PENDIENTE'),
            gt(qrRequests.expiresAt, sql`now()`),
          ),
        )
        .orderBy(asc(qrRequests.createdAt));
      const tableIds = rows.flatMap((r) => (r.tableId ? [r.tableId] : []));
      const open = tableIds.length
        ? await tx
            .select({ tableId: orderTables.tableId, number: orders.number })
            .from(orderTables)
            .innerJoin(orders, eq(orders.id, orderTables.orderId))
            .where(
              and(
                inArray(orderTables.tableId, tableIds),
                eq(orderTables.isOpen, true),
              ),
            )
        : [];
      const openBy = new Map(open.map((o) => [o.tableId, o.number]));
      return {
        requests: rows.map((r) => ({
          id: r.id,
          ticket: r.ticket,
          table: r.tableId
            ? { id: r.tableId, label: r.tableLabel ?? '' }
            : null,
          openOrderNumber: r.tableId ? (openBy.get(r.tableId) ?? null) : null,
          customerName: r.customerName,
          totalCop: r.totalCop,
          discount: discountView(r),
          createdAt: r.createdAt.toISOString(),
          expiresAt: r.expiresAt.toISOString(),
          lines: viewLines(r.lines),
        })),
      };
    });
  }

  /**
   * Aprobar: la solicitud se vuelve un pedido (o un envío más del pedido abierto de la mesa). El id
   * de la solicitud es la clave de idempotencia: aprobar dos veces, o dos meseros a la vez, da el
   * mismo pedido.
   */
  async approve(id: string): Promise<OrderView> {
    const req = await this.run(async (tx) => {
      const [r] = await tx
        .select({
          status: qrRequests.status,
          expired: sql<boolean>`${qrRequests.expiresAt} <= now()`,
          tableId: qrRequests.tableId,
          customerName: qrRequests.customerName,
          lines: qrRequests.lines,
          orderId: qrRequests.orderId,
          kind: qrRequests.kind,
          delivery: qrRequests.delivery,
          deliveryFeeCop: qrRequests.deliveryFeeCop,
          discountCode: qrRequests.discountCode,
          discountPct: qrRequests.discountPct,
          discountCop: qrRequests.discountCop,
        })
        .from(qrRequests)
        .where(eq(qrRequests.id, id));
      if (!r) throw notFound();
      if (r.status === 'RECHAZADO')
        throw new BusinessError(
          'SOLICITUD_CERRADA',
          'Ese pedido ya fue rechazado.',
          409,
        );
      if (r.status === 'PENDIENTE' && r.expired)
        throw new BusinessError(
          'SOLICITUD_VENCIDA',
          'Ese pedido venció. Pregúntale al cliente si aún lo quiere y tómalo tú.',
          409,
        );
      return r;
    });
    const lines = (req.lines as StoredLine[]).map(
      ({ variantId, qty, modifierIds, notes }) => ({
        variantId,
        qty,
        modifierIds,
        notes,
      }),
    );
    let order: OrderView;
    if (req.kind === 'DOMICILIO') {
      const d = req.delivery as StoredDelivery;
      const ref = [d.zone ? `Barrio ${d.zone}` : null, d.reference]
        .filter(Boolean)
        .join(' · ');
      order = await this.orders.create(id, {
        type: 'DOMICILIO',
        customerName: req.customerName?.slice(0, 60) ?? undefined,
        delivery: {
          phone: d.phone,
          address: d.address,
          reference: ref ? ref.slice(0, 120) : null,
          feeCop: req.deliveryFeeCop,
        },
        notes: paymentNote(d),
        lines,
      });
    } else if (req.tableId) {
      try {
        order = await this.orders.create(id, {
          type: 'MESA',
          tableId: req.tableId,
          lines,
        });
      } catch (e) {
        const openId =
          e instanceof BusinessError && e.code === 'MESA_OCUPADA'
            ? (e.details?.orderId as string | undefined)
            : undefined;
        if (!openId) throw e;
        order = await this.orders.addLines(openId, id, { lines });
      }
    } else {
      order = await this.orders.create(id, {
        type: 'LLEVAR',
        customerName: req.customerName ?? undefined,
        lines,
      });
    }
    const discounted = await this.run(async (tx, userId) => {
      const [changed] = await tx
        .update(qrRequests)
        .set({
          status: 'APROBADO',
          orderId: order.id,
          decidedBy: userId,
          decidedAt: sql`now()`,
        })
        .where(and(eq(qrRequests.id, id), eq(qrRequests.status, 'PENDIENTE')))
        .returning({ id: qrRequests.id });
      // El descuento del código pasa al pedido una sola vez (aprobar dos veces no lo repite).
      if (!changed || !req.discountCode || req.discountCop <= 0) return false;
      const reason = `Código ${req.discountCode} (${req.discountPct} %)`;
      await tx
        .update(orders)
        .set({
          discountCop: sql`least(${orders.discountCop} + ${req.discountCop}, ${orders.totalCop} + ${orders.deliveryFeeCop})`,
          discountReason: sql`left(case when ${orders.discountReason} is null then ${reason} else ${orders.discountReason} || ' + ' || ${reason} end, 200)`,
        })
        .where(eq(orders.id, order.id));
      return true;
    });
    return discounted ? this.orders.get(order.id) : order;
  }

  async reject(id: string, body: RejectInput): Promise<{ updated: number }> {
    return this.run(async (tx, userId) => {
      const [r] = await tx
        .update(qrRequests)
        .set({
          status: 'RECHAZADO',
          rejectReason: body.reason,
          decidedBy: userId,
          decidedAt: sql`now()`,
        })
        .where(and(eq(qrRequests.id, id), eq(qrRequests.status, 'PENDIENTE')))
        .returning({
          id: qrRequests.id,
          discountCodeId: qrRequests.discountCodeId,
        });
      if (r?.discountCodeId) await releaseDiscount(tx, r.discountCodeId);
      if (!r) {
        const [exists] = await tx
          .select({ status: qrRequests.status })
          .from(qrRequests)
          .where(eq(qrRequests.id, id));
        if (!exists) throw notFound();
        throw new BusinessError(
          'SOLICITUD_CERRADA',
          'Ese pedido ya fue atendido.',
          409,
        );
      }
      return { updated: 1 };
    });
  }

  // ---- Administración -------------------------------------------------------------------------

  getSettings(): Promise<QrSettingsView> {
    return this.run((tx, _u, tenantId) => this.settings(tx, tenantId));
  }

  saveSettings(body: QrSettings): Promise<QrSettingsView> {
    return this.run(async (tx, _u, tenantId) => {
      await tx
        .update(tenantSettings)
        .set({
          qrEnabled: body.enabled,
          qrTtlMin: body.ttlMin,
          qrMaxPending: body.maxPending,
        })
        .where(eq(tenantSettings.tenantId, tenantId));
      return this.settings(tx, tenantId);
    });
  }

  // ---- Interno ----------------------------------------------------------------------------------

  private run<T>(
    fn: (tx: Tx, userId: string, tenantId: string) => Promise<T>,
  ): Promise<T> {
    const user = this.auth.requireUser();
    const scope = tenantScopeOf(user);
    return inTenant(this.db, scope, (tx) => fn(tx, user.id, scope.tenantId));
  }

  /** Los platos con nombre y precio de la carta vigente (lo que se guarda en la solicitud). */
  private async storedLines(tx: Tx, input: LineInput[]): Promise<StoredLine[]> {
    const priced = await this.orders.price(tx, input);
    return priced.map((p) => ({
      variantId: p.input.variantId,
      qty: p.input.qty,
      modifierIds: p.input.modifierIds,
      notes: p.input.notes ?? null,
      productName: p.productName,
      variantName: p.variantName,
      modifierNames: p.mods.map((m) =>
        m.qty > 1 ? `${m.qty}× ${m.name}` : m.name,
      ),
      lineTotalCop: p.lineTotalCop,
      promo: p.promo,
    }));
  }

  /** Número corto del día (hora de Colombia); el candado del envío evita repetirlo. */
  private async nextTicket(tx: Tx): Promise<number> {
    const [{ ticket }] = (await tx
      .select({
        ticket: sql<number>`coalesce(max(${qrRequests.ticket}), 0) + 1`.mapWith(
          Number,
        ),
      })
      .from(qrRequests)
      .where(
        sql`${qrRequests.createdAt} >= date_trunc('day', now() at time zone 'America/Bogota') at time zone 'America/Bogota'`,
      )) as [{ ticket: number }];
    return ticket;
  }

  private async deliverySettings(
    tx: Tx,
    tenantId: string,
  ): Promise<DeliveryInfo> {
    const [s] = await tx
      .select({
        enabled: tenantSettings.deliveryWebEnabled,
        whatsapp: tenantSettings.deliveryWhatsapp,
        feeCop: tenantSettings.deliveryFeeDefaultCop,
        minOrderCop: tenantSettings.deliveryMinOrderCop,
        zones: tenantSettings.deliveryZones,
      })
      .from(tenantSettings)
      .where(eq(tenantSettings.tenantId, tenantId));
    if (!s)
      return {
        enabled: false,
        whatsapp: null,
        feeCop: 0,
        minOrderCop: 0,
        zones: [],
      };
    return { ...s, zones: s.zones as DeliveryInfo['zones'] };
  }

  private async deliveryPublicView(
    tx: Tx,
    tenantId: string,
    id: string,
  ): Promise<DeliveryRequestPublic> {
    const base = await this.publicView(tx, id);
    const [r] = await tx
      .select({
        kind: qrRequests.kind,
        customerName: qrRequests.customerName,
        delivery: qrRequests.delivery,
        deliveryFeeCop: qrRequests.deliveryFeeCop,
      })
      .from(qrRequests)
      .where(eq(qrRequests.id, id));
    if (r?.kind !== 'DOMICILIO') throw notFound();
    const { whatsapp } = await this.deliverySettings(tx, tenantId);
    return {
      ...base,
      customerName: r.customerName,
      delivery: r.delivery as StoredDelivery,
      deliveryFeeCop: r.deliveryFeeCop,
      grandTotalCop:
        base.totalCop - (base.discount?.amountCop ?? 0) + r.deliveryFeeCop,
      whatsapp,
    };
  }

  private async settings(tx: Tx, tenantId: string): Promise<QrSettingsView> {
    const [s] = await tx
      .select({
        enabled: tenantSettings.qrEnabled,
        ttlMin: tenantSettings.qrTtlMin,
        maxPending: tenantSettings.qrMaxPending,
      })
      .from(tenantSettings)
      .where(eq(tenantSettings.tenantId, tenantId));
    return s ?? { enabled: false, ttlMin: 20, maxPending: 15 };
  }

  private async tableByToken(tx: Tx, token: string) {
    const [t] = await tx
      .select({ id: diningTables.id, label: diningTables.label })
      .from(diningTables)
      .where(
        and(eq(diningTables.qrToken, token), eq(diningTables.isActive, true)),
      );
    if (!t)
      throw new BusinessError(
        'MESA_NO_ENCONTRADA',
        'No reconocemos el código de esta mesa. Pídele al mesero un código nuevo.',
        404,
      );
    return t;
  }

  /** La mesa por el número que escribió el cliente (ver `tableKey`). */
  private async tableByLabel(tx: Tx, numero: string) {
    const want = tableKey(numero);
    const all = await tx
      .select({ id: diningTables.id, label: diningTables.label })
      .from(diningTables)
      .where(eq(diningTables.isActive, true));
    const found = want ? all.filter((t) => tableKey(t.label) === want) : [];
    if (found.length === 1) return found[0]!;
    throw new BusinessError(
      found.length ? 'MESA_AMBIGUA' : 'MESA_NO_ENCONTRADA',
      found.length
        ? `Hay varias mesas «${numero}». Escribe el nombre completo (ej. ${found[0]!.label}) o pregúntale al mesero.`
        : `No encontramos la mesa «${numero}». Revisa el número que está en tu mesa o pregúntale al mesero.`,
      found.length ? 409 : 404,
    );
  }

  private async publicView(tx: Tx, id: string): Promise<QrRequestPublic> {
    const [r] = await tx
      .select({
        id: qrRequests.id,
        ticket: qrRequests.ticket,
        lines: qrRequests.lines,
        status: qrRequests.status,
        expired: sql<boolean>`${qrRequests.expiresAt} <= now()`,
        table: diningTables.label,
        totalCop: qrRequests.totalCop,
        orderNumber: orders.number,
        rejectReason: qrRequests.rejectReason,
        discountCode: qrRequests.discountCode,
        discountPct: qrRequests.discountPct,
        discountCop: qrRequests.discountCop,
        createdAt: qrRequests.createdAt,
        expiresAt: qrRequests.expiresAt,
      })
      .from(qrRequests)
      .leftJoin(diningTables, eq(diningTables.id, qrRequests.tableId))
      .leftJoin(orders, eq(orders.id, qrRequests.orderId))
      .where(eq(qrRequests.id, id));
    if (!r) throw notFound();
    const status =
      r.status === 'PENDIENTE' && r.expired
        ? 'VENCIDO'
        : (r.status as QrRequestPublic['status']);
    return {
      id: r.id,
      ticket: r.ticket,
      status,
      table: r.table,
      totalCop: r.totalCop,
      orderNumber: r.orderNumber,
      rejectReason: r.rejectReason,
      discount: discountView(r),
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      lines: viewLines(r.lines),
    };
  }
}
