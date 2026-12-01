import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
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

describe('Fase 6 · gastos, nómina, resumen y comandas de papel', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let admin: string;
  let cajero: string;
  let mesero: string;
  let cocina: string;
  const http = () => request(app.getHttpServer());
  const key = () => ({ 'Idempotency-Key': randomUUID() });
  const movements = async () =>
    (await http().get('/api/cash/movements').set(bearer(cajero)).expect(200))
      .body.movements as {
      direction: string;
      amountCop: number;
      reason: string;
    }[];

  async function freshTable(): Promise<string> {
    const { db, pool } = ownerDb();
    try {
      const id = newId();
      await db.insert(diningTables).values({
        id,
        tenantId: t.tenantId,
        branchId: t.branchId,
        zoneId: m.zoneId,
        label: `B-${id.slice(-6)}`,
      });
      return id;
    } finally {
      await pool.end();
    }
  }

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Backoffice');
    m = await createMenu(t);
    admin = (await login(app, t.admin)).token;
    cajero = (await login(app, t.cajero)).token;
    mesero = (await login(app, t.mesero)).token;
    cocina = (await login(app, t.cocina)).token;
    await http()
      .post('/api/cash/shift/open')
      .set(bearer(cajero))
      .send({ openingFloatCop: 100_000 })
      .expect(201);
  });
  afterAll(() => app.close());

  it('un gasto de la caja sale del turno; anularlo lo devuelve; el mesero no registra gastos', async () => {
    const g = await http()
      .post('/api/expenses')
      .set(bearer(cajero))
      .send({
        category: 'Insumos',
        description: 'Hielo',
        amountCop: 8_000,
        paidFrom: 'CAJA',
      })
      .expect(201);
    await http()
      .post('/api/expenses')
      .set(bearer(cajero))
      .send({
        category: 'Servicios',
        description: 'Internet',
        amountCop: 90_000,
        paidFrom: 'OTRO',
      })
      .expect(201);
    await http()
      .post('/api/expenses')
      .set(bearer(mesero))
      .send({
        category: 'Otros',
        description: 'Nada',
        amountCop: 1,
        paidFrom: 'OTRO',
      })
      .expect(403);
    let mv = await movements();
    expect(
      mv.filter((x) => x.direction === 'OUT').map((x) => x.amountCop),
    ).toEqual([8_000]);
    await http()
      .post(`/api/expenses/${g.body.id}/void`)
      .set(bearer(cajero))
      .send({ reason: 'error' })
      .expect(403);
    await http()
      .post(`/api/expenses/${g.body.id}/void`)
      .set(bearer(admin))
      .send({ reason: 'se devolvió el hielo' })
      .expect(201);
    mv = await movements();
    expect(mv.some((x) => x.direction === 'IN' && x.amountCop === 8_000)).toBe(
      true,
    );
    const list = await http()
      .get('/api/expenses')
      .set(bearer(admin))
      .expect(200);
    expect(list.body.expenses).toHaveLength(2);
  });

  it('nómina: adelanto de la caja, pago con descuento de la deuda y saldo al día', async () => {
    let r = await http()
      .post('/api/payroll/employees')
      .set(bearer(admin))
      .send({ name: 'Rosa', position: 'Cocina', dailyPayCop: 60_000 })
      .expect(201);
    const rosa = r.body.employees.find(
      (e: { name: string }) => e.name === 'Rosa',
    );
    r = await http()
      .post('/api/payroll/advance')
      .set(bearer(admin))
      .send({ employeeId: rosa.id, amountCop: 50_000, paidFrom: 'CAJA' })
      .expect(201);
    expect(r.body.employees[0].debtCop).toBe(50_000);
    await http()
      .post('/api/payroll/pay')
      .set(bearer(admin))
      .send({
        employeeId: rosa.id,
        days: 1,
        deductCop: 70_000,
        paidFrom: 'CAJA',
      })
      .expect(422);
    r = await http()
      .post('/api/payroll/pay')
      .set(bearer(admin))
      .send({
        employeeId: rosa.id,
        days: 3,
        bonusCop: 10_000,
        deductCop: 30_000,
        paidFrom: 'CAJA',
      })
      .expect(201);
    expect(r.body.employees[0]).toMatchObject({ debtCop: 20_000 });
    const mv = await movements();
    expect(
      mv
        .filter((x) => x.direction === 'OUT')
        .map((x) => x.amountCop)
        .sort(),
    ).toEqual([160_000, 50_000, 8_000].sort());
    const entries = await http()
      .get('/api/payroll/entries')
      .set(bearer(admin))
      .expect(200);
    expect(
      entries.body.entries.map((e: { kind: string }) => e.kind).sort(),
    ).toEqual(['ADELANTO', 'DESCUENTO', 'PAGO']);
    await http().get('/api/payroll/employees').set(bearer(cajero)).expect(403);
  });

  it('comanda de papel: no pasa por cocina, no se repite la hoja y se cobra en el turno', async () => {
    const paperAt = new Date(Date.now() - 3_600_000).toISOString();
    const body = {
      paperRef: 'A-001',
      paperAt,
      type: 'MESA',
      tableId: await freshTable(),
      lines: [{ variantId: m.variantId, qty: 3 }],
    };
    const o = await http()
      .post('/api/cash/paper-orders')
      .set(bearer(cajero))
      .send(body)
      .expect(201);
    expect(o.body).toMatchObject({ totalCop: 11_100, status: 'OPEN' });
    expect(o.body.lines[0].status).toBe('ENTREGADO');
    await http()
      .post('/api/cash/paper-orders')
      .set(bearer(cajero))
      .send(body)
      .expect(409)
      .expect((res) => expect(res.body.code).toBe('HOJA_REPETIDA'));
    await http()
      .post('/api/cash/paper-orders')
      .set(bearer(mesero))
      .send({ ...body, paperRef: 'A-002' })
      .expect(403);
    const board = await http()
      .get('/api/kitchen')
      .set(bearer(cocina))
      .expect(200);
    expect(JSON.stringify(board.body)).not.toContain(o.body.id);
    await http()
      .post(`/api/cash/orders/${o.body.id}/pay`)
      .set(bearer(cajero))
      .set(key())
      .send({
        payments: [
          {
            methodId: m.cashId,
            amountCop: 11_100,
            tipCop: 0,
            tenderedCop: 20_000,
            reference: null,
          },
        ],
      })
      .expect((res) => expect(res.status).toBeLessThan(300));
  });

  it('resumen del día: ventas, gastos, nómina, ganancia y alertas', async () => {
    const s = await http()
      .get('/api/reports/summary')
      .set(bearer(admin))
      .expect(200);
    expect(s.body).toMatchObject({
      salesCop: 11_100,
      ordersCount: 1,
      avgTicketCop: 11_100,
      expensesCop: 90_000,
      payrollCop: 160_000,
    });
    expect(s.body.byMethod).toEqual([{ name: 'Efectivo', amountCop: 11_100 }]);
    expect(s.body.profitCop).toBe(
      11_100 - s.body.costOfSalesCop - 90_000 - 160_000 - s.body.feesCop,
    );
    expect(s.body.topProducts[0]).toMatchObject({ qty: 3 });
    expect(s.body.alerts.join(' ')).toMatch(/recetas/);
    await http().get('/api/reports/summary').set(bearer(cajero)).expect(403);
    await http()
      .get('/api/reports/summary?from=2026-12-02&to=2026-12-01')
      .set(bearer(admin))
      .expect(422);
  });
});
