import type { INestApplication } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import {
  auditEvents,
  productModifierGroups,
  products,
  productVariants,
  tenantSettings,
} from '../src/core/db/schema';
import {
  bearer,
  createMenu,
  createPlatformAdmin,
  createTenant,
  createTestApp,
  login,
  type TestMenu,
  type TestTenant,
} from './app';
import { ownerDb } from './helpers';

interface MenuBody {
  version: number;
  stations: { id: string; name: string; isActive: boolean }[];
  categories: {
    id: string;
    name: string;
    stationId: string | null;
    products: {
      id: string;
      name: string;
      isSoldOut: boolean;
      variants: { id: string; name: string; priceCop: number }[];
      modifierGroupIds: string[];
    }[];
  }[];
  modifierGroups: { id: string; name: string; modifiers: { name: string }[] }[];
}

describe('carta (administrador)', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let admin: string;
  const http = () => request(app.getHttpServer());
  const getMenu = async (): Promise<MenuBody> =>
    (await http().get('/api/menu').set(bearer(admin)).expect(200)).body;

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Carta');
    m = await createMenu(t);
    admin = (await login(app, t.admin)).token;
  });
  afterAll(() => app.close());

  it('la carta la ven y la cambian solo el administrador (no caja, mesero ni cocina)', async () => {
    const menu = await getMenu();
    expect(menu.categories[0]).toMatchObject({
      name: 'PERROS',
      stationId: m.stationId,
      products: [
        {
          name: 'SENCILLO',
          variants: [{ name: 'Único', priceCop: 3700 }],
          modifierGroupIds: [m.groupId],
        },
      ],
    });
    expect(menu.modifierGroups[0]).toMatchObject({
      name: 'Adicionales',
      modifiers: [{ name: 'Queso' }],
    });
    for (const who of [t.cajero, t.mesero, t.cocina]) {
      const token = (await login(app, who)).token;
      await http().get('/api/menu').set(bearer(token)).expect(403);
      await http()
        .post('/api/menu/categories')
        .set(bearer(token))
        .send({ name: 'Nada', color: '#123456', stationId: null })
        .expect(403);
    }
  });

  it('crea categoría y producto con dos precios y adicionales; la versión del catálogo sube', async () => {
    const v0 = (await getMenu()).version;
    const cat = await http()
      .post('/api/menu/categories')
      .set(bearer(admin))
      .send({ name: ' Bebidas ', color: '#0EA5E9', stationId: m.stationId })
      .expect(201);
    expect(cat.body).toMatchObject({
      name: 'Bebidas',
      color: '#0ea5e9',
      sort: 1,
    });
    const prod = await http()
      .post('/api/menu/products')
      .set(bearer(admin))
      .send({
        categoryId: cat.body.id,
        name: 'JUGO',
        description: '',
        variants: [
          { name: 'En agua', priceCop: 5000 },
          { name: 'En leche', priceCop: 6000 },
        ],
        modifierGroupIds: [m.groupId],
      })
      .expect(201);
    expect(prod.body).toMatchObject({
      name: 'JUGO',
      description: null,
      isActive: true,
      isSoldOut: false,
      variants: [
        { name: 'En agua', priceCop: 5000, sort: 0 },
        { name: 'En leche', priceCop: 6000, sort: 1 },
      ],
      modifierGroupIds: [m.groupId],
    });
    expect((await getMenu()).version).toBeGreaterThan(v0);
  });

  it('nombres repetidos (sin importar mayúsculas) responden 409 con un mensaje claro', async () => {
    const res = await http()
      .post('/api/menu/categories')
      .set(bearer(admin))
      .send({ name: 'perros', color: '#123456', stationId: null })
      .expect(409);
    expect(res.body).toMatchObject({
      code: 'YA_EXISTE',
      message: 'Ya hay una categoría con ese nombre.',
    });
    const dup = await http()
      .post('/api/menu/products')
      .set(bearer(admin))
      .send({
        categoryId: m.categoryId,
        name: 'Sencillo',
        variants: [{ name: 'Único', priceCop: 1 }],
      })
      .expect(409);
    expect(dup.body.message).toBe(
      'Ya hay un producto con ese nombre en esa categoría.',
    );
  });

  it('las validaciones llegan en español, campo por campo', async () => {
    const res = await http()
      .post('/api/menu/products')
      .set(bearer(admin))
      .send({ categoryId: m.categoryId, name: '', variants: [] })
      .expect(400);
    expect(res.body.details).toEqual(
      expect.arrayContaining([
        'name: Escribe el nombre del producto',
        'variants: El producto necesita al menos un precio',
      ]),
    );
    const price = await http()
      .patch(`/api/menu/variants/${m.variantId}`)
      .set(bearer(admin))
      .send({ priceCop: 12.5 })
      .expect(400);
    expect(price.body.details).toEqual([
      'priceCop: El precio va en pesos, sin centavos',
    ]);
  });

  it('cambiar un precio queda en la auditoría con antes, después y quién', async () => {
    const res = await http()
      .patch(`/api/menu/variants/${m.variantId}`)
      .set(bearer(admin))
      .send({ priceCop: 4000 })
      .expect(200);
    expect(res.body.variants[0]).toMatchObject({ priceCop: 4000 });
    const { db, pool } = ownerDb();
    try {
      const [e] = await db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.tenantId, t.tenantId),
            eq(auditEvents.action, 'PRECIO_CAMBIADO'),
          ),
        );
      expect(e).toMatchObject({
        actorId: t.admin.id,
        actorRole: 'ADMIN',
        entityId: m.variantId,
        before: { product: 'SENCILLO', variant: 'Único', priceCop: 3700 },
        after: { priceCop: 4000 },
      });
    } finally {
      await pool.end();
    }
  });

  it('un producto activo no se queda sin precio; desactivado sí, y no se reactiva sin uno', async () => {
    const res = await http()
      .patch(`/api/menu/variants/${m.variantId}`)
      .set(bearer(admin))
      .send({ isActive: false })
      .expect(422);
    expect(res.body).toMatchObject({ code: 'ULTIMO_PRECIO' });
    await http()
      .patch(`/api/menu/products/${m.productId}`)
      .set(bearer(admin))
      .send({ isActive: false })
      .expect(200);
    await http()
      .patch(`/api/menu/variants/${m.variantId}`)
      .set(bearer(admin))
      .send({ isActive: false })
      .expect(200);
    const back = await http()
      .patch(`/api/menu/products/${m.productId}`)
      .set(bearer(admin))
      .send({ isActive: true })
      .expect(422);
    expect(back.body).toMatchObject({ code: 'SIN_PRECIO' });
    await http()
      .patch(`/api/menu/variants/${m.variantId}`)
      .set(bearer(admin))
      .send({ isActive: true })
      .expect(200);
    await http()
      .patch(`/api/menu/products/${m.productId}`)
      .set(bearer(admin))
      .send({ isActive: true })
      .expect(200);
  });

  it('una estación con categorías activas no se desactiva, ni se asigna una inactiva', async () => {
    const res = await http()
      .patch(`/api/menu/stations/${m.stationId}`)
      .set(bearer(admin))
      .send({ isActive: false })
      .expect(422);
    expect(res.body.code).toBe('ESTACION_EN_USO');
    expect(res.body.message).toContain('PERROS');
    const st = await http()
      .post('/api/menu/stations')
      .set(bearer(admin))
      .send({ name: 'Freidora' })
      .expect(201);
    await http()
      .patch(`/api/menu/stations/${st.body.id}`)
      .set(bearer(admin))
      .send({ isActive: false })
      .expect(200);
    const cat = await http()
      .patch(`/api/menu/categories/${m.categoryId}`)
      .set(bearer(admin))
      .send({ stationId: st.body.id })
      .expect(422);
    expect(cat.body.code).toBe('ESTACION_INACTIVA');
  });

  it('"agotado" lo marcan cocina y caja (queda auditado); el mesero no', async () => {
    const cocina = (await login(app, t.cocina)).token;
    const mesero = (await login(app, t.mesero)).token;
    const res = await http()
      .put(`/api/menu/products/${m.productId}/sold-out`)
      .set(bearer(cocina))
      .send({ soldOut: true })
      .expect(200);
    expect(res.body.isSoldOut).toBe(true);
    await http()
      .put(`/api/menu/products/${m.productId}/sold-out`)
      .set(bearer(mesero))
      .send({ soldOut: false })
      .expect(403);
    const cajero = (await login(app, t.cajero)).token;
    await http()
      .put(`/api/menu/products/${m.productId}/sold-out`)
      .set(bearer(cajero))
      .send({ soldOut: false })
      .expect(200);
    const { db, pool } = ownerDb();
    try {
      const events = await db
        .select({
          action: auditEvents.action,
          actorRole: auditEvents.actorRole,
        })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.tenantId, t.tenantId),
            eq(auditEvents.entityId, m.productId),
          ),
        );
      expect(events).toEqual(
        expect.arrayContaining([
          { action: 'PRODUCTO_AGOTADO', actorRole: 'COCINA' },
          { action: 'PRODUCTO_DISPONIBLE', actorRole: 'CAJERO' },
        ]),
      );
    } finally {
      await pool.end();
    }
  });

  it('quitar un grupo de adicionales lo desactiva en el vínculo (no se borra nada)', async () => {
    const g2 = await http()
      .post('/api/menu/modifier-groups')
      .set(bearer(admin))
      .send({ name: 'Salsas', minSelect: 0, maxSelect: 3 })
      .expect(201);
    await http()
      .post(`/api/menu/modifier-groups/${g2.body.id}/modifiers`)
      .set(bearer(admin))
      .send({ name: 'Rosada', priceDeltaCop: 0 })
      .expect(201);
    const both = await http()
      .patch(`/api/menu/products/${m.productId}`)
      .set(bearer(admin))
      .send({ modifierGroupIds: [g2.body.id, m.groupId] })
      .expect(200);
    expect(both.body.modifierGroupIds).toEqual([g2.body.id, m.groupId]);
    const one = await http()
      .patch(`/api/menu/products/${m.productId}`)
      .set(bearer(admin))
      .send({ modifierGroupIds: [g2.body.id] })
      .expect(200);
    expect(one.body.modifierGroupIds).toEqual([g2.body.id]);
    const { db, pool } = ownerDb();
    try {
      const links = await db
        .select({
          groupId: productModifierGroups.groupId,
          isActive: productModifierGroups.isActive,
        })
        .from(productModifierGroups)
        .where(eq(productModifierGroups.productId, m.productId));
      expect(links).toHaveLength(2);
      expect(links).toEqual(
        expect.arrayContaining([
          { groupId: m.groupId, isActive: false },
          { groupId: g2.body.id, isActive: true },
        ]),
      );
    } finally {
      await pool.end();
    }
    // Volver a ponerlo lo reactiva.
    const again = await http()
      .patch(`/api/menu/products/${m.productId}`)
      .set(bearer(admin))
      .send({ modifierGroupIds: [m.groupId, g2.body.id] })
      .expect(200);
    expect(again.body.modifierGroupIds).toEqual([m.groupId, g2.body.id]);
  });

  it('el mínimo de un grupo no puede pasar el máximo (también al cambiar solo uno)', async () => {
    const res = await http()
      .patch(`/api/menu/modifier-groups/${m.groupId}`)
      .set(bearer(admin))
      .send({ minSelect: 11 })
      .expect(422);
    expect(res.body.code).toBe('MAXIMO_MENOR');
    const created = await http()
      .post('/api/menu/modifier-groups')
      .set(bearer(admin))
      .send({ name: 'Término', minSelect: 2, maxSelect: 1 })
      .expect(400);
    expect(created.body.details).toEqual([
      'maxSelect: El máximo no puede ser menor que el mínimo',
    ]);
  });

  it('cambiar un adicional de precio queda en la auditoría', async () => {
    await http()
      .patch(`/api/menu/modifiers/${m.modifierId}`)
      .set(bearer(admin))
      .send({ priceDeltaCop: 2500 })
      .expect(200);
    const { db, pool } = ownerDb();
    try {
      const [e] = await db
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.tenantId, t.tenantId),
            eq(auditEvents.action, 'PRECIO_ADICIONAL_CAMBIADO'),
          ),
        );
      expect(e).toMatchObject({
        before: { modifier: 'Queso', priceDeltaCop: 2000 },
        after: { priceDeltaCop: 2500 },
      });
    } finally {
      await pool.end();
    }
  });

  it('ordena una lista; si un elemento no es del restaurante no cambia nada', async () => {
    const before = await getMenu();
    const ids = before.categories.map((c) => c.id).reverse();
    await http()
      .post('/api/menu/reorder')
      .set(bearer(admin))
      .send({ kind: 'categories', ids })
      .expect(200);
    expect((await getMenu()).categories.map((c) => c.id)).toEqual(ids);

    const other = await createTenant('Ajeno');
    const foreign = await createMenu(other);
    await http()
      .post('/api/menu/reorder')
      .set(bearer(admin))
      .send({
        kind: 'categories',
        ids: [foreign.categoryId, ...ids.slice().reverse()],
      })
      .expect(404);
    expect((await getMenu()).categories.map((c) => c.id)).toEqual(ids);
  });

  it('nada de la carta se borra y la versión del catálogo la sube la base (trigger)', async () => {
    const { db, pool } = ownerDb();
    try {
      const [s0] = await db
        .select({ v: tenantSettings.catalogVersion })
        .from(tenantSettings)
        .where(eq(tenantSettings.tenantId, t.tenantId));
      await db
        .update(products)
        .set({ description: 'cambio directo' })
        .where(eq(products.id, m.productId));
      const [s1] = await db
        .select({ v: tenantSettings.catalogVersion })
        .from(tenantSettings)
        .where(eq(tenantSettings.tenantId, t.tenantId));
      expect(s1!.v).toBe(s0!.v + 1);
      const variants = await db
        .select()
        .from(productVariants)
        .where(eq(productVariants.productId, m.productId));
      expect(variants).toHaveLength(1);
    } finally {
      await pool.end();
    }
  });

  it('en modo soporte el super administrador ve la carta pero no la cambia', async () => {
    const sup = await createPlatformAdmin();
    const token = (await login(app, sup)).token;
    await http()
      .post('/api/platform/support')
      .set(bearer(token))
      .send({ tenantId: t.tenantId, reason: 'Revisar la carta del cliente' })
      .expect(200);
    const menu = await http().get('/api/menu').set(bearer(token)).expect(200);
    expect(menu.body.categories.length).toBeGreaterThan(0);
    const res = await http()
      .patch(`/api/menu/variants/${m.variantId}`)
      .set(bearer(token))
      .send({ priceCop: 1 })
      .expect(403);
    expect(res.body.code).toBe('SOLO_LECTURA');
  });
});
