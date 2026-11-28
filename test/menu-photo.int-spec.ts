import type { INestApplication } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import sharp from 'sharp';
import request from 'supertest';
import { auditEvents, tenants } from '../src/core/db/schema';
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

/** Una foto "de cámara": con EXIF (incluido el GPS) para comprobar que se borra. */
const photo = (format: 'jpeg' | 'png' | 'webp', width = 1600, height = 1200) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: 60, b: 40 },
    },
  })
    .withExif({
      IFD0: { Make: 'CamaraDePrueba', Model: 'X1' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '4/1 36/1 0/1' },
    })
    [format]()
    .toBuffer();

interface Product {
  id: string;
  photo: { small: string; large: string } | null;
}

describe('foto de un producto (Administración → Carta)', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let admin: string;
  const http = () => request(app.getHttpServer());
  const put = (
    token: string,
    body: Buffer,
    name = 'perro.jpg',
    productId = m.productId,
  ) =>
    http()
      .put(`/api/menu/products/${productId}/photo`)
      .set(bearer(token))
      .attach('foto', body, { filename: name, contentType: 'image/jpeg' });

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Fotos');
    m = await createMenu(t);
    admin = (await login(app, t.admin)).token;
  });
  afterAll(() => app.close());

  it('el administrador sube un JPG, PNG o WebP y queda en WebP en dos tamaños, sin metadatos', async () => {
    for (const format of ['jpeg', 'png', 'webp'] as const) {
      const res = await put(
        admin,
        await photo(format),
        `foto.${format}`,
      ).expect(200);
      const product = res.body as Product;
      expect(product.photo?.small).toMatch(
        /^\/api\/public\/fotos\/[0-9a-f-]{36}-s\.webp$/,
      );

      const large = await http()
        .get(product.photo!.large)
        .buffer(true)
        .expect(200);
      expect(large.headers['content-type']).toBe('image/webp');
      expect(large.headers['cache-control']).toContain('immutable');
      const meta = await sharp(large.body as Buffer).metadata();
      expect(meta).toMatchObject({ format: 'webp', width: 1200, height: 900 });
      expect(meta.exif).toBeUndefined();
      expect(
        (large.body as Buffer).includes(Buffer.from('CamaraDePrueba')),
      ).toBe(false);

      const small = await http()
        .get(product.photo!.small)
        .buffer(true)
        .expect(200);
      expect(await sharp(small.body as Buffer).metadata()).toMatchObject({
        width: 480,
        height: 360,
      });
    }
  });

  it('la foto aparece en la carta del administrador y en la carta pública', async () => {
    const menu = await http().get('/api/menu').set(bearer(admin)).expect(200);
    const product = menu.body.categories[0].products[0] as Product;
    expect(product.photo).not.toBeNull();

    const code = `fotos-${newId().slice(-12)}`;
    const { db, pool } = ownerDb();
    try {
      await db
        .update(tenants)
        .set({ publicCode: code })
        .where(eq(tenants.id, t.tenantId));
    } finally {
      await pool.end();
    }
    const carta = await http().get(`/api/public/carta/${code}`).expect(200);
    expect(carta.body.categories[0].products[0].photo).toEqual(product.photo);
  });

  it('valida el contenido real del archivo, no la extensión: un texto o un SVG con nombre .jpg no entran', async () => {
    const fakes: [Buffer, string][] = [
      [
        Buffer.from('esto no es una foto, solo texto con nombre de foto'),
        'FOTO_FORMATO_INVALIDO',
      ],
      [
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        ),
        'FOTO_FORMATO_INVALIDO',
      ],
      // Cabecera de PNG correcta y el resto basura: sharp no puede abrirla.
      [
        Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.alloc(2000, 7),
        ]),
        'FOTO_DANADA',
      ],
      [
        await sharp({
          create: {
            width: 400,
            height: 300,
            channels: 3,
            background: '#c0392b',
          },
        })
          .gif()
          .toBuffer(),
        'FOTO_FORMATO_INVALIDO',
      ],
      [await photo('jpeg', 120, 90), 'FOTO_MUY_PEQUENA'],
    ];
    for (const [body, code] of fakes) {
      const res = await put(admin, body).expect(422);
      expect(res.body.code).toBe(code);
    }
  });

  it('una foto de más de 5 MB se rechaza con un mensaje claro', async () => {
    const big = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff]),
      Buffer.alloc(5 * 1024 * 1024),
    ]);
    const res = await put(admin, big).expect(422);
    expect(res.body).toMatchObject({ code: 'FOTO_MUY_PESADA' });
    expect(res.body.message).toContain('5 MB');
  });

  it('sin archivo, o con más de uno, responde 422', async () => {
    await http()
      .put(`/api/menu/products/${m.productId}/photo`)
      .set(bearer(admin))
      .expect(422);
    const one = await photo('jpeg', 400, 300);
    const two = await http()
      .put(`/api/menu/products/${m.productId}/photo`)
      .set(bearer(admin))
      .attach('foto', one, 'a.jpg')
      .attach('foto', one, 'b.jpg')
      .expect(422);
    expect(two.body.code).toBe('FOTO_FALTANTE');
  });

  it('solo el administrador: caja, mesero y cocina reciben 403 (y no se procesa nada)', async () => {
    const body = await photo('jpeg', 400, 300);
    for (const who of [t.cajero, t.mesero, t.cocina]) {
      const token = (await login(app, who)).token;
      await put(token, body).expect(403);
      await http()
        .delete(`/api/menu/products/${m.productId}/photo`)
        .set(bearer(token))
        .expect(403);
    }
    await http()
      .put(`/api/menu/products/${m.productId}/photo`)
      .attach('foto', body, 'a.jpg')
      .expect(401);
  });

  it('el administrador de otro restaurante no puede poner ni quitar la foto (404)', async () => {
    const other = await createTenant('OtroFotos');
    await createMenu(other);
    const intruder = (await login(app, other.admin)).token;
    await put(intruder, await photo('jpeg', 400, 300)).expect(404);
    await http()
      .delete(`/api/menu/products/${m.productId}/photo`)
      .set(bearer(intruder))
      .expect(404);
  });

  it('quitar la foto la deja en null; poner y quitar quedan en la auditoría', async () => {
    const res = await http()
      .delete(`/api/menu/products/${m.productId}/photo`)
      .set(bearer(admin))
      .expect(200);
    expect((res.body as Product).photo).toBeNull();
    const { db, pool } = ownerDb();
    try {
      const events = await db
        .select({ action: auditEvents.action })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.tenantId, t.tenantId),
            eq(auditEvents.entityId, m.productId),
          ),
        );
      const actions = events.map((e) => e.action);
      expect(actions.filter((a) => a === 'FOTO_CAMBIADA')).toHaveLength(3);
      expect(actions).toContain('FOTO_QUITADA');
    } finally {
      await pool.end();
    }
  });

  it('la ruta pública de fotos solo sirve nombres válidos: nada de rutas ni otros archivos', async () => {
    for (const bad of [
      '..%2F..%2F.env',
      '..%5C..%5C.env',
      'package.json',
      `${newId()}-s.png`,
      `${newId()}-x.webp`,
      `${newId()}-s.webp`, // válido pero no existe
    ])
      await http().get(`/api/public/fotos/${bad}`).expect(404);
  });
});
