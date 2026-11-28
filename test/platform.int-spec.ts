import type { INestApplication } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import request from 'supertest';
import { auditEvents, supportSessions } from '../src/core/db/schema';
import {
  bearer,
  createPlatformAdmin,
  createTenant,
  createTestApp,
  login,
  type TestTenant,
} from './app';
import { ownerDb } from './helpers';

async function auditActions(tenantId: string): Promise<string[]> {
  const { db, pool } = ownerDb();
  try {
    const rows = await db
      .select({ action: auditEvents.action })
      .from(auditEvents)
      .where(eq(auditEvents.tenantId, tenantId))
      .orderBy(desc(auditEvents.id));
    return rows.map((r) => r.action);
  } finally {
    await pool.end();
  }
}

describe('super administrador: restaurantes, administradores y modo soporte', () => {
  let app: INestApplication;
  let superToken: string;
  let superId: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    const sup = await createPlatformAdmin();
    superId = sup.id;
    superToken = (await login(app, sup)).token;
  });
  afterAll(() => app.close());

  it('crea un restaurante con su administrador; la clave temporal se muestra una vez y obliga a cambiarla', async () => {
    const username = `jefe.${Math.random().toString(36).slice(2, 7)}`;
    const res = await http()
      .post('/api/platform/tenants')
      .set(bearer(superToken))
      .send({
        name: 'Perros de la 30',
        legalName: 'Perros SAS',
        nit: '901234567-1',
        admin: { username, fullName: 'Jefe Perros' },
      })
      .expect(201);
    expect(res.body.admin.temporaryPassword).toMatch(/^\p{L}+-\d{4}-\p{L}+$/u);

    const list = await http()
      .get('/api/platform/tenants')
      .set(bearer(superToken))
      .expect(200);
    const created = list.body.find(
      (x: { id: string }) => x.id === res.body.tenantId,
    );
    expect(created).toMatchObject({
      name: 'Perros de la 30',
      isActive: true,
      activeUsers: 1,
      admins: [{ username, mustChangePassword: true }],
    });

    const s = await login(app, {
      username,
      password: res.body.admin.temporaryPassword,
    });
    expect(s.body.session.user).toMatchObject({
      role: 'ADMIN',
      mustChangePassword: true,
    });
    expect(await auditActions(res.body.tenantId)).toEqual(
      expect.arrayContaining(['RESTAURANTE_CREADO', 'ADMINISTRADOR_CREADO']),
    );
  });

  it('valida en español y no repite usuarios', async () => {
    const bad = await http()
      .post('/api/platform/tenants')
      .set(bearer(superToken))
      .send({ name: 'X', admin: { username: 'Con Espacios', fullName: 'A' } })
      .expect(400);
    expect(JSON.stringify(bad.body.details)).toMatch(
      /al menos 2 letras|3 a 30 letras/,
    );
    const t = await createTenant('Repetido');
    const dup = await http()
      .post('/api/platform/tenants')
      .set(bearer(superToken))
      .send({
        name: 'Otro',
        admin: { username: t.admin.username, fullName: 'Otro Admin' },
      })
      .expect(409);
    expect(dup.body.code).toBe('USUARIO_YA_EXISTE');
  });

  it('agrega otro administrador a un restaurante existente', async () => {
    const t = await createTenant('DosAdmins');
    const res = await http()
      .post(`/api/platform/tenants/${t.tenantId}/admins`)
      .set(bearer(superToken))
      .send({ username: `segundo.${Date.now()}`, fullName: 'Segundo Admin' })
      .expect(201);
    await login(app, {
      username: res.body.username,
      password: res.body.temporaryPassword,
    });
    await http()
      .post(`/api/platform/tenants/00000000-0000-4000-8000-000000000000/admins`)
      .set(bearer(superToken))
      .send({ username: 'nadie.aqui', fullName: 'Nadie' })
      .expect(404);
  });

  it('desactivar y reactivar exige motivo y queda en la auditoría', async () => {
    const t = await createTenant('OnOff');
    await http()
      .patch(`/api/platform/tenants/${t.tenantId}`)
      .set(bearer(superToken))
      .send({ isActive: false })
      .expect(400);
    await http()
      .patch(`/api/platform/tenants/${t.tenantId}`)
      .set(bearer(superToken))
      .send({ isActive: false, reason: 'Cierre temporal del local' })
      .expect(204);
    await http().post('/api/auth/login').send(t.admin).expect(403);
    await http()
      .patch(`/api/platform/tenants/${t.tenantId}`)
      .set(bearer(superToken))
      .send({ isActive: true, reason: 'Reapertura del local' })
      .expect(204);
    await login(app, t.admin);
    expect(await auditActions(t.tenantId)).toEqual(
      expect.arrayContaining([
        'RESTAURANTE_DESACTIVADO',
        'RESTAURANTE_ACTIVADO',
      ]),
    );
  });

  describe('modo soporte', () => {
    let t: TestTenant;
    beforeAll(async () => {
      t = await createTenant('Soporte');
    });

    it('sin entrar en soporte, el super administrador no ve los datos de un restaurante', async () => {
      const res = await http()
        .get('/api/staff')
        .set(bearer(superToken))
        .expect(403);
      expect(res.body.code).toBe('SIN_PERMISO');
    });

    it('exige un motivo de al menos 5 letras', async () => {
      const res = await http()
        .post('/api/platform/support')
        .set(bearer(superToken))
        .send({ tenantId: t.tenantId, reason: 'ver' })
        .expect(400);
      expect(JSON.stringify(res.body.details)).toMatch(/mínimo 5/);
    });

    it('entra 60 minutos en solo lectura: ve, pero no puede cambiar nada; al salir pierde el acceso', async () => {
      const enter = await http()
        .post('/api/platform/support')
        .set(bearer(superToken))
        .send({ tenantId: t.tenantId, reason: 'Revisar usuarios del local' })
        .expect(200);
      const minutes =
        (new Date(enter.body.expiresAt).getTime() - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(59);
      expect(minutes).toBeLessThanOrEqual(60);

      const me = await http()
        .get('/api/auth/me')
        .set(bearer(superToken))
        .expect(200);
      expect(me.body.support).toMatchObject({
        tenantId: t.tenantId,
        tenantName: t.name,
      });

      const staff = await http()
        .get('/api/staff')
        .set(bearer(superToken))
        .expect(200);
      expect(staff.body.map((s: { username: string }) => s.username)).toContain(
        t.mesero.username,
      );
      await http().get('/api/theme').set(bearer(superToken)).expect(200);

      for (const call of [
        http().post('/api/staff').send({
          username: 'soporte.crea',
          fullName: 'No Debe',
          role: 'MESERO',
        }),
        http().patch(`/api/staff/${t.mesero.id}`).send({ role: 'CAJERO' }),
        http().post(`/api/staff/${t.mesero.id}/reset-password`),
        http()
          .put('/api/theme')
          .send({ preset: 'bosque', defaultMode: 'dark' }),
      ]) {
        const res = await call.set(bearer(superToken));
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('SOLO_LECTURA');
      }

      await http()
        .post('/api/platform/support/leave')
        .set(bearer(superToken))
        .expect(204);
      await http().get('/api/staff').set(bearer(superToken)).expect(403);
      expect(await auditActions(t.tenantId)).toEqual(
        expect.arrayContaining(['SOPORTE_ENTRO', 'SOPORTE_SALIO']),
      );
    });

    it('vence solo a los 60 minutos', async () => {
      await http()
        .post('/api/platform/support')
        .set(bearer(superToken))
        .send({ tenantId: t.tenantId, reason: 'Prueba de vencimiento' })
        .expect(200);
      const { db, pool } = ownerDb();
      await db
        .update(supportSessions)
        .set({
          startedAt: new Date(Date.now() - 61 * 60_000),
          expiresAt: new Date(Date.now() - 60_000),
        })
        .where(
          and(
            eq(supportSessions.userId, superId),
            eq(supportSessions.tenantId, t.tenantId),
          ),
        );
      await pool.end();
      await http().get('/api/staff').set(bearer(superToken)).expect(403);
      const me = await http()
        .get('/api/auth/me')
        .set(bearer(superToken))
        .expect(200);
      expect(me.body.support).toBeNull();
    });

    it('no entra a un restaurante desactivado', async () => {
      const off = await createTenant('SoporteApagado');
      await http()
        .patch(`/api/platform/tenants/${off.tenantId}`)
        .set(bearer(superToken))
        .send({ isActive: false, reason: 'Prueba de soporte' })
        .expect(204);
      const res = await http()
        .post('/api/platform/support')
        .set(bearer(superToken))
        .send({ tenantId: off.tenantId, reason: 'Revisar algo' })
        .expect(409);
      expect(res.body.code).toBe('RESTAURANTE_DESACTIVADO');
    });
  });
});
