import type { INestApplication } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import request from 'supertest';
import {
  auditEvents,
  products,
  productVariants,
  tenants,
} from '../src/core/db/schema';
import { newId } from '../src/core/ids';
import {
  contrastRatio,
  customColorProblem,
} from '../src/modules/tenants/carta-theme.controller';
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

async function setCode(tenantId: string, code: string) {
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

async function auditActions(tenantId: string, action: string) {
  const { db, pool } = ownerDb();
  try {
    return await db
      .select({ before: auditEvents.before, after: auditEvents.after })
      .from(auditEvents)
      .where(
        and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.action, action)),
      )
      .orderBy(asc(auditEvents.id));
  } finally {
    await pool.end();
  }
}

/** Producto extra con un precio, en la categoría de la carta mínima. */
async function addProduct(t: TestTenant, m: TestMenu, name: string, over = {}) {
  const { db, pool } = ownerDb();
  try {
    const id = newId();
    await db.insert(products).values({
      id,
      tenantId: t.tenantId,
      categoryId: m.categoryId,
      name,
      ...over,
    });
    await db.insert(productVariants).values({
      id: newId(),
      tenantId: t.tenantId,
      productId: id,
      name: 'Único',
      priceCop: 5000,
    });
    return id;
  } finally {
    await pool.end();
  }
}

describe('contraste de un color propio', () => {
  it('mide como WCAG y exige AA sobre el fondo elegido', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(customColorProblem('#c4341a', 'clara')).toBeNull();
    expect(customColorProblem('#1d4ed8', 'vainilla')).toBeNull();
    // Muy claro: el texto blanco de los botones no se lee.
    expect(customColorProblem('#ffb3a7', 'clara')).toMatch(/texto blanco/);
    // Pasa con blanco (4,57) pero no sobre el gris del fondo "gris" (4,16).
    expect(contrastRatio('#ffffff', '#d63f20')).toBeGreaterThanOrEqual(4.5);
    expect(customColorProblem('#d63f20', 'gris')).toMatch(/precios/);
    // En el fondo oscuro la web usa una versión aclarada: basta con que sirva con texto blanco.
    expect(customColorProblem('#d63f20', 'oscura')).toBeNull();
  });
});

describe('apariencia de la carta del cliente', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let code: string;
  let admin: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Apariencia');
    m = await createMenu(t);
    code = `apariencia-${newId().slice(-12)}`;
    await setCode(t.tenantId, code);
    admin = (await login(app, t.admin)).token;
  });
  afterAll(() => app.close());

  it('empieza en clara + tomate y trae el código para "Ver la carta"', async () => {
    const res = await http()
      .get('/api/theme/carta')
      .set(bearer(admin))
      .expect(200);
    expect(res.body).toMatchObject({
      fondo: 'clara',
      color: 'tomate',
      publicCode: code,
    });
  });

  it('el administrador la cambia, queda auditada y la carta pública la recibe con otro ETag', async () => {
    const before = await http().get(`/api/public/carta/${code}`).expect(200);
    const saved = await http()
      .put('/api/theme/carta')
      .set(bearer(admin))
      .send({ fondo: 'oscura', color: 'verde' })
      .expect(200);
    expect(saved.body).toMatchObject({ fondo: 'oscura', color: 'verde' });

    const after = await http()
      .get(`/api/public/carta/${code}`)
      .set('If-None-Match', before.headers.etag as string)
      .expect(200);
    expect(after.body.theme).toEqual({ fondo: 'oscura', color: 'verde' });
    expect(after.headers.etag).not.toBe(before.headers.etag);

    const audit = await auditActions(t.tenantId, 'CARTA_APARIENCIA_CAMBIADA');
    expect(audit.at(-1)).toEqual({
      before: { fondo: 'clara', color: 'tomate' },
      after: { fondo: 'oscura', color: 'verde' },
    });
    // El tema del personal no cambia.
    const staff = await http().get('/api/theme').set(bearer(admin)).expect(200);
    expect(staff.body).toMatchObject({ preset: 'indigo' });
  });

  it('acepta un color propio con contraste AA (en minúsculas) y rechaza uno que no se lee', async () => {
    const ok = await http()
      .put('/api/theme/carta')
      .set(bearer(admin))
      .send({ fondo: 'vainilla', color: '#7A2E8E' })
      .expect(200);
    expect(ok.body).toMatchObject({ fondo: 'vainilla', color: '#7a2e8e' });

    const bad = await http()
      .put('/api/theme/carta')
      .set(bearer(admin))
      .send({ fondo: 'clara', color: '#ffb3a7' })
      .expect(422);
    expect(bad.body).toMatchObject({ code: 'COLOR_SIN_CONTRASTE' });
  });

  it('Continental (fondo negra + color dorado) es una opción más, no la de fábrica', async () => {
    const res = await http()
      .put('/api/theme/carta')
      .set(bearer(admin))
      .send({ fondo: 'negra', color: 'dorado' })
      .expect(200);
    expect(res.body).toMatchObject({ fondo: 'negra', color: 'dorado' });
    // En el fondo negro un color propio se aclara solo, como en el oscuro.
    await http()
      .put('/api/theme/carta')
      .set(bearer(admin))
      .send({ fondo: 'negra', color: '#2f6f4f' })
      .expect(200);
    const staff = await http().put('/api/theme').set(bearer(admin)).send({
      preset: 'continental',
      defaultMode: 'dark',
    });
    expect(staff.status).toBe(200);
    await http()
      .put('/api/theme')
      .set(bearer(admin))
      .send({ preset: 'indigo', defaultMode: 'system' })
      .expect(200);
  });

  it('rechaza fondos o colores que no existen', async () => {
    for (const body of [
      { fondo: 'rosado', color: 'tomate' },
      { fondo: 'clara', color: 'fucsia' },
      { fondo: 'clara', color: '#12345' },
      { fondo: 'clara', color: 'red' },
    ])
      await http()
        .put('/api/theme/carta')
        .set(bearer(admin))
        .send(body)
        .expect(400);
  });

  it('restaurar por defecto deja clara + tomate', async () => {
    const res = await http()
      .put('/api/theme/carta')
      .set(bearer(admin))
      .send({ fondo: 'clara', color: 'tomate' })
      .expect(200);
    expect(res.body).toMatchObject({ fondo: 'clara', color: 'tomate' });
  });

  it('solo el administrador la ve y la cambia', async () => {
    for (const who of [t.mesero, t.cajero, t.cocina]) {
      const token = (await login(app, who)).token;
      await http().get('/api/theme/carta').set(bearer(token)).expect(403);
      await http()
        .put('/api/theme/carta')
        .set(bearer(token))
        .send({ fondo: 'gris', color: 'azul' })
        .expect(403);
    }
    await http().get('/api/theme/carta').expect(401);
  });
});

