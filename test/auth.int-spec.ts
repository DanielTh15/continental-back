import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { LoginAttempts } from '../src/modules/auth/login-attempts.service';
import { memberships, tenants, users } from '../src/core/db/schema';
import {
  bearer,
  createPlatformAdmin,
  createTenant,
  createTestApp,
  login,
  refreshCookie,
  type TestTenant,
} from './app';
import { ownerDb } from './helpers';

describe('sesión: login, renovación, salida y cambio de clave', () => {
  let app: INestApplication;
  let t: TestTenant;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Auth');
  });
  afterAll(() => app.close());

  it('inicia sesión con usuario y clave: token, perfil y cookie httpOnly del refresh', async () => {
    const res = await http()
      .post('/api/auth/login')
      .send({ username: t.admin.username, password: t.admin.password })
      .expect(200);
    expect(res.body.accessToken).toMatch(/^eyJ/);
    expect(res.body.expiresIn).toBe(900);
    expect(res.body.session).toMatchObject({
      user: {
        username: t.admin.username,
        role: 'ADMIN',
        mustChangePassword: false,
      },
      tenant: { id: t.tenantId, name: t.name, active: true },
      support: null,
      theme: { preset: 'continental', defaultMode: 'light' },
    });
    expect(JSON.stringify(res.body)).not.toMatch(
      /scrypt|passwordHash|refreshToken/,
    );
    const cookie = ([] as string[])
      .concat(res.headers['set-cookie'] ?? [])
      .find((c) => c.startsWith('pos_rt='))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/auth/);
  });

  it('el usuario es insensible a mayúsculas y espacios', async () => {
    await http()
      .post('/api/auth/login')
      .send({
        username: `  ${t.cajero.username.toUpperCase()} `,
        password: t.cajero.password,
      })
      .expect(200);
  });

  it('clave mala y usuario inexistente responden EXACTAMENTE igual', async () => {
    const wrong = await http()
      .post('/api/auth/login')
      .send({ username: t.mesero.username, password: 'otra-clave-1' })
      .expect(401);
    const unknown = await http()
      .post('/api/auth/login')
      .send({ username: 'no.existe.nunca', password: 'otra-clave-1' })
      .expect(401);
    const strip = (b: Record<string, unknown>) => ({
      ...b,
      requestId: undefined,
    });
    expect(strip(wrong.body)).toEqual(strip(unknown.body));
    expect(wrong.body).toMatchObject({
      code: 'CREDENCIALES_INVALIDAS',
      message: 'Usuario o clave incorrectos.',
    });
  });

  it('valida el cuerpo con mensajes en español', async () => {
    const res = await http()
      .post('/api/auth/login')
      .send({ username: '' })
      .expect(400);
    expect(res.body.code).toBe('SOLICITUD_INVALIDA');
    expect(JSON.stringify(res.body.details)).toMatch(
      /Escribe tu usuario|Escribe tu clave/,
    );
  });

  it('5 fallos bloquean ese usuario 15 minutos (aunque luego ponga la clave buena), exista o no', async () => {
    const victim = await createTenant('Bloqueo');
    for (let i = 0; i < 5; i++) {
      await http()
        .post('/api/auth/login')
        .send({ username: victim.cocina.username, password: 'mala-clave-1' })
        .expect(401);
      await http()
        .post('/api/auth/login')
        .send({ username: 'fantasma.xyz', password: 'mala-clave-1' })
        .expect(401);
    }
    const locked = await http()
      .post('/api/auth/login')
      .send({
        username: victim.cocina.username,
        password: victim.cocina.password,
      })
      .expect(429);
    expect(locked.body.code).toBe('DEMASIADOS_INTENTOS');
    const ghost = await http()
      .post('/api/auth/login')
      .send({ username: 'fantasma.xyz', password: 'x' })
      .expect(429);
    expect(ghost.body.code).toBe('DEMASIADOS_INTENTOS');
    // Otro usuario del mismo restaurante no se ve afectado.
    await http()
      .post('/api/auth/login')
      .send({
        username: victim.admin.username,
        password: victim.admin.password,
      })
      .expect(200);
    // Pasados los 15 minutos vuelve a entrar.
    const attempts = app.get(LoginAttempts);
    const now = Date.now();
    attempts.setClock(() => now + 16 * 60_000);
    try {
      await http()
        .post('/api/auth/login')
        .send({
          username: victim.cocina.username,
          password: victim.cocina.password,
        })
        .expect(200);
    } finally {
      attempts.setClock(() => Date.now());
    }
  });

  it('sin token o con un token falso: 401 en español', async () => {
    const none = await http().get('/api/auth/me').expect(401);
    expect(none.body.code).toBe('NO_AUTENTICADO');
    await http()
      .get('/api/auth/me')
      .set(bearer('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.firma-falsa'))
      .expect(401);
  });

  it('la renovación rota el refresh; reutilizar uno ya gastado revoca toda la sesión', async () => {
    const first = await login(app, t.cajero);
    const r1 = await http()
      .post('/api/auth/refresh')
      .set('Cookie', first.cookie)
      .expect(200);
    const second = refreshCookie(r1.headers['set-cookie']);
    expect(second).not.toBe(first.cookie);
    await http()
      .get('/api/auth/me')
      .set(bearer(r1.body.accessToken))
      .expect(200);

    // Alguien reutiliza el primero (robado): 401 y la familia entera queda revocada.
    await http()
      .post('/api/auth/refresh')
      .set('Cookie', first.cookie)
      .expect(401);
    await http().post('/api/auth/refresh').set('Cookie', second).expect(401);
  });

  it('renovar sin cookie: 204 sin cuerpo (no hay sesión, no es un error)', async () => {
    const res = await http().post('/api/auth/refresh').expect(204);
    expect(res.text).toBe('');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('renovar con una cookie inventada: 401', async () => {
    await http()
      .post('/api/auth/refresh')
      .set('Cookie', 'pos_rt=inventada')
      .expect(401);
  });

  it('salir revoca el refresh', async () => {
    const s = await login(app, t.mesero);
    await http().post('/api/auth/logout').set('Cookie', s.cookie).expect(204);
    await http().post('/api/auth/refresh').set('Cookie', s.cookie).expect(401);
  });

  it('cambiar la clave: valida, cierra las otras sesiones y deja seguir con tokens nuevos', async () => {
    const own = await createTenant('Clave');
    const a = await login(app, own.mesero);
    const other = await login(app, own.mesero);

    const bad = await http()
      .post('/api/auth/change-password')
      .set(bearer(a.token))
      .send({ currentPassword: 'no-es', newPassword: 'NuevaClave99' })
      .expect(422);
    expect(bad.body.code).toBe('CLAVE_ACTUAL_INCORRECTA');
    const weak = await http()
      .post('/api/auth/change-password')
      .set(bearer(a.token))
      .send({ currentPassword: own.mesero.password, newPassword: 'corta' })
      .expect(400);
    expect(JSON.stringify(weak.body.details)).toMatch(/al menos 8/);
    const withUser = await http()
      .post('/api/auth/change-password')
      .set(bearer(a.token))
      .send({
        currentPassword: own.mesero.password,
        newPassword: `x${own.mesero.username}9`,
      })
      .expect(422);
    expect(withUser.body.code).toBe('CLAVE_DEBIL');

    const ok = await http()
      .post('/api/auth/change-password')
      .set(bearer(a.token))
      .send({
        currentPassword: own.mesero.password,
        newPassword: 'NuevaClave99',
      })
      .expect(200);
    // El token anterior y la otra sesión ya no valen; el nuevo sí.
    await http().get('/api/auth/me').set(bearer(a.token)).expect(401);
    await http()
      .post('/api/auth/refresh')
      .set('Cookie', other.cookie)
      .expect(401);
    await http()
      .get('/api/auth/me')
      .set(bearer(ok.body.accessToken))
      .expect(200);
    await http()
      .post('/api/auth/login')
      .send({ username: own.mesero.username, password: 'NuevaClave99' })
      .expect(200);
    await http()
      .post('/api/auth/login')
      .send({ username: own.mesero.username, password: own.mesero.password })
      .expect(401);
  });

  it('con clave temporal: entra, pero solo puede ver su perfil y cambiar la clave', async () => {
    const own = await createTenant('Temporal');
    const { db, pool } = ownerDb();
    await db
      .update(users)
      .set({ mustChangePassword: true })
      .where(eq(users.id, own.admin.id));
    await pool.end();
    const s = await login(app, own.admin);
    expect(s.body.session.user.mustChangePassword).toBe(true);
    await http().get('/api/auth/me').set(bearer(s.token)).expect(200);
    const blocked = await http()
      .get('/api/staff')
      .set(bearer(s.token))
      .expect(403);
    expect(blocked.body.code).toBe('CAMBIO_DE_CLAVE_PENDIENTE');
    const changed = await http()
      .post('/api/auth/change-password')
      .set(bearer(s.token))
      .send({
        currentPassword: own.admin.password,
        newPassword: 'Definitiva2026',
      })
      .expect(200);
    expect(changed.body.session.user.mustChangePassword).toBe(false);
    await http()
      .get('/api/staff')
      .set(bearer(changed.body.accessToken))
      .expect(200);
  });

  it('persona desactivada: su token deja de valer al instante y no puede volver a entrar', async () => {
    const own = await createTenant('Desactivar');
    const s = await login(app, own.cajero);
    const { db, pool } = ownerDb();
    await db
      .update(memberships)
      .set({ isActive: false })
      .where(eq(memberships.userId, own.cajero.id));
    await pool.end();
    await http().get('/api/auth/me').set(bearer(s.token)).expect(401);
    await http().post('/api/auth/refresh').set('Cookie', s.cookie).expect(401);
    await http().post('/api/auth/login').send(own.cajero).expect(401);
  });

  it('restaurante desactivado: no entra nadie y quien estaba adentro queda fuera al instante', async () => {
    const own = await createTenant('Apagado');
    const s = await login(app, own.admin);
    const { db, pool } = ownerDb();
    await db
      .update(tenants)
      .set({ isActive: false })
      .where(eq(tenants.id, own.tenantId));
    await pool.end();
    const res = await http().get('/api/staff').set(bearer(s.token)).expect(403);
    expect(res.body.code).toBe('RESTAURANTE_DESACTIVADO');
    // El perfil sí responde, para que la pantalla explique qué pasó.
    const me = await http()
      .get('/api/auth/me')
      .set(bearer(s.token))
      .expect(200);
    expect(me.body.tenant.active).toBe(false);
    const again = await http()
      .post('/api/auth/login')
      .send({ username: own.mesero.username, password: own.mesero.password })
      .expect(403);
    expect(again.body.code).toBe('RESTAURANTE_DESACTIVADO');
  });

  it('el super administrador entra sin restaurante', async () => {
    const sup = await createPlatformAdmin();
    const s = await login(app, sup);
    expect(s.body.session).toMatchObject({
      user: { role: 'SUPER_ADMIN' },
      tenant: null,
      support: null,
    });
  });
});
