import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { cop, createdAt, id, pos, tenantRef, updatedAt } from './common';
import { branches, tenants, users } from './platform';
import { discountCodes } from './discounts';
import {
  diningTables,
  kitchenStations,
  modifiers,
  productVariants,
} from './catalog';

/*
 * Pedidos y cocina (Fase 3). Reglas:
 *  - Los precios los pone el servidor (se copian de la carta al momento de pedir); el cliente
 *    nunca los manda.
 *  - Nada se borra: un plato o un pedido se ANULA con motivo.
 *  - Una mesa tiene a lo sumo un pedido abierto (índice único parcial en order_tables).
 *  - Cada envío del mesero lleva una clave de idempotencia (order_requests): repetirlo devuelve
 *    lo mismo sin crear nada.
 */

export const ORDER_TYPES = ['MESA', 'LLEVAR', 'DOMICILIO'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export const ORDER_STATUSES = ['OPEN', 'CLOSED', 'VOIDED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/** Estado de un plato en la cocina. */
export const LINE_STATUSES = [
  'PENDIENTE',
  'PREPARANDO',
  'LISTO',
  'ENTREGADO',
  'ANULADO',
] as const;
export type LineStatus = (typeof LINE_STATUSES)[number];

const inList = (col: string, values: readonly string[]) =>
  sql.raw(`${col} in (${values.map((v) => `'${v}'`).join(', ')})`);

export const orders = pos.table(
  'orders',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    branchId: uuid().notNull(),
    /** Número corto del pedido (1, 2, 3...) por restaurante: el que se dice en voz alta. */
    number: integer().notNull(),
    type: text().notNull(),
    status: text().notNull().default('OPEN'),
    waiterId: uuid()
      .notNull()
      .references(() => users.id),
    customerName: text(),
    notes: text(),
    /** Suma de los platos no anulados (pesos enteros). */
    totalCop: cop().notNull().default(0),
    /** Cuántos envíos a cocina lleva (cada envío es una comanda por estación). */
    batches: integer().notNull().default(0),
    billRequestedAt: timestamp({ withTimezone: true }),
    // Caja (Fase 4). Lo que se cobra = totalCop − descuento + domicilio; la propina va aparte.
    discountCop: cop().notNull().default(0),
    discountReason: text(),
    deliveryFeeCop: cop().notNull().default(0),
    tipCop: cop().notNull().default(0),
    /** Pagado sin contar propina (suma de pagos vigentes). */
    paidCop: cop().notNull().default(0),
    /** Origen: APP (mesero), QR (carta del cliente), MANUAL (comanda de papel, contingencia). */
    source: text().notNull().default('APP'),
    /** Hora escrita en la comanda de papel (contingencia). */
    paperAt: timestamp({ withTimezone: true }),
    paperRef: text(),
    /** Jornada en papel (modo contingencia) que creó este registro. */
    contingencyDayId: uuid(),
    // Domicilio
    deliveryPhone: text(),
    deliveryAddress: text(),
    deliveryReference: text(),
    deliveryStatus: text(),
    riderName: text(),
    dispatchedAt: timestamp({ withTimezone: true }),
    deliveredAt: timestamp({ withTimezone: true }),
    openedAt: createdAt(),
    closedAt: timestamp({ withTimezone: true }),
    voidedAt: timestamp({ withTimezone: true }),
    voidedBy: uuid().references(() => users.id),
    voidReason: text(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('orders_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('orders_number_uq').on(t.tenantId, t.number),
    index('orders_open_idx')
      .on(t.tenantId, t.status)
      .where(sql`${t.status} = 'OPEN'`),
    foreignKey({
      name: 'orders_branch_id_fk',
      columns: [t.branchId, t.tenantId],
      foreignColumns: [branches.id, branches.tenantId],
    }),
    check('orders_type', inList('type', ORDER_TYPES)),
    check('orders_status', inList('status', ORDER_STATUSES)),
    check('orders_total', sql`${t.totalCop} >= 0`),
    check(
      'orders_discount',
      sql`${t.discountCop} >= 0 and ${t.discountCop} <= ${t.totalCop} + ${t.deliveryFeeCop} and (${t.discountCop} = 0 or ${t.discountReason} is not null)`,
    ),
    check('orders_source', sql`${t.source} in ('APP', 'QR', 'MANUAL')`),
    check(
      'orders_delivery_status',
      sql`${t.deliveryStatus} in ('PENDIENTE', 'EN_CAMINO', 'ENTREGADO')`,
    ),
    check(
      'orders_delivery_data',
      sql`(${t.type} = 'DOMICILIO') = (${t.deliveryAddress} is not null and ${t.deliveryPhone} is not null and ${t.deliveryStatus} is not null)`,
    ),
    uniqueIndex('orders_paper_ref_uq')
      .on(t.tenantId, t.paperRef)
      .where(sql`${t.paperRef} is not null`),
    check(
      'orders_customer_len',
      sql`char_length(${t.customerName}) between 1 and 60`,
    ),
    check('orders_notes_len', sql`char_length(${t.notes}) <= 200`),
    check(
      'orders_void_reason',
      sql`(${t.status} = 'VOIDED') = (${t.voidReason} is not null)`,
    ),
  ],
);

/** Mesas de un pedido. Una mesa solo puede estar en UN pedido abierto. */
export const orderTables = pos.table(
  'order_tables',
  {
    tenantId: tenantRef().references(() => tenants.id),
    orderId: uuid().notNull(),
    tableId: uuid().notNull(),
    isOpen: boolean().notNull().default(true),
    /** La mesa salió del pedido (se movió a otra o se separó): ya no se muestra en él. */
    removedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.tableId] }),
    check(
      'order_tables_removed_closed',
      sql`${t.removedAt} is null or not ${t.isOpen}`,
    ),
    uniqueIndex('order_tables_open_uq')
      .on(t.tableId)
      .where(sql`${t.isOpen}`),
    foreignKey({
      name: 'order_tables_order_id_fk',
      columns: [t.orderId, t.tenantId],
      foreignColumns: [orders.id, orders.tenantId],
    }),
    foreignKey({
      name: 'order_tables_table_id_fk',
      columns: [t.tableId, t.tenantId],
      foreignColumns: [diningTables.id, diningTables.tenantId],
    }),
  ],
);

