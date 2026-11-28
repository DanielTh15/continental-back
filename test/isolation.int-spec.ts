import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { buildOpenApi } from '../src/app.setup';
import { memberships, tenantThemes, users } from '../src/core/db/schema';
import {
  bearer,
  createTenant,
  createTestApp,
  login,
  type TestTenant,
} from './app';
import { ownerDb } from './helpers';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const METHODS: Method[] = ['get', 'post', 'put', 'patch', 'delete'];

/** Rutas públicas de sesión y salud: no tienen datos de un restaurante. */
const PUBLIC = new Set([
  '/api/auth/login',
  '/api/auth/refresh',
  '/api/auth/logout',
  '/api/health',
  '/api/ready',
]);

/**
 * Recorre TODAS las rutas del OpenAPI con las sesiones del restaurante B, usando los identificadores
 * del restaurante A en la ruta y en el cuerpo. Ninguna puede devolver ni cambiar nada de A.
 * Las rutas nuevas de cada fase entran solas en esta prueba.
 */
describe('aislamiento: un restaurante nunca ve ni toca los datos de otro (todas las rutas)', () => {
  let app: INestApplication;
  let a: TestTenant;
  let b: TestTenant;
  const sessions: Record<string, string> = {};

  beforeAll(async () => {
    app = await createTestApp();
    a = await createTenant('Victima');
    b = await createTenant('Intruso');
    for (const r of ['admin', 'cajero', 'mesero', 'cocina'] as const)
      sessions[`B.${r}`] = (await login(app, b[r])).token;
  });
  afterAll(() => app.close());

  it('ninguna respuesta contiene datos de A y nada de A cambia', async () => {
    const doc = buildOpenApi(app);
    const secretsOfA = [
      a.tenantId,
      a.name,
      a.admin.id,
      a.cajero.id,
      a.mesero.id,
      a.cocina.id,
      a.admin.username,
      a.mesero.username,
      a.cajero.username,
      a.cocina.username,
    ];
    const idsOfA = [a.mesero.id, a.admin.id, a.tenantId];
    const bodyAimedAtA = {
      tenantId: a.tenantId,
      userId: a.mesero.id,
      id: a.mesero.id,
      role: 'CAJERO',
      isActive: false,
      fullName: 'Intruso Total',
      username: `intruso.${Date.now()}`,
      preset: 'brasa',
      defaultMode: 'dark',
      reason: 'Prueba de aislamiento entre restaurantes',
      name: 'Restaurante Intruso',
      admin: {
        username: `intruso.adm.${Date.now()}`,
        fullName: 'Intruso Admin',
      },
    };

    let calls = 0;
    const leaks: string[] = [];
    for (const [path, item] of Object.entries(doc.paths)) {
      if (PUBLIC.has(path)) continue;
      for (const method of METHODS) {
        if (!(item as Record<string, unknown>)[method]) continue;
        const variants = path.includes('{')
          ? idsOfA.map((id) => path.replace(/\{[^}]+\}/g, id))
          : [path];
        for (const url of variants) {
          for (const [who, token] of Object.entries(sessions)) {
            const res = await request(app.getHttpServer())
              [method](url)
              .set(bearer(token))
              .send(bodyAimedAtA);
            calls++;
            const text = JSON.stringify(res.body ?? '');
            const leaked = secretsOfA.filter((s) => text.includes(s));
            if (leaked.length)
              leaks.push(
                `${who} ${method.toUpperCase()} ${url} → ${res.status} filtra ${leaked.join(', ')}`,
              );
            if (res.status >= 500)
              leaks.push(
                `${who} ${method.toUpperCase()} ${url} → ${res.status} (error inesperado)`,
              );
          }
        }
      }
    }
    expect(calls).toBeGreaterThan(20);
    expect(leaks).toEqual([]);

    // Nada de A cambió.
    const { db, pool } = ownerDb();
    try {
      const staffA = await db
        .select({
          id: memberships.userId,
          role: memberships.role,
          active: memberships.isActive,
        })
        .from(memberships)
        .where(eq(memberships.tenantId, a.tenantId));
      expect(staffA).toHaveLength(4);
      expect(staffA.find((s) => s.id === a.mesero.id)).toMatchObject({
        role: 'MESERO',
        active: true,
      });
      const [themeA] = await db
        .select()
        .from(tenantThemes)
        .where(eq(tenantThemes.tenantId, a.tenantId));
      expect(themeA).toMatchObject({ preset: 'indigo', version: 1 });
      const [mesero] = await db
        .select({
          mustChange: users.mustChangePassword,
          fullName: users.fullName,
        })
        .from(users)
        .where(eq(users.id, a.mesero.id));
      expect(mesero).toMatchObject({ mustChange: false });
      expect(mesero?.fullName).not.toBe('Intruso Total');
    } finally {
      await pool.end();
    }
    // A sigue entrando normal.
    await login(app, a.mesero);
  });
});
