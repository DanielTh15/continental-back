import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { tenants } from '../src/core/db/schema';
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

describe('Domicilios por link (experimental): el cliente pide, la caja confirma', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let code: string;
  let admin: string;
  let cajero: string;
  let mesero: string;
  const http = () => request(app.getHttpServer());

  const ajustes = {
    enabled: true,
    whatsapp: '300 123 4567',
    feeCop: 5000,
    minOrderCop: 0,
    zones: [{ name: 'Laureles', feeCop: 6000 }],
  };
  const save = (body: Record<string, unknown>) =>
    http().put('/api/delivery/settings').set(bearer(admin)).send(body);

  const pedir = (extra: Record<string, unknown> = {}) =>
    http()
      .post(`/api/public/carta/${code}/domicilios`)
      .send({
        key: randomUUID(),
        customerName: 'Ana Gómez',
        phone: '300 555 1234',
        address: 'Calle 10 # 20-30',
        zone: 'laureles',
        reference: 'Casa azul',
        payment: 'EFECTIVO',
        cashForCop: 50000,
        lines: [
          { variantId: m.variantId, qty: 2, modifierIds: [m.modifierId] },
        ],
        ...extra,
      });

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('DOM');
    m = await createMenu(t);
    code = `dom-${newId().slice(-12)}`;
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
    cajero = (await login(app, t.cajero)).token;
    mesero = (await login(app, t.mesero)).token;
  });
  afterAll(() => app.close());

  it('apagado (así viene): el link no recibe domicilios', async () => {
    const info = await http()
      .get(`/api/public/carta/${code}/domicilios`)
      .expect(200);
    expect(info.body).toMatchObject({ enabled: false, whatsapp: null });
    await pedir().expect(403);
  });

  it('solo el administrador lo configura; encender exige el WhatsApp', async () => {
    await http()
      .put('/api/delivery/settings')
      .set(bearer(cajero))
      .send(ajustes)
      .expect(403);
    await save({ ...ajustes, whatsapp: '' }).expect(400);
    const res = await save(ajustes).expect(200);
    // «300 123 4567» se guarda con el indicativo de Colombia.
    expect(res.body).toMatchObject({ enabled: true, whatsapp: '573001234567' });
    const info = await http()
      .get(`/api/public/carta/${code}/domicilios`)
      .expect(200);
    expect(info.body.zones).toEqual([{ name: 'Laureles', feeCop: 6000 }]);
  });

  it('el cliente envía: precios y domicilio del servidor (según el barrio); reintentar no duplica', async () => {
    await save(ajustes).expect(200);
    const key = randomUUID();
    const a = await pedir({ key }).expect(201);
    expect(a.body).toMatchObject({
      status: 'PENDIENTE',
      totalCop: 11400,
      deliveryFeeCop: 6000,
      grandTotalCop: 17400,
      whatsapp: '573001234567',
      customerName: 'Ana Gómez',
      delivery: {
        phone: '3005551234',
        zone: 'Laureles',
        payment: 'EFECTIVO',
        cashForCop: 50000,
      },
    });
    expect(a.body.ticket).toBeGreaterThan(0);
    const b = await pedir({ key }).expect(201);
    expect(b.body.id).toBe(a.body.id);
    // Barrio que no está en la lista: el costo por defecto.
    const otro = await pedir({
      zone: 'Belén',
      payment: 'TRANSFERENCIA',
    }).expect(201);
    expect(otro.body).toMatchObject({
      deliveryFeeCop: 5000,
      delivery: { zone: 'Belén', cashForCop: null },
    });
  });

  it('pedido mínimo y datos obligatorios', async () => {
    await save({ ...ajustes, minOrderCop: 100_000 }).expect(200);
    const res = await pedir().expect(422);
    expect(res.body.message).toMatch(/mínimo/);
    await save(ajustes).expect(200);
    await pedir({ phone: '12' }).expect(400);
    await pedir({ address: '' }).expect(400);
    await pedir({ payment: 'BITCOIN' }).expect(400);
    await pedir({ customerName: '' }).expect(400);
  });

  it('la caja lo ve (el mesero no en su lista), lo confirma y pasa a cocina como domicilio', async () => {
    await save(ajustes).expect(200);
    const asked = await pedir({ phone: '3110000001' }).expect(201);
    const meseroList = await http()
      .get('/api/qr-requests')
      .set(bearer(mesero))
      .expect(200);
    expect(
      meseroList.body.requests.some(
        (r: { id: string }) => r.id === asked.body.id,
      ),
    ).toBe(false);
    const list = await http()
      .get('/api/qr-requests/domicilios')
      .set(bearer(cajero))
      .expect(200);
    const mine = list.body.requests.find(
      (r: { id: string }) => r.id === asked.body.id,
    );
    expect(mine).toMatchObject({
      grandTotalCop: 17400,
      customerName: 'Ana Gómez',
    });

    const order = await http()
      .post(`/api/qr-requests/${asked.body.id}/approve`)
      .set(bearer(cajero))
      .expect(200);
    expect(order.body).toMatchObject({
      type: 'DOMICILIO',
      totalCop: 11400,
      deliveryFeeCop: 6000,
      delivery: {
        phone: '3110000001',
        address: 'Calle 10 # 20-30',
        reference: 'Barrio Laureles · Casa azul',
        status: 'PENDIENTE',
      },
    });
    const status = await http()
      .get(`/api/public/carta/${code}/pedidos/${asked.body.id}`)
      .expect(200);
    expect(status.body.status).toBe('APROBADO');
    const after = await http()
      .get('/api/qr-requests/domicilios')
      .set(bearer(cajero))
      .expect(200);
    expect(
      after.body.requests.some((r: { id: string }) => r.id === asked.body.id),
    ).toBe(false);
  });

  it('un mismo celular no puede dejar más de 3 domicilios esperando', async () => {
    await save(ajustes).expect(200);
    for (let i = 0; i < 3; i++)
      await pedir({ phone: '3129999999' }).expect(201);
    await pedir({ phone: '3129999999' }).expect(429);
  });
});
