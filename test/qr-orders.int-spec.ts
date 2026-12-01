import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { diningTables, qrRequests, tenants } from '../src/core/db/schema';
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

describe('Pedidos desde la carta (QR): el cliente pide, el mesero aprueba', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let code: string;
  let admin: string;
  let mesero: string;
  let cocina: string;
  const http = () => request(app.getHttpServer());

  /** Una mesa nueva con su código de QR. */
  async function freshTable(): Promise<{ id: string; token: string }> {
    const { db, pool } = ownerDb();
    try {
      const id = newId();
      const [r] = await db
        .insert(diningTables)
        .values({
          id,
          tenantId: t.tenantId,
          branchId: t.branchId,
          zoneId: m.zoneId,
          label: `Q-${id.slice(-6)}`,
        })
        .returning({ token: diningTables.qrToken });
      return { id, token: r!.token };
    } finally {
      await pool.end();
    }
  }

  const ask = (body: Record<string, unknown>) =>
    http()
      .post(`/api/public/carta/${code}/pedidos`)
      .send({
        key: randomUUID(),
        lines: [
          { variantId: m.variantId, qty: 2, modifierIds: [m.modifierId] },
        ],
        ...body,
      });

  const enable = (on: boolean, extra: Record<string, unknown> = {}) =>
    http()
      .put('/api/qr/settings')
      .set(bearer(admin))
      .send({ enabled: on, ttlMin: 20, maxPending: 15, ...extra })
      .expect(200);

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('QR');
    m = await createMenu(t);
    code = `qr-${newId().slice(-12)}`;
    const { db, pool } = ownerDb();
    try {
      await db
        .update(tenants)
        .set({ publicCode: code })
        .where(eq(tenants.id, t.tenantId));
    } finally {
      await pool.end();
    }
    admin = (await login(app, t.admin)).token;
    mesero = (await login(app, t.mesero)).token;
    cocina = (await login(app, t.cocina)).token;
  });
  afterAll(() => app.close());

  it('cada mesa recibe un código de QR con aleatoriedad criptográfica (32 hexadecimales, distintos)', async () => {
    const tokens = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const { token } = await freshTable();
      expect(token).toMatch(/^[0-9a-f]{32}$/);
      tokens.add(token);
    }
    expect(tokens.size).toBe(5);
  });

  it('apagado (así viene): la carta no recibe pedidos', async () => {
    const table = await freshTable();
    const info = await http()
      .get(`/api/public/carta/${code}/mesa/${table.token}`)
      .expect(200);
    expect(info.body).toEqual({
      label: expect.stringMatching(/^Q-/),
      ordering: false,
    });
    const res = await ask({ mesa: table.token }).expect(403);
    expect(res.body.code).toBe('PEDIDOS_QR_APAGADOS');
  });

  it('solo el administrador cambia la configuración', async () => {
    await http()
      .put('/api/qr/settings')
      .set(bearer(mesero))
      .send({ enabled: true, ttlMin: 20, maxPending: 15 })
      .expect(403);
    const res = await enable(true);
    expect(res.body).toEqual({ enabled: true, ttlMin: 20, maxPending: 15 });
  });

  it('el cliente pide sin sesión, con precios del servidor; reintentar no duplica', async () => {
    await enable(true);
    const table = await freshTable();
    const key = randomUUID();
    const first = await ask({ mesa: table.token, key }).expect(201);
    expect(first.body).toMatchObject({
      status: 'PENDIENTE',
      totalCop: 11400,
      orderNumber: null,
    });
    const again = await ask({ mesa: table.token, key }).expect(201);
    expect(again.body.id).toBe(first.body.id);
    // Un precio en el cuerpo se rechaza.
    await ask({
      mesa: table.token,
      lines: [{ variantId: m.variantId, qty: 1, unitPriceCop: 1 }],
    }).expect(400);
    // Un código de mesa inventado no sirve.
    const bad = await ask({ mesa: 'abcdef123456' }).expect(404);
    expect(bad.body.code).toBe('MESA_NO_ENCONTRADA');
  });

  it('el mesero lo ve, lo aprueba y pasa a cocina; el cliente ve el número de pedido', async () => {
    await enable(true);
    const table = await freshTable();
    const asked = await ask({
      mesa: table.token,
      lines: [{ variantId: m.variantId, qty: 1, notes: 'sin cebolla' }],
    }).expect(201);
    // Sin sesión no se ve la lista de solicitudes.
    await http().get('/api/qr-requests').expect(401);
    const list = await http()
      .get('/api/qr-requests')
      .set(bearer(mesero))
      .expect(200);
    const mine = list.body.requests.find(
      (r: { id: string }) => r.id === asked.body.id,
    );
    expect(mine).toMatchObject({
      table: { id: table.id },
      openOrderNumber: null,
      totalCop: 3700,
      lines: [{ qty: 1, notes: 'sin cebolla', lineTotalCop: 3700 }],
    });

    // Dos aprobaciones a la vez dan el mismo pedido.
    const [a, b] = await Promise.all([
      http()
        .post(`/api/qr-requests/${asked.body.id}/approve`)
        .set(bearer(mesero)),
      http()
        .post(`/api/qr-requests/${asked.body.id}/approve`)
        .set(bearer(mesero)),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.id).toBe(b.body.id);
    expect(a.body).toMatchObject({ type: 'MESA', totalCop: 3700 });

    const board = await http()
      .get('/api/kitchen')
      .set(bearer(cocina))
      .expect(200);
    expect(
      board.body.tickets.some(
        (x: { orderId: string }) => x.orderId === a.body.id,
      ),
    ).toBe(true);

    const seen = await http()
      .get(`/api/public/carta/${code}/pedidos/${asked.body.id}`)
      .expect(200);
    expect(seen.body).toMatchObject({
      status: 'APROBADO',
      orderNumber: a.body.number,
    });
  });

  it('si la mesa ya tiene pedido, aprobar suma los platos a ese pedido (otro envío)', async () => {
    await enable(true);
    const table = await freshTable();
    const open = await http()
      .post('/api/orders')
      .set(bearer(mesero))
      .set({ 'Idempotency-Key': randomUUID() })
      .send({
        type: 'MESA',
        tableId: table.id,
        lines: [{ variantId: m.variantId, qty: 1 }],
      })
      .expect(201);
    const asked = await ask({ mesa: table.token }).expect(201);
    const list = await http()
      .get('/api/qr-requests')
      .set(bearer(mesero))
      .expect(200);
    expect(
      list.body.requests.find((r: { id: string }) => r.id === asked.body.id)
        .openOrderNumber,
    ).toBe(open.body.number);
    const res = await http()
      .post(`/api/qr-requests/${asked.body.id}/approve`)
      .set(bearer(mesero))
      .expect(200);
    expect(res.body.id).toBe(open.body.id);
    expect(res.body.lines.map((l: { batch: number }) => l.batch)).toEqual([
      1, 2,
    ]);
    expect(res.body.totalCop).toBe(3700 + 11400);
  });

  it('rechazar pide motivo y el cliente lo ve; ya no se puede aprobar', async () => {
    await enable(true);
    const asked = await ask({ customerName: 'Juan' }).expect(201);
    await http()
      .post(`/api/qr-requests/${asked.body.id}/reject`)
      .set(bearer(mesero))
      .send({ reason: '' })
      .expect(400);
    await http()
      .post(`/api/qr-requests/${asked.body.id}/reject`)
      .set(bearer(mesero))
      .send({ reason: 'Se acabó el pan' })
      .expect(200);
    const seen = await http()
      .get(`/api/public/carta/${code}/pedidos/${asked.body.id}`)
      .expect(200);
    expect(seen.body).toMatchObject({
      status: 'RECHAZADO',
      rejectReason: 'Se acabó el pan',
    });
    const res = await http()
      .post(`/api/qr-requests/${asked.body.id}/approve`)
      .set(bearer(mesero))
      .expect(409);
    expect(res.body.code).toBe('SOLICITUD_CERRADA');
  });

  it('para llevar sin mesa exige nombre; las vencidas no se aprueban', async () => {
    await enable(true);
    const noName = await ask({}).expect(422);
    expect(noName.body.code).toBe('NOMBRE_REQUERIDO');
    const asked = await ask({ customerName: 'Ana' }).expect(201);
    const { db, pool } = ownerDb();
    try {
      await db
        .update(qrRequests)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(qrRequests.id, asked.body.id));
    } finally {
      await pool.end();
    }
    const seen = await http()
      .get(`/api/public/carta/${code}/pedidos/${asked.body.id}`)
      .expect(200);
    expect(seen.body.status).toBe('VENCIDO');
    const res = await http()
      .post(`/api/qr-requests/${asked.body.id}/approve`)
      .set(bearer(mesero))
      .expect(409);
    expect(res.body.code).toBe('SOLICITUD_VENCIDA');
  });

  it('con demasiados pedidos por atender, el siguiente espera', async () => {
    await enable(true, { maxPending: 1 });
    // Atiende lo que quedó de otras pruebas para empezar en cero.
    const list = await http()
      .get('/api/qr-requests')
      .set(bearer(mesero))
      .expect(200);
    for (const r of list.body.requests)
      await http()
        .post(`/api/qr-requests/${r.id}/reject`)
        .set(bearer(mesero))
        .send({ reason: 'Limpieza de la prueba' })
        .expect(200);
    await ask({ customerName: 'Uno' }).expect(201);
    const res = await ask({ customerName: 'Dos' }).expect(429);
    expect(res.body.code).toBe('DEMASIADOS_PEDIDOS');
    await enable(true);
  });

  it('otro restaurante no ve ni aprueba las solicitudes', async () => {
    await enable(true);
    const asked = await ask({ customerName: 'Luis' }).expect(201);
    const otro = await createTenant('QROtro');
    const otroMesero = (await login(app, otro.mesero)).token;
    const list = await http()
      .get('/api/qr-requests')
      .set(bearer(otroMesero))
      .expect(200);
    expect(list.body.requests).toEqual([]);
    await http()
      .post(`/api/qr-requests/${asked.body.id}/approve`)
      .set(bearer(otroMesero))
      .expect(404);
  });
});
