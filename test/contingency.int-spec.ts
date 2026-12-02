import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  bearer,
  createMenu,
  createTenant,
  createTestApp,
  login,
  type TestMenu,
  type TestTenant,
} from './app';

/**
 * Modo contingencia: el administrador digita un día que se llevó en papel. Borrador → revisar
 * (ensayo, no guarda) → cargar. Queda en ventas, caja (turno cerrado con su conteo), gastos e
 * inventario con la hora del papel, y no se puede cargar dos veces.
 */
describe('Modo contingencia · jornada en papel', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let admin: string;
  let cajero: string;
  let pan: string;
  const http = () => request(app.getHttpServer());

  // Ayer en Colombia, de 10:00 a 22:00.
  const ayer = new Date(Date.now() - 5 * 3_600_000 - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const h = (hhmm: string) => `${ayer}T${hhmm}:00-05:00`;

  const jornada = () => ({
    day: ayer,
    openedAt: h('10:00'),
    closedAt: h('22:00'),
    openingFloatCop: 50_000,
    countedCashCop: 54_000,
    notes: 'Se fue la luz',
    data: {
      sales: [
        {
          paperRef: 'P-1',
          paperAt: h('12:30'),
          type: 'MESA',
          tableId: m.tableId,
          lines: [{ variantId: m.variantId, qty: 2 }],
          methodId: m.cashId,
        },
        {
          paperRef: 'P-2',
          paperAt: h('13:10'),
          type: 'LLEVAR',
          customerName: 'Ana',
          lines: [{ variantId: m.variantId, qty: 1 }],
          methodId: m.cashId,
          tipCop: 300,
        },
      ],
      incomes: [
        {
          at: h('15:00'),
          amountCop: 10_000,
          reason: 'Cambio que trajo el dueño',
        },
      ],
      expenses: [
        {
          at: h('16:00'),
          category: 'Insumos',
          description: 'Hielo',
          amountCop: 17_500,
          paidFrom: 'CAJA',
        },
        {
          at: h('17:00'),
          category: 'Servicios',
          description: 'Gas',
          amountCop: 40_000,
          paidFrom: 'OTRO',
        },
      ],
      inventory: [
        {
          at: h('09:00'),
          kind: 'COMPRA',
          ingredientId: pan,
          qty: 20,
          totalCop: 10_000,
        },
      ],
    },
  });

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Contingencia');
    m = await createMenu(t);
    admin = (await login(app, t.admin)).token;
    cajero = (await login(app, t.cajero)).token;
    pan = (
      await http()
        .post('/api/inventory/ingredients')
        .set(bearer(admin))
        .send({ name: 'Pan perro', unit: 'und', minQty: 0 })
        .expect(201)
    ).body.id;
    await http()
      .put(`/api/inventory/recipes/${m.variantId}`)
      .set(bearer(admin))
      .send({ items: [{ ingredientId: pan, qty: 1 }] })
      .expect(200);
  });
  afterAll(() => app.close());

  it('solo el administrador entra', async () => {
    await http().get('/api/contingency/days').set(bearer(cajero)).expect(403);
  });

  it('borrador → revisar → corregir → cargar; entra a ventas, caja, gastos e inventario', async () => {
    const created = await http()
      .post('/api/contingency/days')
      .set(bearer(admin))
      .send(jornada())
      .expect(201);
    const id = created.body.id as string;
    expect(created.body).toMatchObject({ number: 1, status: 'BORRADOR' });

    // La compra de las 09:00 es antes de abrir la caja: la revisión lo dice.
    const bad = await http()
      .post(`/api/contingency/days/${id}/preview`)
      .set(bearer(admin))
      .expect(422);
    expect(bad.body.code).toBe('HORA_FUERA_DE_JORNADA');
    expect(bad.body.message).toContain('Inventario 1');

    const fixed = jornada();
    fixed.data.inventory[0]!.at = h('10:30');
    await http()
      .put(`/api/contingency/days/${id}`)
      .set(bearer(admin))
      .send(fixed)
      .expect(200);

    // Ensayo: 3 perros × 3.700 = 11.100 en efectivo (+300 de propina).
    // Esperado: 50.000 + 11.400 + 10.000 − 17.500 = 53.900; contado 54.000 → sobran 100.
    const expected = {
      salesCount: 2,
      salesCop: 11_100,
      tipsCop: 300,
      cashSalesCop: 11_400,
      incomesCop: 10_000,
      expensesCop: 57_500,
      expensesFromCashCop: 17_500,
      inventoryMoves: 1,
      expectedCashCop: 53_900,
      countedCashCop: 54_000,
      differenceCop: 100,
    };
    const pre = await http()
      .post(`/api/contingency/days/${id}/preview`)
      .set(bearer(admin))
      .expect(200);
    expect(pre.body).toMatchObject(expected);
    // El ensayo no dejó nada.
    const still = await http()
      .get(`/api/contingency/days/${id}`)
      .set(bearer(admin))
      .expect(200);
    expect(still.body.status).toBe('BORRADOR');

    const loaded = await http()
      .post(`/api/contingency/days/${id}/load`)
      .set(bearer(admin))
      .expect(200);
    expect(loaded.body).toMatchObject(expected);

    // No se carga dos veces ni se edita después.
    await http()
      .post(`/api/contingency/days/${id}/load`)
      .set(bearer(admin))
      .expect(409);
    await http()
      .put(`/api/contingency/days/${id}`)
      .set(bearer(admin))
      .send(fixed)
      .expect(409);

    // Ventas, gastos y costo del día de ayer en el resumen del negocio.
    const s = await http()
      .get(`/api/reports/summary?from=${ayer}&to=${ayer}`)
      .set(bearer(admin))
      .expect(200);
    expect(s.body).toMatchObject({
      salesCop: 11_100,
      ordersCount: 2,
      expensesCop: 57_500,
    });

    // El turno de la jornada quedó cerrado con su diferencia, y no hay caja abierta.
    const shifts = await http()
      .get('/api/cash-admin/shifts')
      .set(bearer(admin))
      .expect(200);
    expect(shifts.body.shifts[0]).toMatchObject({
      status: 'CLOSED',
      expectedCashCop: 53_900,
      countedCashCop: 54_000,
      differenceCop: 100,
    });
    const cur = await http()
      .get('/api/cash/shift')
      .set(bearer(cajero))
      .expect(200);
    expect(cur.body.shift).toBeNull();

    // Inventario: entraron 20 panes y salieron 3 por receta.
    const inv = await http()
      .get('/api/inventory')
      .set(bearer(admin))
      .expect(200);
    const p = inv.body.ingredients.find((i: { id: string }) => i.id === pan);
    expect(p.stockQty).toBe(17);

    const list = await http()
      .get('/api/contingency/days')
      .set(bearer(admin))
      .expect(200);
    expect(list.body.days[0]).toMatchObject({
      status: 'CARGADA',
      salesCount: 2,
    });
  });

  it('una hoja repetida o sin conteo de cierre no se carga', async () => {
    const j = jornada();
    j.data.inventory = [];
    j.data.sales[1]!.paperRef = 'p-1';
    const a = await http()
      .post('/api/contingency/days')
      .set(bearer(admin))
      .send({ ...j, countedCashCop: null })
      .expect(201);
    const r1 = await http()
      .post(`/api/contingency/days/${a.body.id}/preview`)
      .set(bearer(admin))
      .expect(422);
    expect(r1.body.code).toBe('FALTA_CONTEO');
    await http()
      .put(`/api/contingency/days/${a.body.id}`)
      .set(bearer(admin))
      .send(j)
      .expect(200);
    const r2 = await http()
      .post(`/api/contingency/days/${a.body.id}/preview`)
      .set(bearer(admin))
      .expect(422);
    expect(r2.body.code).toBe('HOJA_REPETIDA');
    // P-1 ya se cargó en la jornada anterior.
    j.data.sales = [j.data.sales[0]!];
    await http()
      .put(`/api/contingency/days/${a.body.id}`)
      .set(bearer(admin))
      .send(j)
      .expect(200);
    const r3 = await http()
      .post(`/api/contingency/days/${a.body.id}/load`)
      .set(bearer(admin))
      .expect(409);
    expect(r3.body.message).toContain('Pedido hoja P-1');
    await http()
      .delete(`/api/contingency/days/${a.body.id}`)
      .set(bearer(admin))
      .expect(200);
    await http()
      .get(`/api/contingency/days/${a.body.id}`)
      .set(bearer(admin))
      .expect(404);
  });
});
