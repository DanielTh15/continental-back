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

describe('Códigos de descuento y promociones (experimental)', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let code: string;
  let admin: string;
  let cajero: string;
  let mesero: string;
  const http = () => request(app.getHttpServer());

  /** Pedido para llevar desde la carta: 2 × (3.700 + 2.000) = 11.400. */
  const pedir = (extra: Record<string, unknown> = {}) =>
    http()
      .post(`/api/public/carta/${code}/pedidos`)
      .send({
        key: randomUUID(),
        customerName: 'Christian',
        lines: [
          { variantId: m.variantId, qty: 2, modifierIds: [m.modifierId] },
        ],
        ...extra,
      });
  const codes = async () =>
    (await http().get('/api/discount-codes').set(bearer(admin)).expect(200))
      .body.codes as {
      code: string;
      usedCount: number;
      state: string;
      id: string;
    }[];

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('DSC');
    m = await createMenu(t);
    code = `dsc-${newId().slice(-12)}`;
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
    await http()
      .put('/api/qr/settings')
      .set(bearer(admin))
      .send({ enabled: true, ttlMin: 20, maxPending: 15 })
      .expect(200);
  });
  afterAll(() => app.close());

  it('solo el administrador crea códigos; el código se guarda en mayúsculas y no se repite', async () => {
    const body = { code: 'christian', percent: 10, maxUses: 2 };
    await http()
      .post('/api/discount-codes')
      .set(bearer(cajero))
      .send(body)
      .expect(403);
    const res = await http()
      .post('/api/discount-codes')
      .set(bearer(admin))
      .send(body)
      .expect(201);
    expect(res.body).toMatchObject({
      code: 'CHRISTIAN',
      percent: 10,
      maxUses: 2,
      usedCount: 0,
      state: 'ACTIVO',
    });
    await http()
      .post('/api/discount-codes')
      .set(bearer(admin))
      .send({ ...body, code: 'Christian ' })
      .expect(409);
    await http()
      .post('/api/discount-codes')
      .set(bearer(admin))
      .send({ ...body, percent: 0 })
      .expect(400);
  });

  it('la carta revisa el código sin gastar cupo', async () => {
    const ok = await http()
      .get(`/api/public/carta/${code}/descuentos/christian`)
      .expect(200);
    expect(ok.body).toEqual({ code: 'CHRISTIAN', percent: 10 });
    const bad = await http()
      .get(`/api/public/carta/${code}/descuentos/NOEXISTE`)
      .expect(422);
    expect(bad.body.code).toBe('CODIGO_NO_VALIDO');
    expect((await codes())[0]!.usedCount).toBe(0);
  });

  it('cada pedido gasta un cupo; al aprobarlo el descuento pasa al pedido; sin cupos se desactiva', async () => {
    const a = await pedir({ discountCode: 'christian' }).expect(201);
    expect(a.body.discount).toEqual({
      code: 'CHRISTIAN',
      percent: 10,
      amountCop: 1140,
    });
    expect(a.body.totalCop).toBe(11400);

    const list = await http()
      .get('/api/qr-requests')
      .set(bearer(mesero))
      .expect(200);
    expect(
      list.body.requests.find((r: { id: string }) => r.id === a.body.id)
        .discount,
    ).toMatchObject({ code: 'CHRISTIAN', amountCop: 1140 });

    const order = await http()
      .post(`/api/qr-requests/${a.body.id}/approve`)
      .set(bearer(mesero))
      .expect(200);
    expect(order.body.discountCop).toBe(1140);
    // Aprobar otra vez no repite el descuento.
    const again = await http()
      .post(`/api/qr-requests/${a.body.id}/approve`)
      .set(bearer(mesero))
      .expect(200);
    expect(again.body.discountCop).toBe(1140);

    const b = await pedir({ discountCode: 'CHRISTIAN' }).expect(201);
    expect(b.body.discount.amountCop).toBe(1140);
    expect((await codes())[0]).toMatchObject({
      usedCount: 2,
      state: 'AGOTADO',
    });
    const c = await pedir({ discountCode: 'christian' }).expect(422);
    expect(c.body.code).toBe('CODIGO_NO_VALIDO');
    await http()
      .get(`/api/public/carta/${code}/descuentos/christian`)
      .expect(422);

    // Si el pedido se rechaza, el cupo vuelve.
    await http()
      .post(`/api/qr-requests/${b.body.id}/reject`)
      .set(bearer(mesero))
      .send({ reason: 'Cliente se fue' })
      .expect(200);
    expect((await codes())[0]).toMatchObject({
      usedCount: 1,
      state: 'ACTIVO',
    });
  });

  it('apagado, el código ya no sirve; más cupos lo reviven', async () => {
    const [c] = await codes();
    await http()
      .put(`/api/discount-codes/${c!.id}`)
      .set(bearer(admin))
      .send({ isActive: false })
      .expect(200);
    await pedir({ discountCode: 'christian' }).expect(422);
    await http()
      .put(`/api/discount-codes/${c!.id}`)
      .set(bearer(admin))
      .send({ isActive: true, maxUses: 0 })
      .expect(400);
    const res = await http()
      .put(`/api/discount-codes/${c!.id}`)
      .set(bearer(admin))
      .send({ isActive: true, maxUses: 5 })
      .expect(200);
    expect(res.body).toMatchObject({ state: 'ACTIVO', maxUses: 5 });
  });

  it('promoción con descuento: baja el precio en la carta y en el pedido; los códigos no le aplican', async () => {
    await http()
      .patch(`/api/menu/products/${m.productId}`)
      .set(bearer(admin))
      .send({ promo: { kind: 'DESCUENTO', percent: 20 } })
      .expect(200);
    const carta = await http().get(`/api/public/carta/${code}`).expect(200);
    const p = carta.body.categories
      .flatMap((c: { products: unknown[] }) => c.products)
      .find((x: { id: string }) => x.id === m.productId);
    expect(p.promo).toEqual({ kind: 'DESCUENTO', percent: 20 });
    // 3.700 − 20 % = 2.960 → 3.000 (a la centena).
    expect(p.variants[0]).toMatchObject({
      priceCop: 3000,
      regularPriceCop: 3700,
    });

    const sin = await pedir().expect(201);
    expect(sin.body.totalCop).toBe(2 * (3000 + 2000));
    const con = await pedir({ discountCode: 'christian' }).expect(422);
    expect(con.body.code).toBe('CODIGO_SOLO_PRODUCTOS_NORMALES');

    // 2x1: precio normal, la cocina ve «(2x1)».
    await http()
      .patch(`/api/menu/products/${m.productId}`)
      .set(bearer(admin))
      .send({ promo: { kind: 'DOS_X_UNO' } })
      .expect(200);
    const dos = await pedir().expect(201);
    expect(dos.body.totalCop).toBe(11400);
    expect(dos.body.lines[0].productName).toMatch(/\(2x1\)$/);

    await http()
      .patch(`/api/menu/products/${m.productId}`)
      .set(bearer(admin))
      .send({ promo: { kind: 'DESCUENTO' } })
      .expect(400);
    await http()
      .patch(`/api/menu/products/${m.productId}`)
      .set(bearer(admin))
      .send({ promo: null })
      .expect(200);
    await pedir({ discountCode: 'christian' }).expect(201);
  });
});
