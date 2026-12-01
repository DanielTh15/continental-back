import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { buildOpenApi } from '../src/app.setup';
import {
  diningTables,
  menuCategories,
  memberships,
  paymentMethods,
  zones,
  modifiers,
  productModifierGroups,
  products,
  productVariants,
  tenantThemes,
  users,
} from '../src/core/db/schema';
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
  let menuA: TestMenu;
  const sessions: Record<string, string> = {};

  beforeAll(async () => {
    app = await createTestApp();
    a = await createTenant('Victima');
    b = await createTenant('Intruso');
    menuA = await createMenu(a);
    await createMenu(b);
    for (const r of ['admin', 'cajero', 'mesero', 'cocina'] as const)
      sessions[`B.${r}`] = (await login(app, b[r])).token;
  });
  afterAll(() => app.close());

  it('ninguna respuesta contiene datos de A y nada de A cambia', async () => {
    const doc = buildOpenApi(app);
    const menuIdsOfA = Object.values(menuA);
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
      ...menuIdsOfA,
    ];
    const idsOfA = [a.mesero.id, a.admin.id, a.tenantId, ...menuIdsOfA];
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
      // Carta de A en el cuerpo: categoría, estación, grupos, precios, orden.
      categoryId: menuA.categoryId,
      stationId: menuA.stationId,
      modifierGroupIds: [menuA.groupId],
      variants: [{ name: 'Intruso', priceCop: 1 }],
      priceCop: 1,
      priceDeltaCop: 1,
      color: '#000000',
      soldOut: true,
      minSelect: 0,
      maxSelect: 1,
      kind: 'products',
      ids: [menuA.productId],
      // Salón y medios de pago de A.
      zoneId: menuA.zoneId,
      label: 'Mesa Intrusa',
      seats: 2,
      prefix: 'X',
      from: 1,
      count: 1,
      isCash: true,
      feeBp: 4900,
      admin: {
        username: `intruso.adm.${Date.now()}`,
        fullName: 'Intruso Admin',
      },
    };

    let calls = 0;
    const leaks: string[] = [];
    for (const [path, item] of Object.entries(doc.paths)) {
      if (PUBLIC.has(path)) continue;
      // El flujo de avisos no termina nunca; su aislamiento se prueba en settings-realtime.
      if (path === '/api/events') continue;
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
      expect(themeA).toMatchObject({ preset: 'continental', version: 1 });
      const [mesero] = await db
        .select({
          mustChange: users.mustChangePassword,
          fullName: users.fullName,
        })
        .from(users)
        .where(eq(users.id, a.mesero.id));
      expect(mesero).toMatchObject({ mustChange: false });
      expect(mesero?.fullName).not.toBe('Intruso Total');
      // La carta de A sigue igual.
      const [product] = await db
        .select()
        .from(products)
        .where(eq(products.id, menuA.productId));
      expect(product).toMatchObject({
        name: 'SENCILLO',
        isActive: true,
        isSoldOut: false,
        categoryId: menuA.categoryId,
        sort: 0,
      });
      const [variant] = await db
        .select()
        .from(productVariants)
        .where(eq(productVariants.productId, menuA.productId));
      expect(variant).toMatchObject({ priceCop: 3700, isActive: true });
      const [category] = await db
        .select()
        .from(menuCategories)
        .where(eq(menuCategories.id, menuA.categoryId));
      expect(category).toMatchObject({
        name: 'PERROS',
        color: '#ef4444',
        isActive: true,
      });
      const [modifier] = await db
        .select()
        .from(modifiers)
        .where(eq(modifiers.id, menuA.modifierId));
      expect(modifier).toMatchObject({ priceDeltaCop: 2000, isActive: true });
      const links = await db
        .select()
        .from(productModifierGroups)
        .where(eq(productModifierGroups.tenantId, a.tenantId));
      expect(links).toEqual([expect.objectContaining({ isActive: true })]);
      const [tableA] = await db
        .select()
        .from(diningTables)
        .where(eq(diningTables.id, menuA.tableId));
      expect(tableA).toMatchObject({
        label: 'Mesa 1',
        isActive: true,
        zoneId: menuA.zoneId,
      });
      const [zoneA] = await db
        .select()
        .from(zones)
        .where(eq(zones.id, menuA.zoneId));
      expect(zoneA).toMatchObject({ name: 'Salón', isActive: true });
      const tablesA = await db
        .select()
        .from(diningTables)
        .where(eq(diningTables.tenantId, a.tenantId));
      expect(tablesA).toHaveLength(1);
      const [cashA] = await db
        .select()
        .from(paymentMethods)
        .where(eq(paymentMethods.id, menuA.cashId));
      expect(cashA).toMatchObject({
        feeBp: 0,
        isActive: true,
        name: 'Efectivo',
      });
    } finally {
      await pool.end();
    }
    // A sigue entrando normal.
    await login(app, a.mesero);
  });
});
