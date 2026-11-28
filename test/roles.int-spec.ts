import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  bearer,
  createPlatformAdmin,
  createTenant,
  createTestApp,
  login,
  type TestTenant,
} from './app';

type Who = 'super' | 'admin' | 'cajero' | 'mesero' | 'cocina';

/** Qué puede hacer cada rol. Lo que no está aquí lo niega la política por defecto. */
const MATRIX: Array<{
  method: 'get' | 'post' | 'put';
  path: string;
  body?: object;
  allowed: Who[];
}> = [
  { method: 'get', path: '/api/platform/tenants', allowed: ['super'] },
  { method: 'get', path: '/api/staff', allowed: ['admin'] },
  {
    method: 'get',
    path: '/api/theme',
    allowed: ['admin', 'cajero', 'mesero', 'cocina'],
  },
  {
    method: 'put',
    path: '/api/theme',
    body: { preset: 'brasa', defaultMode: 'light' },
    allowed: ['admin'],
  },
  {
    method: 'get',
    path: '/api/auth/me',
    allowed: ['super', 'admin', 'cajero', 'mesero', 'cocina'],
  },
];

describe('permisos por rol (la API decide, no la pantalla)', () => {
  let app: INestApplication;
  let t: TestTenant;
  const tokens = {} as Record<Who, string>;

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Roles');
    const sup = await createPlatformAdmin();
    tokens.super = (await login(app, sup)).token;
    for (const r of ['admin', 'cajero', 'mesero', 'cocina'] as const)
      tokens[r] = (await login(app, t[r])).token;
  });
  afterAll(() => app.close());

  for (const row of MATRIX) {
    for (const who of [
      'super',
      'admin',
      'cajero',
      'mesero',
      'cocina',
    ] as Who[]) {
      const allowed = row.allowed.includes(who);
      it(`${who} ${allowed ? 'PUEDE' : 'NO puede'} ${row.method.toUpperCase()} ${row.path}`, async () => {
        const res = await request(app.getHttpServer())
          [row.method](row.path)
          .set(bearer(tokens[who]))
          .send(row.body ?? {});
        if (allowed) {
          expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
        } else {
          expect(res.status).toBe(403);
          expect(res.body.code).toBe('SIN_PERMISO');
        }
      });
    }
  }

  it('un mesero no puede subirse de rol ni crear personal', async () => {
    await request(app.getHttpServer())
      .post('/api/staff')
      .set(bearer(tokens.mesero))
      .send({ username: 'colado.x', fullName: 'Colado', role: 'CAJERO' })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/api/staff/${t.mesero.id}`)
      .set(bearer(tokens.mesero))
      .send({ role: 'CAJERO' })
      .expect(403);
  });
});
