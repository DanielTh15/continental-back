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

describe('permisos por persona (Administración → Usuarios)', () => {
  let app: INestApplication;
  let t: TestTenant;
  let admin: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Permisos');
    admin = (await login(app, t.admin)).token;
  });
  afterAll(() => app.close());

  it('cada persona trae los permisos de su rol y los ve en su sesión', async () => {
    const res = await http().get('/api/staff').set(bearer(admin)).expect(200);
    const mesero = res.body.find((s: { id: string }) => s.id === t.mesero.id);
    expect(mesero.permissions).toMatchObject({
      mesas: true,
      reservas: true,
      caja: false,
      inventario: false,
    });
    expect(mesero.customized).toEqual([]);
    const s = await login(app, t.mesero);
    expect(
      (s.body.session.user as unknown as { permissions: object }).permissions,
    ).toMatchObject({ mesas: true, caja: false });
  });

  it('el catálogo dice qué permisos hay y cuáles trae cada rol', async () => {
    const res = await http()
      .get('/api/staff/permissions')
      .set(bearer(admin))
      .expect(200);
    expect(res.body.permissions.map((p: { key: string }) => p.key)).toContain(
      'inventario',
    );
    expect(res.body.roleDefaults.MESERO).toEqual(['mesas', 'reservas']);
  });

  it('encender un permiso abre esa zona al instante; apagarlo la cierra', async () => {
    const cocina = (await login(app, t.cocina)).token;
    await http().get('/api/inventory').set(bearer(cocina)).expect(403);

    const on = await http()
      .put(`/api/staff/${t.cocina.id}/permissions`)
      .set(bearer(admin))
      .send({ permissions: { inventario: true, cocina: false } })
      .expect(200);
    expect(on.body.permissions).toMatchObject({
      inventario: true,
      cocina: false,
    });
    expect(on.body.customized.sort()).toEqual(['cocina', 'inventario']);

    // Mismo token: los permisos se leen de la base en cada petición.
    await http().get('/api/inventory').set(bearer(cocina)).expect(200);
    await http().get('/api/kitchen').set(bearer(cocina)).expect(403);

    const back = await http()
      .put(`/api/staff/${t.cocina.id}/permissions`)
      .set(bearer(admin))
      .send({ reset: true })
      .expect(200);
    expect(back.body.customized).toEqual([]);
    await http().get('/api/inventory').set(bearer(cocina)).expect(403);
    await http().get('/api/kitchen').set(bearer(cocina)).expect(200);
  });

  it('a un cajero sin «Mesas y pedidos» no lo deja tomar pedidos, pero sí ver los de la caja', async () => {
    await http()
      .put(`/api/staff/${t.cajero.id}/permissions`)
      .set(bearer(admin))
      .send({ permissions: { mesas: false } })
      .expect(200);
    const cajero = (await login(app, t.cajero)).token;
    await http().get('/api/orders/open').set(bearer(cajero)).expect(200);
    await http()
      .post('/api/orders')
      .set(bearer(cajero))
      .set('Idempotency-Key', crypto.randomUUID())
      .send({})
      .expect(403);
    await http()
      .put(`/api/staff/${t.cajero.id}/permissions`)
      .set(bearer(admin))
      .send({ reset: true })
      .expect(200);
  });

  it('no puede cambiarse sus propios permisos ni los de otro administrador', async () => {
    await http()
      .put(`/api/staff/${t.admin.id}/permissions`)
      .set(bearer(admin))
      .send({ permissions: { caja: false } })
      .expect(422);
  });

  it('el personal no puede tocar permisos y una clave desconocida se rechaza', async () => {
    const cajero = (await login(app, t.cajero)).token;
    await http()
      .put(`/api/staff/${t.mesero.id}/permissions`)
      .set(bearer(cajero))
      .send({ permissions: { caja: true } })
      .expect(403);
    await http()
      .put(`/api/staff/${t.mesero.id}/permissions`)
      .set(bearer(admin))
      .send({ permissions: { usuarios: true } })
      .expect(400);
  });

  it('al cambiar el rol, los permisos vuelven a los del rol nuevo', async () => {
    await http()
      .put(`/api/staff/${t.mesero.id}/permissions`)
      .set(bearer(admin))
      .send({ permissions: { inventario: true } })
      .expect(200);
    const res = await http()
      .patch(`/api/staff/${t.mesero.id}`)
      .set(bearer(admin))
      .send({ role: 'CAJERO' })
      .expect(200);
    expect(res.body.customized).toEqual([]);
    expect(res.body.permissions).toMatchObject({
      caja: true,
      inventario: false,
    });
  });

  it('el super administrador cambia permisos a cualquiera, también a un administrador', async () => {
    const sup = (await login(app, await createPlatformAdmin())).token;
    const list = await http()
      .get(`/api/platform/tenants/${t.tenantId}/members`)
      .set(bearer(sup))
      .expect(200);
    expect(list.body.map((m: { id: string }) => m.id)).toContain(t.admin.id);

    const res = await http()
      .put(
        `/api/platform/tenants/${t.tenantId}/members/${t.admin.id}/permissions`,
      )
      .set(bearer(sup))
      .send({ permissions: { inventario: false } })
      .expect(200);
    expect(res.body.permissions.inventario).toBe(false);
    await http().get('/api/inventory').set(bearer(admin)).expect(403);
    // «Usuarios» siempre le queda al administrador: nadie se queda fuera.
    await http().get('/api/staff').set(bearer(admin)).expect(200);

    await http()
      .put(
        `/api/platform/tenants/${t.tenantId}/members/${t.admin.id}/permissions`,
      )
      .set(bearer(sup))
      .send({ reset: true })
      .expect(200);
    await http().get('/api/inventory').set(bearer(admin)).expect(200);

    // Un administrador no puede usar las rutas del super administrador.
    await http()
      .get(`/api/platform/tenants/${t.tenantId}/members`)
      .set(bearer(admin))
      .expect(403);
  });
});
