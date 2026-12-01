import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { diningTables } from '../src/core/db/schema';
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

describe('Fase 5 · inventario y recetas', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let admin: string;
  let mesero: string;
  let cocina: string;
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
        label: `I-${id.slice(-6)}`,
      });
      return id;
    } finally {
      await pool.end();
    }
  }
  const stock = async (id: string) => {
    const v = await http().get('/api/inventory').set(bearer(admin)).expect(200);
    return v.body.ingredients.find((i: { id: string }) => i.id === id);
  };
  const sell = async (qty: number) =>
    (
      await http()
        .post('/api/orders')
        .set(bearer(mesero))
        .set(key())
        .send({
          type: 'MESA',
          tableId: await freshTable(),
          lines: [{ variantId: m.variantId, qty }],
        })
        .expect(201)
    ).body;

  let pan: string;
  let salchicha: string;

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Inventario');
    m = await createMenu(t);
    admin = (await login(app, t.admin)).token;
    mesero = (await login(app, t.mesero)).token;
    cocina = (await login(app, t.cocina)).token;
  });
  afterAll(() => app.close());

  it('crea insumos, compra con costo promedio y arma la receta con costo y margen', async () => {
    pan = (
      await http()
        .post('/api/inventory/ingredients')
        .set(bearer(admin))
        .send({ name: 'Pan perro', unit: 'und', minQty: 10 })
        .expect(201)
    ).body.id;
    salchicha = (
      await http()
        .post('/api/inventory/ingredients')
        .set(bearer(admin))
        .send({ name: 'Salchicha', unit: 'g', minQty: 500 })
        .expect(201)
    ).body.id;
    await http()
      .post('/api/inventory/ingredients')
      .set(bearer(admin))
      .send({ name: 'pan PERRO', unit: 'und', minQty: 0 })
      .expect(409);
    // 50 panes a 400 = 20.000; luego 50 a 600 = 30.000 → promedio 500 por pan.
    await http()
      .post('/api/inventory/purchases')
      .set(bearer(admin))
      .send({ ingredientId: pan, qty: 50, totalCop: 20_000 })
      .expect(201);
    const p2 = await http()
      .post('/api/inventory/purchases')
      .set(bearer(admin))
      .send({ ingredientId: pan, qty: 50, totalCop: 30_000 })
      .expect(201);
    expect(p2.body).toMatchObject({
      stockQty: 100,
      unitCostMilli: 500_000,
      valueCop: 50_000,
    });
    await http()
      .post('/api/inventory/purchases')
      .set(bearer(admin))
      .send({ ingredientId: salchicha, qty: 2_000, totalCop: 25_000 })
      .expect(201);
    const r = await http()
      .put(`/api/inventory/recipes/${m.variantId}`)
      .set(bearer(admin))
      .send({
        items: [
          { ingredientId: pan, qty: 1 },
          { ingredientId: salchicha, qty: 80 },
        ],
      })
      .expect(200);
    // 500 + 80 × 12,5 = 1.500 de costo sobre 3.700 → margen 59,46 %.
    expect(r.body).toMatchObject({
      costCop: 1_500,
      priceCop: 3_700,
      marginBp: 5946,
    });
    await http()
      .put(`/api/inventory/recipes/${m.variantId}`)
      .set(bearer(mesero))
      .send({ items: [] })
      .expect(403);
  });

  it('vender descuenta; anular antes de preparar devuelve exacto; después no', async () => {
    const o1 = await sell(10);
    expect((await stock(pan)).stockQty).toBe(90);
    expect((await stock(salchicha)).stockQty).toBe(2_000 - 800);

    const o2 = await sell(1);
    await http()
      .post(`/api/orders/${o2.id}/lines/${o2.lines[0].id}/void`)
      .set(bearer(mesero))
      .send({ reason: 'se equivocó' })
      .expect(200);
    expect((await stock(pan)).stockQty).toBe(90);

    const o3 = await sell(1);
    await http()
      .post(`/api/kitchen/lines/${o3.lines[0].id}/status`)
      .set(bearer(cocina))
      .send({ status: 'PREPARANDO' })
      .expect((res) => expect(res.status).toBeLessThan(300));
    await http()
      .post(`/api/orders/${o3.id}/lines/${o3.lines[0].id}/void`)
      .set(bearer(mesero))
      .send({ reason: 'el cliente se fue' })
      .expect(200);
    expect((await stock(pan)).stockQty).toBe(89);
    expect(o1.lines[0].qty).toBe(10);

    // El stock es la suma del libro, y el libro no se edita.
    const { db, pool } = ownerDb();
    try {
      const res = (await db.execute(
        sql`select sum(qty)::int as s from pos.inventory_moves where ingredient_id = ${pan}`,
      )) as unknown as { rows: { s: number }[] };
      const s = res.rows[0];
      expect(s!.s).toBe(89);
      await expect(
        db.execute(
          sql`update pos.inventory_moves set qty = 1 where ingredient_id = ${pan}`,
        ),
      ).rejects.toThrow();
      await expect(
        db.execute(
          sql`delete from pos.inventory_moves where ingredient_id = ${pan}`,
        ),
      ).rejects.toThrow();
    } finally {
      await pool.end();
    }
  });

  it('merma, conteo con varianza y movimientos del libro', async () => {
    await http()
      .post('/api/inventory/waste')
      .set(bearer(admin))
      .send({ ingredientId: pan, qty: 4, reason: 'se mojaron' })
      .expect(201);
    expect((await stock(pan)).stockQty).toBe(85);
    const c = await http()
      .post('/api/inventory/counts')
      .set(bearer(admin))
      .send({ items: [{ ingredientId: pan, countedQty: 80 }] })
      .expect(200);
    expect(c.body.variance).toEqual([
      expect.objectContaining({
        expectedQty: 85,
        countedQty: 80,
        diffQty: -5,
        diffCop: -2_500,
      }),
    ]);
    expect((await stock(pan)).stockQty).toBe(80);
    const moves = await http()
      .get(`/api/inventory/moves?ingredientId=${pan}`)
      .set(bearer(admin))
      .expect(200);
    expect(moves.body.moves.map((x: { kind: string }) => x.kind)).toEqual(
      expect.arrayContaining(['COMPRA', 'VENTA', 'REVERSA', 'MERMA', 'AJUSTE']),
    );
  });

  it('bajo el mínimo avisa; un plato sin receta aparece en «vendidos sin receta»', async () => {
    await http()
      .post('/api/inventory/waste')
      .set(bearer(admin))
      .send({ ingredientId: pan, qty: 75, reason: 'vencidos' })
      .expect(201);
    expect((await stock(pan)).low).toBe(true);
    await http()
      .put(`/api/inventory/recipes/${m.variantId}`)
      .set(bearer(admin))
      .send({ items: [] })
      .expect(200);
    await sell(2);
    const v = await http().get('/api/inventory').set(bearer(admin)).expect(200);
    expect(v.body.soldWithoutRecipe).toEqual([
      expect.objectContaining({ variantId: m.variantId }),
    ]);
  });

  it('con «descontar al pagar» la venta descuenta cuando se cobra completo', async () => {
    const s = await http().get('/api/settings').set(bearer(admin)).expect(200);
    await http()
      .put('/api/settings')
      .set(bearer(admin))
      .send({ ...s.body, depleteOn: 'PAYMENT' })
      .expect(200);
    await http()
      .put(`/api/inventory/recipes/${m.variantId}`)
      .set(bearer(admin))
      .send({ items: [{ ingredientId: pan, qty: 1 }] })
      .expect(200);
    const before = (await stock(pan)).stockQty;
    const o = await sell(2);
    expect((await stock(pan)).stockQty).toBe(before);
    const cajero = (await login(app, t.cajero)).token;
    await http()
      .post('/api/cash/shift/open')
      .set(bearer(cajero))
      .send({ openingFloatCop: 100_000 })
      .expect((res) => expect([201, 409]).toContain(res.status));
    await http()
      .post(`/api/cash/orders/${o.id}/pay`)
      .set(bearer(cajero))
      .set(key())
      .send({
        payments: [
          {
            methodId: m.cashId,
            amountCop: o.totalCop,
            tipCop: 0,
            tenderedCop: o.totalCop,
            reference: null,
          },
        ],
      })
      .expect((res) => expect(res.status).toBeLessThan(300));
    expect((await stock(pan)).stockQty).toBe(before - 2);
  });
});