/** Un plato del pedido, con los nombres y precios copiados de la carta al momento de pedir. */
export const orderLines = pos.table(
  'order_lines',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    orderId: uuid().notNull(),
    /** Envío al que pertenece (1, 2, 3...): junto con la estación forma la comanda. */
    batch: integer().notNull(),
    stationId: uuid(),
    variantId: uuid().notNull(),
    productName: text().notNull(),
    variantName: text().notNull(),
    categoryName: text().notNull(),
    qty: integer().notNull(),
    unitPriceCop: cop().notNull(),
    modifiersCop: cop().notNull().default(0),
    lineTotalCop: cop().notNull(),
    notes: text(),
    status: text().notNull().default('PENDIENTE'),
    firedAt: createdAt(),
    startedAt: timestamp({ withTimezone: true }),
    readyAt: timestamp({ withTimezone: true }),
    deliveredAt: timestamp({ withTimezone: true }),
    deliveredBy: uuid().references(() => users.id),
    voidedAt: timestamp({ withTimezone: true }),
    voidedBy: uuid().references(() => users.id),
    voidReason: text(),
    /** Se anuló cuando la cocina ya lo había empezado (merma en la Fase 5). */
    voidedAfterStart: boolean(),
  },
  (t) => [
    unique('order_lines_id_tenant').on(t.id, t.tenantId),
    index('order_lines_order_idx').on(t.orderId),
    index('order_lines_kitchen_idx')
      .on(t.tenantId, t.status)
      .where(sql`${t.status} in ('PENDIENTE', 'PREPARANDO', 'LISTO')`),
    foreignKey({
      name: 'order_lines_order_id_fk',
      columns: [t.orderId, t.tenantId],
      foreignColumns: [orders.id, orders.tenantId],
    }),
    foreignKey({
      name: 'order_lines_variant_id_fk',
      columns: [t.variantId, t.tenantId],
      foreignColumns: [productVariants.id, productVariants.tenantId],
    }),
    foreignKey({
      name: 'order_lines_station_id_fk',
      columns: [t.stationId, t.tenantId],
      foreignColumns: [kitchenStations.id, kitchenStations.tenantId],
    }),
    check('order_lines_status', inList('status', LINE_STATUSES)),
    check('order_lines_qty', sql`${t.qty} between 1 and 99`),
    check(
      'order_lines_total',
      sql`${t.lineTotalCop} = ${t.qty} * (${t.unitPriceCop} + ${t.modifiersCop})`,
    ),
    check('order_lines_notes_len', sql`char_length(${t.notes}) <= 140`),
    check(
      'order_lines_void_reason',
      sql`(${t.status} = 'ANULADO') = (${t.voidReason} is not null)`,
    ),
  ],
);

/** Adicionales de un plato, con nombre y precio copiados de la carta. */
export const orderLineModifiers = pos.table(
  'order_line_modifiers',
  {
    tenantId: tenantRef().references(() => tenants.id),
    lineId: uuid().notNull(),
    modifierId: uuid().notNull(),
    name: text().notNull(),
    priceDeltaCop: cop().notNull(),
    /** Unidades de la adición en cada plato (2× salchicha). El precio es por unidad. */
    qty: integer().notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.lineId, t.modifierId] }),
    check('order_line_modifiers_qty', sql`${t.qty} between 1 and 10`),
    foreignKey({
      name: 'order_line_modifiers_line_id_fk',
      columns: [t.lineId, t.tenantId],
      foreignColumns: [orderLines.id, orderLines.tenantId],
    }),
    foreignKey({
      name: 'order_line_modifiers_modifier_id_fk',
      columns: [t.modifierId, t.tenantId],
      foreignColumns: [modifiers.id, modifiers.tenantId],
    }),
  ],
);

