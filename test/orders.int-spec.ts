import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import {
  diningTables,
  orderEvents,
  orders,
  products,
} from '../src/core/db/schema';
import { newId } from '../src/core/ids';
import {
  bearer,
  createMenu,
  createTenant,
  createTestApp,
  login,
  type TestMenu,
  type TestTenant,
} from './app';
import { ownerDb } from './helpers';

describe('Fase 3 · pedidos del mesero y comandas de cocina', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let mesero: string;
  let cajero: string;
  let cocina: string;
  let otroMesero: string;
  const http = () => request(app.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });

  /** Una mesa nueva y libre del restaurante de prueba. */
  async function freshTable(): Promise<string> {
    const { db, pool } = ownerDb();
    try {
      const id = newId();
      await db.insert(diningTables).values({
        id,
        tenantId: t.tenantId,
        branchId: t.branchId,
        zoneId: m.zoneId,
        label: `M-${id.slice(-6)}`,
      });
      return id;
    } finally {
      await pool.end();
    }
  }

  const order = (tableId: string, extra: Record<string, unknown> = {}) => ({
    type: 'MESA',
    tableId,
    lines: [
      {
        variantId: m.variantId,
        qty: 2,
        modifierIds: [m.modifierId],
        notes: 'sin cebolla',
      },
    ],
    ...extra,
  });

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Pedidos');
    m = await createMenu(t);
    mesero = (await login(app, t.mesero)).token;
    cajero = (await login(app, t.cajero)).token;
    cocina = (await login(app, t.cocina)).token;
    const otro = await createTenant('PedidosOtro');
    otroMesero = (await login(app, otro.mesero)).token;
  });
  afterAll(() => app.close());

  it('crea un pedido con los precios de la carta (2 × (3.700 + 2.000) = 11.400) y queda en la historia', async () => {
    const res = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(await freshTable()))
      .expect(201);
    expect(res.body).toMatchObject({
      type: 'MESA',
      status: 'OPEN',
      totalCop: 11400,
      lines: [
        {
          qty: 2,
          unitPriceCop: 3700,
          modifiersCop: 2000,
          lineTotalCop: 11400,
          notes: 'sin cebolla',
          status: 'PENDIENTE',
          batch: 1,
          modifiers: [{ id: m.modifierId, name: 'Queso', priceDeltaCop: 2000 }],
        },
      ],
    });
    const { db, pool } = ownerDb();
    try {
      const ev = await db
        .select({ type: orderEvents.type })
        .from(orderEvents)
        .where(eq(orderEvents.orderId, res.body.id));
      expect(ev.map((e) => e.type)).toEqual(['PEDIDO_CREADO']);
    } finally {
      await pool.end();
    }
  });

  it('el cliente no manda precios: una clave de más en el cuerpo se rechaza', async () => {
    const body = order(await freshTable());
    (body.lines[0] as Record<string, unknown>).unitPriceCop = 1;
    const res = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(body)
      .expect(400);
    expect(res.body.code).toBe('SOLICITUD_INVALIDA');
  });

  it('sin Idempotency-Key no se crea nada', async () => {
    await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .send(order(await freshTable()))
      .expect(400);
  });

  it('idempotencia: 20 envíos simultáneos con la misma clave crean UN solo pedido', async () => {
    const tableId = await freshTable();
    const k = key();
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        http()
          .post('/api/orders')
          .set(bearer(mesero))
          .set(k)
          .send(order(tableId)),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(20).fill(201));
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
  });

  it('una mesa con un pedido abierto no acepta otro, ni con envíos simultáneos', async () => {
    const tableId = await freshTable();
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        http()
          .post('/api/orders')
          .set(bearer(mesero))
          .set(key())
          .send(order(tableId)),
      ),
    );
    const ok = results.filter((r) => r.status === 201);
    expect(ok).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 201)) {
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({
        code: 'MESA_OCUPADA',
        details: { orderId: ok[0]!.body.id },
      });
    }
  });

  it('agregar platos es otro envío (batch 2), también idempotente, y suma al total', async () => {
    const created = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(await freshTable()))
      .expect(201);
    const k = key();
    const add = () =>
      http()
        .post(`/api/orders/${created.body.id}/lines`)
        .set(bearer(mesero))
        .set(k)
        .send({ lines: [{ variantId: m.variantId, qty: 1 }] });
    const first = await add().expect(201);
    const again = await add().expect(201);
    expect(first.body.lines).toHaveLength(2);
    expect(again.body.lines).toHaveLength(2);
    expect(first.body.lines[1]).toMatchObject({ batch: 2, lineTotalCop: 3700 });
    expect(again.body.totalCop).toBe(11400 + 3700);
  });

  it('adiciones con cantidad: repetir una adición suma unidades (2 × (3.700 + 2 × 2.000) = 15.400)', async () => {
    const res = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send({
        type: 'LLEVAR',
        lines: [
          {
            variantId: m.variantId,
            qty: 2,
            modifierIds: [m.modifierId, m.modifierId],
          },
        ],
      })
      .expect(201);
    expect(res.body.lines[0]).toMatchObject({
      modifiersCop: 4000,
      lineTotalCop: 15400,
      modifiers: [{ id: m.modifierId, priceDeltaCop: 2000, qty: 2 }],
    });
    const board = await http()
      .get('/api/kitchen')
      .set(bearer(cocina))
      .expect(200);
    const ticket = board.body.tickets.find(
      (x: { orderId: string }) => x.orderId === res.body.id,
    );
    expect(ticket.lines[0].modifiers).toEqual(['2× Queso']);
    // Más de 10 unidades de la misma adición se rechaza.
    await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send({
        type: 'LLEVAR',
        lines: [
          {
            variantId: m.variantId,
            qty: 1,
            modifierIds: Array(11).fill(m.modifierId),
          },
        ],
      })
      .expect(400);
  });

  it('agotado, adicional ajeno y adicionales fuera de rango se rechazan con su código', async () => {
    const { db, pool } = ownerDb();
    try {
      await db
        .update(products)
        .set({ isSoldOut: true })
        .where(eq(products.id, m.productId));
      const sold = await http()
        .post('/api/orders')
        .set(bearer(mesero))
        .set(key())
        .send(order(await freshTable()))
        .expect(422);
      expect(sold.body.code).toBe('AGOTADO');
    } finally {
      await db
        .update(products)
        .set({ isSoldOut: false })
        .where(eq(products.id, m.productId));
      await pool.end();
    }
    const foreign = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send({
        type: 'LLEVAR',
        lines: [
          { variantId: m.variantId, qty: 1, modifierIds: [randomUUID()] },
        ],
      })
      .expect(422);
    expect(foreign.body.code).toBe('ADICIONAL_NO_PERMITIDO');
  });

  it('para llevar no lleva mesa; mesa sin mesa se rechaza', async () => {
    await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send({ type: 'MESA', lines: [{ variantId: m.variantId, qty: 1 }] })
      .expect(400);
    const res = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send({
        type: 'LLEVAR',
        customerName: 'Juan',
        lines: [{ variantId: m.variantId, qty: 1 }],
      })
      .expect(201);
    expect(res.body).toMatchObject({
      type: 'LLEVAR',
      tables: [],
      customerName: 'Juan',
    });
  });

  it('cocina: ve la comanda sin precios, la prepara y la marca lista; el mesero la entrega', async () => {
    const created = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(await freshTable()))
      .expect(201);
    const lineId = created.body.lines[0].id as string;

    const board = await http()
      .get('/api/kitchen')
      .set(bearer(cocina))
      .expect(200);
    const ticket = board.body.tickets.find(
      (x: { orderId: string }) => x.orderId === created.body.id,
    );
    expect(ticket).toMatchObject({
      station: { id: m.stationId },
      batch: 1,
      lines: [{ id: lineId, modifiers: ['Queso'], status: 'PENDIENTE' }],
    });
    expect(JSON.stringify(board.body)).not.toMatch(/Cop/);

    await http()
      .post(`/api/kitchen/lines/${lineId}/status`)
      .set(bearer(cocina))
      .send({ status: 'PREPARANDO' })
      .expect(200);
    await http()
      .post(`/api/kitchen/lines/${lineId}/status`)
      .set(bearer(cocina))
      .send({ status: 'LISTO' })
      .expect(200);
    const open = await http()
      .get('/api/orders/open')
      .set(bearer(mesero))
      .expect(200);
    expect(
      open.body.orders.find((o: { id: string }) => o.id === created.body.id),
    ).toMatchObject({ readyCount: 1, lineCount: 1 });

    const delivered = await http()
      .post(`/api/orders/${created.body.id}/lines/${lineId}/deliver`)
      .set(bearer(mesero))
      .expect(200);
    expect(delivered.body.lines[0].status).toBe('ENTREGADO');
    // El mesero no puede usar la cocina, ni la cocina tomar pedidos.
    await http().get('/api/kitchen').set(bearer(mesero)).expect(403);
    await http()
      .post('/api/orders')
      .set(bearer(cocina))
      .set(key())
      .send(order(await freshTable()))
      .expect(403);
  });

  it('anular un plato pide motivo, baja el total y marca si la cocina ya lo había empezado', async () => {
    const created = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(await freshTable()))
      .expect(201);
    const lineId = created.body.lines[0].id as string;
    await http()
      .post(`/api/orders/${created.body.id}/lines/${lineId}/void`)
      .set(bearer(mesero))
      .send({ reason: '' })
      .expect(400);
    const res = await http()
      .post(`/api/orders/${created.body.id}/lines/${lineId}/void`)
      .set(bearer(mesero))
      .send({ reason: 'El cliente cambió de opinión' })
      .expect(200);
    expect(res.body).toMatchObject({
      totalCop: 0,
      lines: [
        { status: 'ANULADO', voidReason: 'El cliente cambió de opinión' },
      ],
    });
  });

  it('anular el pedido completo es de la caja: libera la mesa', async () => {
    const tableId = await freshTable();
    const created = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(tableId))
      .expect(201);
    await http()
      .post(`/api/orders/${created.body.id}/void`)
      .set(bearer(mesero))
      .send({ reason: 'Se fueron' })
      .expect(403);
    const voided = await http()
      .post(`/api/orders/${created.body.id}/void`)
      .set(bearer(cajero))
      .send({ reason: 'Se fueron sin pedir' })
      .expect(200);
    expect(voided.body).toMatchObject({ status: 'VOIDED', totalCop: 0 });
    await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(tableId))
      .expect(201);
  });

  it('pedir la cuenta queda marcado en el pedido abierto', async () => {
    const created = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(await freshTable()))
      .expect(201);
    const res = await http()
      .post(`/api/orders/${created.body.id}/request-bill`)
      .set(bearer(mesero))
      .expect(200);
    expect(res.body.billRequestedAt).not.toBeNull();
  });

  it('otro restaurante no ve ni toca los pedidos', async () => {
    const created = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(await freshTable()))
      .expect(201);
    await http()
      .get(`/api/orders/${created.body.id}`)
      .set(bearer(otroMesero))
      .expect(404);
    const open = await http()
      .get('/api/orders/open')
      .set(bearer(otroMesero))
      .expect(200);
    expect(open.body.orders).toEqual([]);
    const { db, pool } = ownerDb();
    try {
      const [o] = await db
        .select({ number: orders.number })
        .from(orders)
        .where(eq(orders.id, created.body.id));
      expect(o!.number).toBeGreaterThan(0);
    } finally {
      await pool.end();
    }
  });

  it('mover el pedido a otra mesa libera la vieja; unir mesas exige que estén libres', async () => {
    const a = await freshTable();
    const b = await freshTable();
    const c = await freshTable();
    const created = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(a))
      .expect(201);
    const id = created.body.id as string;
    const moved = await http()
      .post(`/api/orders/${id}/tables`)
      .set(bearer(mesero))
      .send({ tableIds: [b] })
      .expect(200);
    expect(moved.body.tables.map((x: { id: string }) => x.id)).toEqual([b]);
    // La mesa vieja quedó libre: otro pedido entra en ella.
    await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(a))
      .expect(201);
    // Unir con una mesa ocupada: no.
    const busy = await http()
      .post(`/api/orders/${id}/tables`)
      .set(bearer(mesero))
      .send({ tableIds: [b, a] })
      .expect(409);
    expect(busy.body.code).toBe('MESA_OCUPADA');
    const joined = await http()
      .post(`/api/orders/${id}/tables`)
      .set(bearer(mesero))
      .send({ tableIds: [b, c] })
      .expect(200);
    expect(joined.body.tables).toHaveLength(2);
    // La cocina ve el rótulo nuevo.
    const board = await http()
      .get('/api/kitchen')
      .set(bearer(cocina))
      .expect(200);
    const ticket = board.body.tickets.find(
      (x: { orderId: string }) => x.orderId === id,
    );
    expect(ticket.tables).toHaveLength(2);
    // Volver a una sola mesa (la que ya era suya) también sirve.
    await http()
      .post(`/api/orders/${id}/tables`)
      .set(bearer(mesero))
      .send({ tableIds: [c] })
      .expect(200);
  });

  it('la cocina trae sus colores de espera y ve tachado lo anulado', async () => {
    const tableId = await freshTable();
    const created = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(tableId))
      .expect(201);
    const lineId = created.body.lines[0].id as string;
    await http()
      .post(`/api/orders/${created.body.id}/lines/${lineId}/void`)
      .set(bearer(mesero))
      .send({ reason: 'el cliente cambió' })
      .expect(200);
    const board = await http()
      .get('/api/kitchen')
      .set(bearer(cocina))
      .expect(200);
    expect(board.body.settings).toEqual({
      delayedMin: 8,
      lateMin: 15,
      bell: true,
    });
    const line = board.body.tickets
      .flatMap((x: { lines: { id: string }[] }) => x.lines)
      .find((l: { id: string }) => l.id === lineId);
    expect(line).toMatchObject({
      status: 'ANULADO',
      voidReason: 'el cliente cambió',
      voidedAfterStart: false,
    });
    expect(JSON.stringify(board.body)).not.toMatch(/Cop/);
  });

  it('pasar el pedido a otro mesero es de la caja', async () => {
    const tableId = await freshTable();
    const created = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send(order(tableId))
      .expect(201);
    await http()
      .post(`/api/orders/${created.body.id}/waiter`)
      .set(bearer(mesero))
      .send({ waiterId: t.cajero.id })
      .expect(403);
    const res = await http()
      .post(`/api/orders/${created.body.id}/waiter`)
      .set(bearer(cajero))
      .send({ waiterId: t.cajero.id })
      .expect(200);
    expect(res.body.waiter.id).toBe(t.cajero.id);
  });
});
