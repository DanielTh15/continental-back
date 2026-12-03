import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import {
  menuCategories,
  products,
  productVariants,
  tenants,
} from '../src/core/db/schema';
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

/**
 * Las ÚNICAS claves que puede tener la carta pública, nivel por nivel. Si alguien agrega un campo a
 * la respuesta (un costo, la estación, el tenantId...), esta prueba falla y obliga a decidirlo.
 */
const ALLOWED_KEYS: Record<string, string[]> = {
  '': [
    'version',
    'restaurant',
    'theme',
    'featured',
    'popular',
    'categories',
    'modifierGroups',
  ],
  restaurant: ['code', 'name', 'logo', 'cover'],
  'restaurant.logo': ['small', 'large'],
  'restaurant.cover': ['small', 'large'],
  theme: ['fondo', 'color'],
  'categories[]': ['id', 'name', 'color', 'products'],
  'categories[].products[]': [
    'id',
    'name',
    'description',
    'photo',
    'isSoldOut',
    'promo',
    'variants',
    'modifierGroupIds',
  ],
  'categories[].products[].photo': ['small', 'large'],
  'categories[].products[].variants[]': [
    'id',
    'name',
    'priceCop',
    'regularPriceCop',
  ],
  'modifierGroups[]': ['id', 'name', 'minSelect', 'maxSelect', 'modifiers'],
  'modifierGroups[].modifiers[]': ['id', 'name', 'priceDeltaCop'],
};

/** Junta las claves de cada objeto de la respuesta, agrupadas por su ruta ('categories[].products[]'). */
function keysByPath(
  value: unknown,
  path = '',
  out = new Map<string, Set<string>>(),
) {
  if (Array.isArray(value)) {
    for (const item of value) keysByPath(item, `${path}[]`, out);
  } else if (value && typeof value === 'object') {
    const set = out.get(path) ?? new Set<string>();
    for (const [k, v] of Object.entries(value)) {
      set.add(k);
      if (v && typeof v === 'object')
        keysByPath(v, path ? `${path}.${k}` : k, out);
    }
    out.set(path, set);
  }
  return out;
}

async function setCode(tenantId: string, code: string | null) {
  const { db, pool } = ownerDb();
  try {
    await db
      .update(tenants)
      .set({ publicCode: code })
      .where(eq(tenants.id, tenantId));
  } finally {
    await pool.end();
  }
}

