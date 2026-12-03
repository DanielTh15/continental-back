import type { INestApplication } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { diningTables, reservations, tenants } from '../src/core/db/schema';
import { newId } from '../src/core/ids';
import {
  bogotaParts,
  slotTimes,
} from '../src/modules/reservations/reservations';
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

/** Una fecha (hora de Colombia) dentro de `days` días. */
const inDays = (days: number) =>
  bogotaParts(new Date(Date.now() + days * 86_400_000)).date;

describe('Reservas (experimental): el cliente reserva, el personal atiende', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let code: string;
  let admin: string;
  let mesero: string;
  let cocina: string;
  let small: string;
  let big: string;
  const http = () => request(app.getHttpServer());
  const base = () => `/api/public/carta/${code}/reservas`;

  const ajustes = {
    enabled: true,
    minAdvanceMin: 60,
    durationMin: 120,
    maxDays: 30,
    openTime: '12:00',
    closeTime: '21:00',
    days: '0123456',
    slotMin: 30,
    maxParty: 10,
    arriveBeforeMin: 15,
  };
  const save = (body: Record<string, unknown>) =>
    http().put('/api/reservations/settings').set(bearer(admin)).send(body);
  const reservar = (extra: Record<string, unknown> = {}) =>
    http()
      .post(base())
      .send({
        key: randomUUID(),
        date: inDays(2),
        time: '19:00',
        people: 2,
        customerName: 'Laura Pérez',
        phone: '300 111 2233',
        ...extra,
      });

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('RES');
    m = await createMenu(t);
    code = `res-${newId().slice(-12)}`;
    const { db, pool } = ownerDb();
    try {
      await db
        .update(tenants)
        .set({ publicCode: code })
        .where(eq(tenants.id, t.tenantId));
      // Solo dos mesas: una de 2 y una de 6.
      await db
        .update(diningTables)
        .set({ isActive: false })
        .where(eq(diningTables.tenantId, t.tenantId));
      small = newId();
      big = newId();
      await db.insert(diningTables).values([
        {
          id: small,
          tenantId: t.tenantId,
          branchId: t.branchId,
          zoneId: m.zoneId,
          label: 'R2',
          seats: 2,
        },
        {
          id: big,
          tenantId: t.tenantId,
          branchId: t.branchId,
          zoneId: m.zoneId,
          label: 'R6',
          seats: 6,
        },
      ]);
    } finally {
      await pool.end();
    }
    admin = (await login(app, t.admin)).token;
    mesero = (await login(app, t.mesero)).token;
    cocina = (await login(app, t.cocina)).token;
  });
  afterAll(() => app.close());

  it('las horas van de la primera a la última cada tantos minutos', () => {
    expect(slotTimes('12:00', '13:00', 30)).toEqual([
      '12:00',
      '12:30',
      '13:00',
    ]);
  });

  it('apagado (así viene): no se reserva; solo el administrador lo configura', async () => {
    const info = await http().get(base()).expect(200);
    expect(info.body.enabled).toBe(false);
    await reservar().expect(403);
    await http()
      .put('/api/reservations/settings')
      .set(bearer(mesero))
      .send(ajustes)
      .expect(403);
    await save({ ...ajustes, closeTime: '11:00' }).expect(400);
    const res = await save(ajustes).expect(200);
    expect(res.body).toMatchObject({ enabled: true, arriveBeforeMin: 15 });
  });

  it('muestra las horas del día con mesas libres y la mesa más pequeña que alcanza', async () => {
    await save(ajustes).expect(200);
    const h = await http()
      .get(base() + '/horarios')
      .query({ fecha: inDays(3), personas: 2 })
      .expect(200);
    expect(h.body.closedReason).toBeNull();
    expect(h.body.slots[0]).toEqual({ time: '12:00', tables: 2 });
    const mesas = await http()
      .get(base() + '/mesas')
      .query({ fecha: inDays(3), hora: '20:00', personas: 4 })
      .expect(200);
    expect(mesas.body.tables.map((x: { label: string }) => x.label)).toEqual([
      'R6',
    ]);
  });

  it('reserva con nombre, celular, personas y hora; reintentar no duplica; la mesa queda ocupada', async () => {
    await save(ajustes).expect(200);
    const key = randomUUID();
    const a = await reservar({ key, date: inDays(4) }).expect(201);
    expect(a.body).toMatchObject({
      status: 'PENDIENTE',
      table: 'R2',
      people: 2,
      time: '19:00',
      date: inDays(4),
      customerName: 'Laura Pérez',
    });
    // Debe llegar 15 minutos antes.
    expect(Date.parse(a.body.startsAt) - Date.parse(a.body.arriveBy)).toBe(
      15 * 60_000,
    );
    const b = await reservar({ key, date: inDays(4) }).expect(201);
    expect(b.body.id).toBe(a.body.id);
    // A las 20:00 (se cruza con 19:00–21:00) la R2 ya no está; queda la R6.
    const mesas = await http()
      .get(base() + '/mesas')
      .query({ fecha: inDays(4), hora: '20:00', personas: 2 })
      .expect(200);
    expect(mesas.body.tables.map((x: { label: string }) => x.label)).toEqual([
      'R6',
    ]);
    // Pedir la R2 a esa hora: ya no está libre.
    const otra = await reservar({
      date: inDays(4),
      time: '20:00',
      tableId: small,
      phone: '3109998877',
    }).expect(409);
    expect(otra.body.code).toBe('SIN_MESA');
  });

  it('reglas: anticipación, días cerrados, demasiadas personas, horas fuera del horario', async () => {
    await save({ ...ajustes, days: '' }).expect(200);
    const cerrado = await http()
      .get(base() + '/horarios')
      .query({ fecha: inDays(2), personas: 2 })
      .expect(200);
    expect(cerrado.body.closedReason).toMatch(/no recibimos reservas/);
    await save({ ...ajustes, minAdvanceMin: 7 * 1440 }).expect(200);
    const pronto = await reservar({ phone: '3000000001' }).expect(422);
    expect(pronto.body.message).toMatch(/anticipación/);
    await save(ajustes).expect(200);
    await reservar({ people: 11, phone: '3000000002' }).expect(422);
    await reservar({ time: '23:00', phone: '3000000003' }).expect(422);
    await reservar({ time: '19:10', phone: '3000000004' }).expect(422);
    await reservar({ date: inDays(60), phone: '3000000005' }).expect(422);
    await reservar({ customerName: '', phone: '3000000006' }).expect(400);
  });

  it('el personal la ve en el día, la confirma y marca que llegó; la cocina no entra', async () => {
    await save(ajustes).expect(200);
    const r = await reservar({ date: inDays(5), phone: '3001231234' }).expect(
      201,
    );
    await http()
      .get('/api/reservations')
      .query({ fecha: inDays(5) })
      .set(bearer(cocina))
      .expect(403);
    const list = await http()
      .get('/api/reservations')
      .query({ fecha: inDays(5) })
      .set(bearer(mesero))
      .expect(200);
    expect(list.body.reservations.map((x: { id: string }) => x.id)).toContain(
      r.body.id,
    );
    const ok = await http()
      .post(`/api/reservations/${r.body.id}/confirm`)
      .set(bearer(mesero))
      .expect(200);
    expect(ok.body.status).toBe('CONFIRMADA');
    const came = await http()
      .post(`/api/reservations/${r.body.id}/arrived`)
      .set(bearer(mesero))
      .expect(200);
    expect(came.body.status).toBe('LLEGO');
    await http()
      .post(`/api/reservations/${r.body.id}/cancel`)
      .set(bearer(mesero))
      .expect(409);
    // Cancelar otra libera la mesa.
    const c = await reservar({ date: inDays(6), phone: '3001231235' }).expect(
      201,
    );
    await http()
      .post(`/api/reservations/${c.body.id}/cancel`)
      .set(bearer(admin))
      .expect(200);
    const mesas = await http()
      .get(base() + '/mesas')
      .query({ fecha: inDays(6), hora: '19:00', personas: 2 })
      .expect(200);
    expect(mesas.body.tables.map((x: { label: string }) => x.label)).toContain(
      'R2',
    );
  });

  it('si no llega 15 minutos antes, la reserva se libera y la mesa queda disponible', async () => {
    await save(ajustes).expect(200);
    const r = await reservar({ date: inDays(7), phone: '3001231236' }).expect(
      201,
    );
    // Se mueve la reserva para que empiece en 10 minutos (ya pasó el límite de 15 antes).
    const { db, pool } = ownerDb();
    try {
      await db
        .update(reservations)
        .set({
          startsAt: sql`now() + interval '10 minutes'`,
          endsAt: sql`now() + interval '130 minutes'`,
        })
        .where(eq(reservations.id, r.body.id));
    } finally {
      await pool.end();
    }
    const st = await http().get(`${base()}/${r.body.id}`).expect(200);
    expect(st.body.status).toBe('LIBERADA');
    const late = await http()
      .post(`/api/reservations/${r.body.id}/arrived`)
      .set(bearer(mesero))
      .expect(409);
    expect(late.body.message).toMatch(/liberó/);
    await http()
      .post(`/api/reservations/${r.body.id}/no-show`)
      .set(bearer(mesero))
      .expect(200);
  });

  it('un celular no deja más de 3 reservas pendientes', async () => {
    await save(ajustes).expect(200);
    for (let i = 0; i < 3; i++)
      await reservar({ date: inDays(8 + i), phone: '3155555555' }).expect(201);
    await reservar({ date: inDays(12), phone: '3155555555' }).expect(429);
  });
});