/** Claves de idempotencia de los envíos del mesero: repetir un envío no crea nada. */
export const orderRequests = pos.table(
  'order_requests',
  {
    tenantId: tenantRef().references(() => tenants.id),
    key: uuid().notNull(),
    orderId: uuid().notNull(),
    batch: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.key] }),
    foreignKey({
      name: 'order_requests_order_id_fk',
      columns: [t.orderId, t.tenantId],
      foreignColumns: [orders.id, orders.tenantId],
    }),
  ],
);

export const QR_REQUEST_STATUSES = [
  'PENDIENTE',
  'APROBADO',
  'RECHAZADO',
] as const;

/**
 * Pedido que hace el cliente desde la carta (QR), sin sesión. No va a cocina hasta que un mesero lo
 * aprueba: entonces se vuelve un pedido (o un envío más del pedido abierto de la mesa). Vence a los
 * `qrTtlMin` minutos si nadie lo atiende.
 */
export const qrRequests = pos.table(
  'qr_requests',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    /** Mesa del QR; sin mesa es para llevar (carta general). */
    tableId: uuid(),
    customerName: text(),
    /** Los platos tal como los pidió (sin precios); al aprobar se cobran con la carta vigente. */
    lines: jsonb().notNull(),
    /** Total estimado al pedir, para que el mesero lo vea. */
    totalCop: cop().notNull(),
    status: text().notNull().default('PENDIENTE'),
    /** Clave que manda el celular: reintentar el envío no duplica la solicitud. */
    clientKey: uuid().notNull(),
    /** Número corto del día (1, 2, 3…) que ve el cliente al enviar y el mesero en su lista. */
    ticket: integer(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    decidedBy: uuid(),
    decidedAt: timestamp({ withTimezone: true }),
    orderId: uuid(),
    rejectReason: text(),
    /** MESA: pedido desde la mesa (o para llevar). DOMICILIO: pedido por el link de domicilios. */
    kind: text().notNull().default('MESA'),
    /** Datos del domicilio: celular, dirección, barrio, indicaciones y forma de pago. */
    delivery: jsonb(),
    deliveryFeeCop: cop().notNull().default(0),
    /** Código de descuento que escribió el cliente (gasta un cupo; vuelve si se rechaza). */
    discountCodeId: uuid(),
    discountCode: text(),
    discountPct: integer().notNull().default(0),
    /** Lo que se descuenta de los platos (el domicilio no se descuenta). */
    discountCop: cop().notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    unique('qr_requests_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('qr_requests_client_key_uq').on(t.tenantId, t.clientKey),
    index('qr_requests_pending_idx').on(t.tenantId, t.status, t.expiresAt),
    foreignKey({
      name: 'qr_requests_table_id_fk',
      columns: [t.tableId, t.tenantId],
      foreignColumns: [diningTables.id, diningTables.tenantId],
    }),
    foreignKey({
      name: 'qr_requests_order_id_fk',
      columns: [t.orderId, t.tenantId],
      foreignColumns: [orders.id, orders.tenantId],
    }),
    foreignKey({
      name: 'qr_requests_discount_code_fk',
      columns: [t.discountCodeId, t.tenantId],
      foreignColumns: [discountCodes.id, discountCodes.tenantId],
    }),
    check(
      'qr_requests_discount',
      sql`${t.discountPct} between 0 and 100 and ${t.discountCop} >= 0 and ${t.discountCop} <= ${t.totalCop} and (${t.discountCodeId} is null) = (${t.discountPct} = 0)`,
    ),
    check('qr_requests_status', inList('status', QR_REQUEST_STATUSES)),
    check('qr_requests_total', sql`${t.totalCop} >= 0`),
    check(
      'qr_requests_kind',
      sql`${t.kind} in ('MESA', 'DOMICILIO') and (${t.kind} = 'DOMICILIO') = (${t.delivery} is not null) and ${t.deliveryFeeCop} >= 0`,
    ),
    check(
      'qr_requests_customer_len',
      sql`char_length(${t.customerName}) <= 80`,
    ),
  ],
);

/** Historia del pedido (inmutable): creado, agregado, anulado, cuenta pedida, salió... */
export const orderEvents = pos.table(
  'order_events',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    orderId: uuid().notNull(),
    type: text().notNull(),
    payload: jsonb(),
    actorId: uuid().references(() => users.id),
    at: createdAt(),
  },
  (t) => [
    index('order_events_order_idx').on(t.orderId, t.at),
    foreignKey({
      name: 'order_events_order_id_fk',
      columns: [t.orderId, t.tenantId],
      foreignColumns: [orders.id, orders.tenantId],
    }),
  ],
);
