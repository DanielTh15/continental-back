import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { tenants } from '../src/core/db/schema';
import { newId } from '../src/core/ids';
import {
  bearer,
  createTenant,
  createTestApp,
  login,
  type TestTenant,
} from './app';
import { ownerDb } from './helpers';

describe('Puntos Continental: el cliente acumula y la caja canjea', () => {
  let app: INestApplication;
  let t: TestTenant;
  let code: string;
  let admin: string;
  let cajero: string;
  let mesero: string;
  const http = () => request(app.getHttpServer());
  const base = () => `/api/public/carta/${code}/clientes`;
  let phoneSeq = 3000000000 + Math.floor(Math.random() * 900000) * 1000;
  const phone = () => String(++phoneSeq);

  const settings = (extra: Record<string, unknown> = {}) => ({
    enabled: true,
    copPerPoint: 1000,
    pointValueCop: 10,
    expiryMonths: 12,
    minRedeemPoints: 10,
    ...extra,
  });

  async function customer() {
    const p = phone();
    const res = await http()
      .post(`${base()}/registro`)
      .send({
        name: 'Ana Pérez',
        phone: `+57 ${p}`,
        address: 'Calle 1 # 2-3',
        pin: '1234',
      })
      .expect(201);
    return { phone: p, token: res.body.token as string, me: res.body.me };
  }

  const newCode = async (token: string) =>
    (
      await http()
        .post(`${base()}/yo/codigo`)
        .set('X-Cliente', token)
        .expect(200)
    ).body.code as string;

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Puntos');
    code = `pt-${newId().slice(-12)}`;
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

  it('apagado (así viene): nadie se registra', async () => {
    const prog = await http().get(`${base()}/programa`).expect(200);
    expect(prog.body.enabled).toBe(false);
    const res = await http()
      .post(`${base()}/registro`)
      .send({ name: 'Ana Pérez', phone: phone(), pin: '1234' })
      .expect(403);
    expect(res.body.code).toBe('PUNTOS_APAGADOS');
  });

  it('solo el administrador cambia las reglas', async () => {
    await http()
      .put('/api/loyalty/settings')
      .set(bearer(cajero))
      .send(settings())
      .expect(403);
    const res = await http()
      .put('/api/loyalty/settings')
      .set(bearer(admin))
      .send(settings())
      .expect(200);
    expect(res.body).toEqual(settings());
    await http()
      .put('/api/loyalty/settings')
      .set(bearer(admin))
      .send(settings({ copPerPoint: 0 }))
      .expect(400);
  });

  it('registro, celular repetido, ingreso con PIN y panel', async () => {
    const c = await customer();
    expect(c.me).toMatchObject({
      customer: { name: 'Ana Pérez', phone: c.phone, address: 'Calle 1 # 2-3' },
      balance: 0,
      valueCop: 0,
      nextExpiry: null,
      entries: [],
    });
    const dup = await http()
      .post(`${base()}/registro`)
      .send({ name: 'Otra', phone: c.phone, pin: '9999' })
      .expect(409);
    expect(dup.body.code).toBe('CELULAR_REGISTRADO');
    const bad = await http()
      .post(`${base()}/ingreso`)
      .send({ phone: c.phone, pin: '0000' })
      .expect(401);
    expect(bad.body.code).toBe('DATOS_INVALIDOS');
    const ok = await http()
      .post(`${base()}/ingreso`)
      .send({ phone: c.phone, pin: '1234' })
      .expect(200);
    await http()
      .get(`${base()}/yo`)
      .set('X-Cliente', ok.body.token)
      .expect(200);
    await http().get(`${base()}/yo`).expect(401);
    await http()
      .post(`${base()}/salir`)
      .set('X-Cliente', ok.body.token)
      .expect(200);
    const gone = await http()
      .get(`${base()}/yo`)
      .set('X-Cliente', ok.body.token)
      .expect(401);
    expect(gone.body.code).toBe('SIN_SESION_CLIENTE');
  });

  it('la caja lee el código, suma por la compra y canjea una sola vez', async () => {
    const c = await customer();
    const k = await newCode(c.token);
    expect(k).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);

    // El mesero no maneja puntos.
    await http().get(`/api/loyalty/codes/${k}`).set(bearer(mesero)).expect(403);
    const card = await http()
      .get(`/api/loyalty/codes/${k.toLowerCase()}`)
      .set(bearer(cajero))
      .expect(200);
    expect(card.body).toMatchObject({
      customer: { phone: c.phone },
      balance: 0,
    });

    const small = await http()
      .post('/api/loyalty/earn')
      .set(bearer(cajero))
      .send({ code: k, amountCop: 999 })
      .expect(422);
    expect(small.body.code).toBe('COMPRA_PEQUENA');
    const earn = await http()
      .post('/api/loyalty/earn')
      .set(bearer(cajero))
      .send({ code: k, amountCop: 45_900 })
      .expect(200);
    expect(earn.body).toEqual({ points: 45, amountCop: 45_900, balance: 45 });

    const min = await http()
      .post('/api/loyalty/redeem')
      .set(bearer(cajero))
      .send({ code: k, points: 5 })
      .expect(422);
    expect(min.body.code).toBe('CANJE_MINIMO');
    const much = await http()
      .post('/api/loyalty/redeem')
      .set(bearer(cajero))
      .send({ code: k, points: 46 })
      .expect(422);
    expect(much.body.code).toBe('PUNTOS_INSUFICIENTES');
    // Un canje fallido no gasta el código.
    const ok = await http()
      .post('/api/loyalty/redeem')
      .set(bearer(cajero))
      .send({ code: k, points: 30 })
      .expect(200);
    expect(ok.body).toEqual({ points: -30, amountCop: 300, balance: 15 });
    const again = await http()
      .post('/api/loyalty/redeem')
      .set(bearer(cajero))
      .send({ code: k, points: 10 })
      .expect(404);
    expect(again.body.code).toBe('CODIGO_INVALIDO');

    const me = await http()
      .get(`${base()}/yo`)
      .set('X-Cliente', c.token)
      .expect(200);
    expect(me.body).toMatchObject({
      balance: 15,
      valueCop: 150,
      nextExpiry: { points: 15 },
    });
    expect(me.body.entries.map((e: { kind: string }) => e.kind)).toEqual([
      'CANJE',
      'ACUMULA',
    ]);
  });

  it('dos canjes a la vez con dos códigos no gastan los mismos puntos', async () => {
    const c = await customer();
    const k0 = await newCode(c.token);
    await http()
      .post('/api/loyalty/earn')
      .set(bearer(cajero))
      .send({ code: k0, amountCop: 20_000 })
      .expect(200);
    const [a, b] = [await newCode(c.token), await newCode(c.token)];
    const res = await Promise.all(
      [a, b].map((k) =>
        http()
          .post('/api/loyalty/redeem')
          .set(bearer(cajero))
          .send({ code: k, points: 15 }),
      ),
    );
    expect(res.map((r) => r.status).sort()).toEqual([200, 422]);
  });

  it('otro restaurante no ve los códigos ni los clientes de este', async () => {
    const c = await customer();
    const k = await newCode(c.token);
    const other = await createTenant('Otro');
    const otherCajero = (await login(app, other.cajero)).token;
    await http()
      .get(`/api/loyalty/codes/${k}`)
      .set(bearer(otherCajero))
      .expect(404);
    const list = await http()
      .get('/api/loyalty/customers')
      .set(bearer(otherCajero))
      .expect(200);
    expect(list.body.customers).toEqual([]);
    const mine = await http()
      .get(`/api/loyalty/customers?q=${c.phone.slice(-4)}`)
      .set(bearer(cajero))
      .expect(200);
    expect(mine.body.customers).toEqual([
      expect.objectContaining({
        phone: c.phone,
        address: 'Calle 1 # 2-3',
        balance: 0,
      }),
    ]);
  });
});
