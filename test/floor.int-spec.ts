import type { INestApplication } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { auditEvents } from '../src/core/db/schema';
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

describe('salón, medios de pago y bootstrap del mesero', () => {
  let app: INestApplication;
  let t: TestTenant;
  let m: TestMenu;
  let admin: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Salon');
    m = await createMenu(t);
    admin = (await login(app, t.admin)).token;
  });
  afterAll(() => app.close());

  describe('salón', () => {
    it('crea varias mesas de una vez, en orden natural', async () => {
      const res = await http()
        .post('/api/floor/tables/bulk')
        .set(bearer(admin))
        .send({
          zoneId: m.zoneId,
          prefix: 'Mesa',
          from: 2,
          count: 10,
          seats: 4,
        })
        .expect(201);
      expect(res.body).toHaveLength(10);
      const floor = await http()
        .get('/api/floor')
        .set(bearer(admin))
        .expect(200);
      expect(
        floor.body.zones[0].tables.map((x: { label: string }) => x.label),
      ).toEqual(Array.from({ length: 11 }, (_, i) => `Mesa ${i + 1}`));
    });

    it('si alguna mesa ya existe no crea ninguna y dice cuáles', async () => {
      const res = await http()
        .post('/api/floor/tables/bulk')
        .set(bearer(admin))
        .send({
          zoneId: m.zoneId,
          prefix: 'mesa',
          from: 10,
          count: 5,
          seats: 2,
        })
        .expect(409);
      expect(res.body.message).toBe('Ya existen: Mesa 10, Mesa 11.');
      const floor = await http()
        .get('/api/floor')
        .set(bearer(admin))
        .expect(200);
      expect(floor.body.zones[0].tables).toHaveLength(11);
    });

    it('una zona con mesas activas no se desactiva; tampoco se pasan mesas a una zona inactiva', async () => {
      const res = await http()
        .patch(`/api/floor/zones/${m.zoneId}`)
        .set(bearer(admin))
        .send({ isActive: false })
        .expect(422);
      expect(res.body.code).toBe('ZONA_CON_MESAS');
      const terraza = await http()
        .post('/api/floor/zones')
        .set(bearer(admin))
        .send({ name: 'Terraza' })
        .expect(201);
      await http()
        .patch(`/api/floor/zones/${terraza.body.id}`)
        .set(bearer(admin))
        .send({ isActive: false })
        .expect(200);
      const move = await http()
        .patch(`/api/floor/tables/${m.tableId}`)
        .set(bearer(admin))
        .send({ zoneId: terraza.body.id })
        .expect(422);
      expect(move.body.code).toBe('ZONA_INACTIVA');
      const dup = await http()
        .post('/api/floor/zones')
        .set(bearer(admin))
        .send({ name: 'terraza' })
        .expect(409);
      expect(dup.body.message).toBe('Ya hay una zona con ese nombre.');
    });

    it('el mesero y la cocina no arman el salón', async () => {
      for (const who of [t.mesero, t.cocina, t.cajero]) {
        const token = (await login(app, who)).token;
        await http().get('/api/floor').set(bearer(token)).expect(403);
      }
    });

    it('guarda el plano del salón y el mesero lo recibe; rechaza mesas fuera del plano', async () => {
      const floor = await http()
        .get('/api/floor')
        .set(bearer(admin))
        .expect(200);
      const [a, b] = floor.body.zones.flatMap(
        (z: { tables: { id: string }[] }) => z.tables,
      );
      await http()
        .put('/api/floor/layout')
        .set(bearer(admin))
        .send({
          positions: [
            { id: a.id, posX: 10, posY: 20 },
            { id: b.id, posX: 60, posY: 40 },
          ],
        })
        .expect(200, { updated: 2 });
      await http()
        .put('/api/floor/layout')
        .set(bearer(admin))
        .send({ positions: [{ id: a.id, posX: 120, posY: 20 }] })
        .expect(400);
      const mesero = (await login(app, t.mesero)).token;
      await http()
        .put('/api/floor/layout')
        .set(bearer(mesero))
        .send({ positions: [{ id: a.id, posX: 1, posY: 1 }] })
        .expect(403);
      const boot = await http()
        .get('/api/bootstrap/mesero')
        .set(bearer(mesero))
        .expect(200);
      const seen = boot.body.zones
        .flatMap((z: { tables: { id: string }[] }) => z.tables)
        .find((x: { id: string }) => x.id === a.id);
      expect(seen).toMatchObject({ posX: 10, posY: 20 });
    });
  });

  describe('medios de pago', () => {
    it('cambiar la comisión queda en la auditoría', async () => {
      const nequi = await http()
        .post('/api/payment-methods')
        .set(bearer(admin))
        .send({ name: 'Nequi', feeBp: 150 })
        .expect(201);
      expect(nequi.body).toMatchObject({ isCash: false, feeBp: 150, sort: 1 });
      await http()
        .patch(`/api/payment-methods/${nequi.body.id}`)
        .set(bearer(admin))
        .send({ feeBp: 299 })
        .expect(200);
      const { db, pool } = ownerDb();
      try {
        const [e] = await db
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.tenantId, t.tenantId),
              eq(auditEvents.action, 'COMISION_CAMBIADA'),
            ),
          );
        expect(e).toMatchObject({
          before: { name: 'Nequi', feeBp: 150 },
          after: { feeBp: 299 },
        });
      } finally {
        await pool.end();
      }
    });

    it('el único efectivo activo no se desactiva; la comisión tiene tope', async () => {
      const res = await http()
        .patch(`/api/payment-methods/${m.cashId}`)
        .set(bearer(admin))
        .send({ isActive: false })
        .expect(422);
      expect(res.body.code).toBe('ULTIMO_EFECTIVO');
      const fee = await http()
        .post('/api/payment-methods')
        .set(bearer(admin))
        .send({ name: 'Usura', feeBp: 6000 })
        .expect(400);
      expect(fee.body.details).toEqual([
        'feeBp: La comisión no puede pasar de 50 %',
      ]);
    });
  });

  describe('bootstrap del mesero', () => {
    it('trae solo lo activo, sin costos ni datos de otros, con ETag', async () => {
      // Algo desactivado que NO debe llegar.
      await http()
        .patch(`/api/floor/tables/${m.tableId}`)
        .set(bearer(admin))
        .send({ isActive: false })
        .expect(200);
      const mesero = (await login(app, t.mesero)).token;
      const res = await http()
        .get('/api/bootstrap/mesero')
        .set(bearer(mesero))
        .expect(200);
      expect(res.headers.etag).toMatch(/^W\/"c\d+-t\d+"$/);
      expect(res.headers['cache-control']).toBe('private, no-cache');
      expect(res.body.menu.categories[0]).toMatchObject({
        name: 'PERROS',
        products: [
          {
            name: 'SENCILLO',
            variants: [{ name: 'Único', priceCop: 3700 }],
            modifierGroupIds: [m.groupId],
          },
        ],
      });
      const labels = res.body.zones.flatMap(
        (z: { tables: { label: string }[] }) => z.tables.map((x) => x.label),
      );
      expect(labels).not.toContain('Mesa 1');
      expect(labels).toContain('Mesa 2');
      expect(res.body.frequentProductIds).toEqual([]);
      expect(JSON.stringify(res.body)).not.toMatch(/isActive|tenantId|feeBp/);

      // Misma versión → 304 sin cuerpo.
      const again = await http()
        .get('/api/bootstrap/mesero')
        .set(bearer(mesero))
        .set('If-None-Match', res.headers.etag!)
        .expect(304);
      expect(again.text ?? '').toBe('');

      // Un cambio de precio cambia la versión.
      await http()
        .patch(`/api/menu/variants/${m.variantId}`)
        .set(bearer(admin))
        .send({ priceCop: 3900 })
        .expect(200);
      const changed = await http()
        .get('/api/bootstrap/mesero')
        .set(bearer(mesero))
        .set('If-None-Match', res.headers.etag!)
        .expect(200);
      expect(changed.headers.etag).not.toBe(res.headers.etag);
      expect(
        changed.body.menu.categories[0].products[0].variants[0].priceCop,
      ).toBe(3900);

      // Un cambio de tema también.
      await http()
        .put('/api/theme')
        .set(bearer(admin))
        .send({ preset: 'bosque', defaultMode: 'dark' })
        .expect(200);
      const themed = await http()
        .get('/api/bootstrap/mesero')
        .set(bearer(mesero))
        .set('If-None-Match', changed.headers.etag!)
        .expect(200);
      expect(themed.body.theme).toMatchObject({
        preset: 'bosque',
        defaultMode: 'dark',
      });
    });

    it('un producto agotado llega marcado; uno sin precio activo no llega', async () => {
      const cocina = (await login(app, t.cocina)).token;
      await http()
        .put(`/api/menu/products/${m.productId}/sold-out`)
        .set(bearer(cocina))
        .send({ soldOut: true })
        .expect(200);
      const prod = await http()
        .post('/api/menu/products')
        .set(bearer(admin))
        .send({
          categoryId: m.categoryId,
          name: 'SIN PRECIO',
          variants: [{ name: 'Único', priceCop: 100 }],
        })
        .expect(201);
      await http()
        .patch(`/api/menu/products/${prod.body.id}`)
        .set(bearer(admin))
        .send({ isActive: false })
        .expect(200);
      await http()
        .patch(`/api/menu/variants/${prod.body.variants[0].id}`)
        .set(bearer(admin))
        .send({ isActive: false })
        .expect(200);
      await http()
        .patch(`/api/menu/products/${prod.body.id}`)
        .set(bearer(admin))
        .send({ isActive: true })
        .expect(422);
      const cajero = (await login(app, t.cajero)).token;
      const res = await http()
        .get('/api/bootstrap/mesero')
        .set(bearer(cajero))
        .expect(200);
      const names = res.body.menu.categories[0].products.map(
        (p: { name: string; isSoldOut: boolean }) => `${p.name}:${p.isSoldOut}`,
      );
      expect(names).toEqual(['SENCILLO:true']);
    });

    it('la cocina no lo necesita (no toma pedidos)', async () => {
      const cocina = (await login(app, t.cocina)).token;
      await http().get('/api/bootstrap/mesero').set(bearer(cocina)).expect(403);
    });
  });
});
