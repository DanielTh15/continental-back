import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { diningTables, paymentMethods } from '../src/core/db/schema';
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

/**
 * Fase 4: abre caja con $100.000, cobra con medios distintos, divide uno en 3, registra una salida
 * de $20.000, cierra contando de menos y verifica que pide aprobación; aprueba y lee el Z.
 */
describe('Fase 4 · caja, cierre a ciegas y domicilios', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let admin: string;
  let cajero: string;
  let mesero: string;
  let cardId: string;
  const http = () => request(app.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });

  async function freshTable(): Promise<string> {
    const { db, pool } = ownerDb();
    try {
      const id = newId();
      await db.insert(diningTables).values({
        id,
        tenantId: t.tenantId,
        branchId: t.branchId,
        zoneId: m.zoneId,
        label: `C-${id.slice(-6)}`,
      });
      return id;
    } finally {
      await pool.end();
    }
  }

  /** Pedido de mesa con `qty` perros de $3.700. */
  async function order(qty: number): Promise<{ id: string; totalCop: number }> {
    const res = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set(key())
      .send({
        type: 'MESA',
        tableId: await freshTable(),
        lines: [{ variantId: m.variantId, qty }],
      })
      .expect(201);
    return res.body;
  }

  const pay = (orderId: string, payments: unknown[], k = randomUUID()) =>
    http()
      .post(`/api/cash/orders/${orderId}/pay`)
      .set(bearer(cajero))
      .set({ 'Idempotency-Key': k })
      .send({ payments });

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Caja');
    m = await createMenu(t);
    const { db, pool } = ownerDb();
    cardId = newId();
    await db.insert(paymentMethods).values({
      id: cardId,
      tenantId: t.tenantId,
      name: 'Datáfono',
      feeBp: 300,
    });
    await pool.end();
    admin = (await login(app, t.admin)).token;
    cajero = (await login(app, t.cajero)).token;
    mesero = (await login(app, t.mesero)).token;
  });
  afterAll(() => app.close());

  it('sin caja abierta no se cobra; la base respeta los ajustes', async () => {
    const o = await order(1);
    const res = await pay(o.id, [
      { methodId: m.cashId, amountCop: 3700 },
    ]).expect(409);
    expect(res.body.code).toBe('CAJA_CERRADA');
    await http()
      .post('/api/cash/shift/open')
      .set(bearer(cajero))
      .send({ openingFloatCop: 10 })
      .expect(422);
    await http()
      .post(`/api/orders/${o.id}/void`)
      .set(bearer(cajero))
      .send({ reason: 'prueba' });
  });

  it('día completo: cobros mixtos, dividido en 3, salida, cierre con faltante, aprobación y Z', async () => {
    // Tolerancia: hasta $3.000 de diferencia cierra solo; más pide aprobación.
    const cfg = await http()
      .get('/api/settings')
      .set(bearer(admin))
      .expect(200);
    await http()
      .put('/api/settings')
      .set(bearer(admin))
      .send({ ...cfg.body, cashWarnDiffCop: 1000, cashApprovalDiffCop: 3000 })
      .expect(200);
    const opened = await http()
      .post('/api/cash/shift/open')
      .set(bearer(cajero))
      .send({ openingFloatCop: 100_000 })
      .expect(201);
    expect(opened.body.shift.openingFloatCop).toBe(100_000);
    await http()
      .post('/api/cash/shift/open')
      .set(bearer(cajero))
      .send({ openingFloatCop: 100_000 })
      .expect(409);

    // 1) Efectivo con devuelta: 2 × 3.700 = 7.400, paga con 10.000.
    const a = await order(2);
    const ra = await pay(a.id, [
      { methodId: m.cashId, amountCop: 7400, tenderedCop: 10_000 },
    ]).expect(200);
    expect(ra.body.changeCop).toBe(2600);
    expect(ra.body.order.status).toBe('CLOSED');
    expect(ra.body.order.dueCop).toBe(0);

    // 2) Mixto con propina y descuento: 3 × 3.700 = 11.100 − 1.100 = 10.000.
    const b = await order(3);
    await http()
      .post(`/api/cash/orders/${b.id}/discount`)
      .set(bearer(cajero))
      .send({ amountCop: 1100, reason: 'cliente frecuente' })
      .expect(200);
    const rb = await pay(b.id, [
      { methodId: cardId, amountCop: 6000, tipCop: 1000 },
      { methodId: m.cashId, amountCop: 4000 },
    ]).expect(200);
    expect(rb.body.order).toMatchObject({
      status: 'CLOSED',
      tipCop: 1000,
      paidCop: 10_000,
    });

    // 3) Dividido en 3 partes que suman exacto: 10 × 3.700 = 37.000 → 12.334 + 12.333 + 12.333.
    const c = await order(10);
    for (const part of [12_334, 12_333]) {
      const r = await pay(c.id, [
        { methodId: m.cashId, amountCop: part },
      ]).expect(200);
      expect(r.body.order.status).toBe('OPEN');
    }
    // Cobrar de más: no.
    await pay(c.id, [{ methodId: m.cashId, amountCop: 20_000 }]).expect(422);
    const last = await pay(c.id, [
      { methodId: m.cashId, amountCop: 12_333 },
    ]).expect(200);
    expect(last.body.order.status).toBe('CLOSED');

    // El mismo cobro enviado dos veces entra una vez.
    const d = await order(1);
    const k = randomUUID();
    const [p1, p2] = await Promise.all([
      pay(d.id, [{ methodId: m.cashId, amountCop: 3700 }], k),
      pay(d.id, [{ methodId: m.cashId, amountCop: 3700 }], k),
    ]);
    expect([p1.status, p2.status]).toEqual([200, 200]);
    const paid = await http()
      .get(`/api/cash/orders/${d.id}/payments`)
      .set(bearer(cajero))
      .expect(200);
    expect(paid.body.payments).toHaveLength(1);

    // Un pedido con pagos no se anula.
    const e = await order(1);
    await pay(e.id, [{ methodId: m.cashId, amountCop: 1000 }]).expect(200);
    const blocked = await http()
      .post(`/api/orders/${e.id}/void`)
      .set(bearer(cajero))
      .send({ reason: 'error' })
      .expect(409);
    expect(blocked.body.code).toBe('PEDIDO_CON_PAGOS');
    // Anular ese pago exige el PIN de un administrador.
    const pays = await http()
      .get(`/api/cash/orders/${e.id}/payments`)
      .set(bearer(cajero))
      .expect(200);
    const pid = pays.body.payments[0].id as string;
    const noPin = await http()
      .post(`/api/cash/payments/${pid}/void`)
      .set(bearer(cajero))
      .send({ reason: 'cobro equivocado' })
      .expect(403);
    expect(noPin.body.code).toBe('FALTA_PIN');
    await http()
      .put('/api/cash-admin/pin')
      .set(bearer(admin))
      .send({ pin: '4321' })
      .expect(200);
    await http()
      .post(`/api/cash/payments/${pid}/void`)
      .set(bearer(cajero))
      .send({ reason: 'cobro equivocado', pin: '0000' })
      .expect(403);
    const voided = await http()
      .post(`/api/cash/payments/${pid}/void`)
      .set(bearer(cajero))
      .send({ reason: 'cobro equivocado', pin: '4321' })
      .expect(200);
    expect(voided.body.paidCop).toBe(0);
    await http()
      .post(`/api/orders/${e.id}/void`)
      .set(bearer(cajero))
      .send({ reason: 'error' })
      .expect(200);

    // Salida de $20.000 (compra de hielo).
    await http()
      .post('/api/cash/movements')
      .set(bearer(cajero))
      .send({ direction: 'OUT', amountCop: 20_000, reason: 'compra de hielo' })
      .expect(201);

    // El cajero nunca ve el efectivo esperado.
    const cur = await http()
      .get('/api/cash/shift')
      .set(bearer(cajero))
      .expect(200);
    expect(JSON.stringify(cur.body)).not.toMatch(/expected/i);
    await http().get('/api/cash-admin/shifts').set(bearer(cajero)).expect(403);

    // Esperado = 100.000 + 7.400 + 4.000 + 37.000 + 3.700 − 20.000 = 132.100. Cuenta 5.000 menos.
    const counted = 127_100;
    const closed = await http()
      .post('/api/cash/shift/close')
      .set(bearer(cajero))
      .send({
        counts: [
          { denominationCop: 50_000, qty: 2 },
          { denominationCop: 20_000, qty: 1 },
          { denominationCop: 5_000, qty: 1 },
          { denominationCop: 2_000, qty: 1 },
          { denominationCop: 100, qty: 1 },
        ],
      })
      .expect(200);
    expect(closed.body.status).toBe('PENDIENTE_APROBACION');
    expect(JSON.stringify(closed.body)).not.toMatch(/132/);

    const list = await http()
      .get('/api/cash-admin/shifts')
      .set(bearer(admin))
      .expect(200);
    const shift = list.body.shifts[0];
    expect(shift).toMatchObject({
      status: 'PENDIENTE_APROBACION',
      expectedCashCop: 132_100,
      countedCashCop: counted,
      differenceCop: -5_000,
    });
    await http()
      .post(`/api/cash-admin/shifts/${shift.id}/approve`)
      .set(bearer(admin))
      .send({ notes: 'faltante descontado al cajero' })
      .expect(200);
    const z = await http()
      .get(`/api/cash-admin/shifts/${shift.id}/report`)
      .set(bearer(admin))
      .expect(200);
    expect(z.body).toMatchObject({
      kind: 'Z',
      ordersClosed: 4,
      discountsCop: 1100,
      tipsCop: 1000,
      feesCop: 210, // 3 % de 7.000 en datáfono
      movementsOutCop: 20_000,
      expectedCashCop: 132_100,
      differenceCop: -5_000,
      voidedPayments: 1,
    });
    // Un turno cerrado no se reabre ni recibe pagos.
    const f = await order(1);
    await pay(f.id, [{ methodId: m.cashId, amountCop: 3700 }]).expect(409);
    await http()
      .post(`/api/orders/${f.id}/void`)
      .set(bearer(cajero))
      .send({ reason: 'fin' });
  });

  it('domicilio: autocompleta por celular, cobra el domicilio, despacha y entrega', async () => {
    await http()
      .post('/api/cash/shift/open')
      .set(bearer(cajero))
      .send({ openingFloatCop: 50_000 })
      .expect(201);
    const delivery = {
      type: 'DOMICILIO',
      customerName: 'Laura',
      delivery: {
        phone: '300 555 1234',
        address: 'Calle 5 # 10-20',
        feeCop: 3000,
      },
      lines: [{ variantId: m.variantId, qty: 2 }],
    };
    await http()
      .post('/api/orders')
      .set(bearer(cajero))
      .set(key())
      .send({ ...delivery, delivery: undefined })
      .expect(400);
    const created = await http()
      .post('/api/orders')
      .set(bearer(cajero))
      .set(key())
      .send(delivery)
      .expect(201);
    expect(created.body).toMatchObject({
      type: 'DOMICILIO',
      deliveryFeeCop: 3000,
      dueCop: 7400 + 3000,
      delivery: { phone: '3005551234', status: 'PENDIENTE' },
    });
    const ac = await http()
      .get('/api/cash/deliveries/customer?phone=3005551234')
      .set(bearer(cajero))
      .expect(200);
    expect(ac.body).toMatchObject({
      found: true,
      name: 'Laura',
      address: 'Calle 5 # 10-20',
    });

    const id = created.body.id as string;
    await http()
      .post(`/api/cash/deliveries/${id}/delivered`)
      .set(bearer(cajero))
      .expect(409);
    await http()
      .post(`/api/cash/deliveries/${id}/dispatch`)
      .set(bearer(cajero))
      .send({ riderName: 'Pedro' })
      .expect(200);
    await http()
      .post(`/api/cash/deliveries/${id}/delivered`)
      .set(bearer(cajero))
      .expect(200);
    const board = await http()
      .get('/api/cash/deliveries')
      .set(bearer(cajero))
      .expect(200);
    expect(
      board.body.deliveries.find((x: { orderId: string }) => x.orderId === id),
    ).toMatchObject({
      deliveryStatus: 'ENTREGADO',
      riderName: 'Pedro',
      dueCop: 10_400,
    });
    const r = await pay(id, [{ methodId: m.cashId, amountCop: 10_400 }]).expect(
      200,
    );
    expect(r.body.order.status).toBe('CLOSED');
  });
});