describe('platos destacados en la carta', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let code: string;
  let admin: string;
  const ids: string[] = [];
  const http = () => request(app.getHttpServer());
  const put = (productIds: string[]) =>
    http().put('/api/menu/featured').set(bearer(admin)).send({ productIds });

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Destacados');
    m = await createMenu(t);
    code = `destacados-${newId().slice(-12)}`;
    await setCode(t.tenantId, code);
    admin = (await login(app, t.admin)).token;
    ids.push(m.productId);
    for (const n of ['AMERICANO', 'SUIZO', 'HAWAIANO', 'MIXTO', 'GEMELO'])
      ids.push(await addProduct(t, m, n));
  });
  afterAll(() => app.close());

  it('guarda hasta 5 en orden; la carta pública y la del administrador los muestran así', async () => {
    const order = [ids[3]!, ids[0]!, ids[2]!];
    const res = await put(order).expect(200);
    expect(res.body).toEqual({ productIds: order });

    const pub = await http().get(`/api/public/carta/${code}`).expect(200);
    expect(pub.body.featured).toEqual(order);
    const menu = await http().get('/api/menu').set(bearer(admin)).expect(200);
    const ranks = Object.fromEntries(
      menu.body.categories[0].products.map(
        (p: { id: string; featuredRank: number | null }) => [
          p.id,
          p.featuredRank,
        ],
      ),
    );
    expect([
      ranks[ids[3]!],
      ranks[ids[0]!],
      ranks[ids[2]!],
      ranks[ids[1]!],
    ]).toEqual([1, 2, 3, null]);

    // Cambiar el orden reemplaza la lista y queda en la auditoría.
    await put([ids[0]!, ids[3]!]).expect(200);
    const again = await http().get(`/api/public/carta/${code}`).expect(200);
    expect(again.body.featured).toEqual([ids[0], ids[3]]);
    const audit = await auditActions(t.tenantId, 'DESTACADOS_CAMBIADOS');
    expect(audit.at(-1)).toEqual({
      before: { productIds: order },
      after: { productIds: [ids[0], ids[3]] },
    });
  });

  it('no deja más de 5, repetidos, inactivos ni platos de otro restaurante', async () => {
    await put(ids.slice(0, 6)).expect(400);
    await put([ids[0]!, ids[0]!]).expect(400);
    const other = await createTenant('OtroDestacado');
    const otherMenu = await createMenu(other);
    const foreign = await put([otherMenu.productId]).expect(422);
    expect(foreign.body).toMatchObject({ code: 'DESTACADO_INVALIDO' });
    const inactive = await addProduct(t, m, 'VIEJO', { isActive: false });
    await put([inactive]).expect(422);
  });

  it('un destacado agotado no sale en el carrusel; lista vacía = ninguno', async () => {
    const soldOut = await addProduct(t, m, 'AGOTADO', { isSoldOut: true });
    await put([soldOut, ids[1]!]).expect(200);
    const pub = await http().get(`/api/public/carta/${code}`).expect(200);
    expect(pub.body.featured).toEqual([ids[1]]);
    await put([]).expect(200);
    const none = await http().get(`/api/public/carta/${code}`).expect(200);
    expect(none.body.featured).toEqual([]);
  });

  it('solo el administrador elige los destacados', async () => {
    const mesero = (await login(app, t.mesero)).token;
    await http()
      .put('/api/menu/featured')
      .set(bearer(mesero))
      .send({ productIds: [] })
      .expect(403);
  });
});
