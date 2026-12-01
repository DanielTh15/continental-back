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

  it('QR único: el cliente escribe el número de su mesa, recibe un número corto y ve el detalle', async () => {
    const off = await http().get(`/api/public/carta/${code}/pedir`).expect(200);
    expect(off.body).toEqual({ ordering: expect.any(Boolean) });
    await enable(true);
    expect(
      (await http().get(`/api/public/carta/${code}/pedir`).expect(200)).body,
    ).toEqual({ ordering: true });

    const table = await freshTable();
    const label = (
      await http().get(`/api/public/carta/${code}/mesa/${table.token}`)
    ).body.label as string;
    // «q-abc123», con otras mayúsculas o espacios, es la misma mesa.
    const typed = ` ${label.toLowerCase()} `;
    const info = await http()
      .get(`/api/public/carta/${code}/mesas/${encodeURIComponent(typed)}`)
      .expect(200);
    expect(info.body).toEqual({ label, ordering: true });
    const none = await http()
      .get(`/api/public/carta/${code}/mesas/no-existe-99`)
      .expect(404);
    expect(none.body.message).toMatch(/No encontramos la mesa/);

    const first = await ask({ mesaNumero: typed }).expect(201);
    const second = await ask({ mesaNumero: label }).expect(201);
    expect(first.body).toMatchObject({ table: label, status: 'PENDIENTE' });
    expect(first.body.ticket).toBeGreaterThan(0);
    expect(second.body.ticket).toBe(first.body.ticket + 1);
    // El detalle trae cada plato con sus adiciones.
    expect(first.body.lines).toEqual([
      expect.objectContaining({ qty: 2, modifiers: [expect.any(String)] }),
    ]);
    // El mesero ve el mismo número corto.
    const list = await http()
      .get('/api/qr-requests')
      .set(bearer(mesero))
      .expect(200);
    expect(
      list.body.requests.find((r: { id: string }) => r.id === first.body.id)
        ?.ticket,
    ).toBe(first.body.ticket);
    const bad = await ask({ mesaNumero: 'no-existe-99' }).expect(404);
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

  describe('Fase 8 · cierre: límites, rotar el QR y ataques', () => {
    beforeAll(async () => {
      // Una app nueva: el límite por IP (30 envíos por minuto) arranca en cero para estas pruebas.
      await app.close();
      app = await createTestApp();
      await enable(true, { maxPending: 40 });
    });

    it('una mesa no puede tener más de 3 solicitudes esperando', async () => {
      const mesa = await freshTable();
      for (let i = 0; i < 3; i++) await ask({ mesa: mesa.token }).expect(201);
      const res = await ask({ mesa: mesa.token }).expect(429);
      expect(res.body.code).toBe('MESA_CON_PEDIDOS_PENDIENTES');
      // Otra mesa sí puede.
      await ask({ mesa: (await freshTable()).token }).expect(201);
    });

    it('rotar el QR: el viejo deja de servir y el nuevo funciona; solo el administrador', async () => {
      const mesa = await freshTable();
      await http()
        .get(`/api/public/carta/${code}/mesa/${mesa.token}`)
        .expect(200);
      await http()
        .post(`/api/floor/tables/${mesa.id}/rotate-qr`)
        .set(bearer(mesero))
        .expect(403);
      const r = await http()
        .post(`/api/floor/tables/${mesa.id}/rotate-qr`)
        .set(bearer(admin))
        .expect(200);
      expect(r.body.qrToken).not.toBe(mesa.token);
      await http()
        .get(`/api/public/carta/${code}/mesa/${mesa.token}`)
        .expect(404);
      await ask({ mesa: mesa.token }).expect(404);
      await http()
        .get(`/api/public/carta/${code}/mesa/${r.body.qrToken}`)
        .expect(200);
    });

    it('ataques: cuerpo enorme, precios inventados, cantidades raras, códigos falsos', async () => {
      const big = 'x'.repeat(70_000);
      await ask({ customerName: big }).expect(413);
      // El cliente no manda precios: un campo de más se rechaza (no se ignora en silencio).
      await http()
        .post(`/api/public/carta/${code}/pedidos`)
        .send({
          key: randomUUID(),
          customerName: 'Pícaro',
          lines: [{ variantId: m.variantId, qty: 1, unitPriceCop: 1 }],
        })
        .expect(400);
      await ask({
        customerName: 'X',
        lines: [{ variantId: m.variantId, qty: -2 }],
      }).expect(400);
      await ask({
        customerName: 'X',
        lines: [{ variantId: m.variantId, qty: 1.5 }],
      }).expect(400);
      await ask({
        customerName: 'X',
        lines: Array.from({ length: 31 }, () => ({
          variantId: m.variantId,
          qty: 1,
        })),
      }).expect(400);
      await ask({
        customerName: 'X',
        lines: [{ variantId: randomUUID(), qty: 1 }],
      }).expect((res) => expect([404, 422]).toContain(res.status));
      await ask({ mesa: 'ZZZ;drop table' }).expect(400);
      await ask({ mesa: 'abcdef123456' }).expect(404);
      const sqlish = await ask({ mesaNumero: "1' or '1'='1" });
      expect([404, 409, 422]).toContain(sqlish.status);
      await ask({ key: 'no-es-uuid', customerName: 'X' }).expect(400);
      await http()
        .post('/api/public/carta/no-existe-este-codigo/pedidos')
        .send({
          key: randomUUID(),
          customerName: 'X',
          lines: [{ variantId: m.variantId, qty: 1 }],
        })
        .expect(404);
      // Ningún error deja ver detalles internos.
      const res = await ask({ mesa: 'abcdef123456' });
      expect(JSON.stringify(res.body)).not.toMatch(
        /stack|drizzle|select |node_modules/i,
      );
    });

    it('dos personas aprueban la misma solicitud a la vez: el pedido entra una sola vez', async () => {
      const asked = await ask({ customerName: 'Doble' }).expect(201);
      const otro = (await login(app, t.cajero)).token;
      const [a, b] = await Promise.all([
        http()
          .post(`/api/qr-requests/${asked.body.id}/approve`)
          .set(bearer(mesero)),
        http()
          .post(`/api/qr-requests/${asked.body.id}/approve`)
          .set(bearer(otro)),
      ]);
      // La solicitud es la clave de idempotencia: los dos reciben EL MISMO pedido, sin duplicar platos.
      expect(a.status).toBeLessThan(300);
      expect(b.status).toBeLessThan(300);
      expect(a.body.id).toBe(b.body.id);
      expect(a.body.lines).toHaveLength(1);
    });

    it('el límite por minuto frena a quien manda pedidos sin parar', async () => {
      let limited = false;
      for (let i = 0; i < 35 && !limited; i++)
        limited = (await ask({ customerName: `Spam ${i}` })).status === 429;
      expect(limited).toBe(true);
    });
  });
});