describe('carta pública (sin sesión, solo lectura)', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let code: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Publica');
    m = await createMenu(t);
    code = `prueba-${newId().slice(-12)}`;
    await setCode(t.tenantId, code);
  });
  afterAll(() => app.close());

  it('la carta principal (inicio sin sesión) sale de CARTA_PRINCIPAL, o null', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/public/principal')
      .expect(200);
    expect(res.body).toEqual({
      code: process.env.CARTA_PRINCIPAL?.toLowerCase() ?? null,
    });
  });

  it('cualquiera la ve sin iniciar sesión, con el nombre, los precios y los adicionales', async () => {
    const res = await http().get(`/api/public/carta/${code}`).expect(200);
    expect(res.body).toMatchObject({
      restaurant: { code, name: t.name, logo: null, cover: null },
      theme: { fondo: 'carbon', color: 'naranja' },
      featured: [],
      popular: [],
      categories: [
        {
          id: m.categoryId,
          name: 'PERROS',
          color: '#ef4444',
          products: [
            {
              id: m.productId,
              name: 'SENCILLO',
              description: null,
              photo: null,
              isSoldOut: false,
              promo: null,
              variants: [
                {
                  id: m.variantId,
                  name: 'Único',
                  priceCop: 3700,
                  regularPriceCop: null,
                },
              ],
              modifierGroupIds: [m.groupId],
            },
          ],
        },
      ],
      modifierGroups: [
        {
          id: m.groupId,
          name: 'Adicionales',
          modifiers: [{ id: m.modifierId, name: 'Queso', priceDeltaCop: 2000 }],
        },
      ],
    });
    // Se revalida siempre: un cambio de Apariencia se ve en cuanto el cliente vuelve a abrirla.
    expect(res.headers['cache-control']).toBe('public, no-cache');
  });

  it('no trae ningún dato interno: solo las claves permitidas, sin estación, restaurante ni personal', async () => {
    const res = await http().get(`/api/public/carta/${code}`).expect(200);
    const found = keysByPath(res.body);
    for (const [path, keys] of found) {
      expect(ALLOWED_KEYS[path], `ruta inesperada "${path}"`).toBeDefined();
      expect([...keys].sort(), path).toEqual([...ALLOWED_KEYS[path]!].sort());
    }
    const text = JSON.stringify(res.body);
    for (const secret of [
      t.tenantId,
      t.branchId,
      m.stationId,
      m.zoneId,
      m.tableId,
      m.cashId,
      t.admin.id,
      t.admin.username,
      t.mesero.username,
      'Plancha',
      'Mesa 1',
      'Efectivo',
    ])
      expect(text).not.toContain(secret);
  });

  it('el código no distingue mayúsculas; un código desconocido o mal escrito responde 404 en español', async () => {
    await http().get(`/api/public/carta/${code.toUpperCase()}`).expect(200);
    for (const bad of [
      'no-existe-nunca',
      'ab',
      '--x--',
      "demo' or 1=1",
      'x'.repeat(60),
    ]) {
      const res = await http()
        .get(`/api/public/carta/${encodeURIComponent(bad)}`)
        .expect(404);
      expect(res.body).toMatchObject({ code: 'CARTA_NO_ENCONTRADA' });
    }
  });

  it('un restaurante sin código no tiene carta pública, ni aunque se pida por su id', async () => {
    const other = await createTenant('SinCodigo');
    await createMenu(other);
    await http().get(`/api/public/carta/${other.tenantId}`).expect(404);
  });

  it('un restaurante desactivado no muestra su carta (y responde igual que uno inexistente)', async () => {
    const off = await createTenant('Apagado');
    await createMenu(off);
    const offCode = `apagado-${newId().slice(-12)}`;
    await setCode(off.tenantId, offCode);
    await http().get(`/api/public/carta/${offCode}`).expect(200);
    const { db, pool } = ownerDb();
    try {
      await db
        .update(tenants)
        .set({ isActive: false })
        .where(eq(tenants.id, off.tenantId));
    } finally {
      await pool.end();
    }
    const res = await http().get(`/api/public/carta/${offCode}`).expect(404);
    expect(res.body).toMatchObject({ code: 'CARTA_NO_ENCONTRADA' });
  });

  it('lo agotado se ve marcado; lo desactivado, lo que no tiene precio y las categorías vacías no se ven', async () => {
    const x = await createTenant('Filtros');
    const xm = await createMenu(x);
    const xCode = `filtros-${newId().slice(-12)}`;
    await setCode(x.tenantId, xCode);
    const { db, pool } = ownerDb();
    const hidden = newId();
    const noPrice = newId();
    const emptyCat = newId();
    try {
      await db
        .update(products)
        .set({ isSoldOut: true })
        .where(eq(products.id, xm.productId));
      await db.insert(products).values([
        {
          id: hidden,
          tenantId: x.tenantId,
          categoryId: xm.categoryId,
          name: 'OCULTO',
          isActive: false,
        },
        {
          id: noPrice,
          tenantId: x.tenantId,
          categoryId: xm.categoryId,
          name: 'SIN PRECIO',
        },
      ]);
      await db.insert(productVariants).values({
        id: newId(),
        tenantId: x.tenantId,
        productId: noPrice,
        name: 'Único',
        priceCop: 1000,
        isActive: false,
      });
      await db
        .insert(menuCategories)
        .values({ id: emptyCat, tenantId: x.tenantId, name: 'VACÍA' });
    } finally {
      await pool.end();
    }
    const res = await http().get(`/api/public/carta/${xCode}`).expect(200);
    expect(res.body.categories).toHaveLength(1);
    const list = res.body.categories[0].products as {
      id: string;
      isSoldOut: boolean;
    }[];
    expect(list.map((p) => p.id)).toEqual([xm.productId]);
    expect(list[0]!.isSoldOut).toBe(true);
  });

  it('con ETag: la misma versión responde 304 sin cuerpo y un cambio de precio da una versión nueva', async () => {
    const first = await http().get(`/api/public/carta/${code}`).expect(200);
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^W\//);
    const again = await http()
      .get(`/api/public/carta/${code}`)
      .set('If-None-Match', etag)
      .expect(304);
    expect(again.text ?? '').toBe('');

    const admin = (await login(app, t.admin)).token;
    await http()
      .patch(`/api/menu/variants/${m.variantId}`)
      .set(bearer(admin))
      .send({ priceCop: 3900 })
      .expect(200);
    const changed = await http()
      .get(`/api/public/carta/${code}`)
      .set('If-None-Match', etag)
      .expect(200);
    expect(changed.headers.etag).not.toBe(etag);
    expect(changed.body.categories[0].products[0].variants[0].priceCop).toBe(
      3900,
    );
  });

  it('es de solo lectura: no hay forma de escribir por la ruta pública', async () => {
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const res = await http()
        [method](`/api/public/carta/${code}`)
        .send({ name: 'X' });
      expect(res.status, method).toBe(404);
    }
  });

  // Va al final: agota el límite de esta IP para la ruta pública.
  it('tiene su propio límite por IP (120 por minuto)', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 125; i++)
      statuses.push((await http().get(`/api/public/carta/${code}`)).status);
    expect(statuses).toContain(429);
  });
});
