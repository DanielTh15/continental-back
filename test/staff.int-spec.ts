import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  bearer,
  createTenant,
  createTestApp,
  login,
  type TestTenant,
} from './app';

describe('personal del restaurante (administrador)', () => {
  let app: INestApplication;
  let t: TestTenant;
  let admin: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Personal');
    admin = (await login(app, t.admin)).token;
  });
  afterAll(() => app.close());

  it('lista solo a su personal', async () => {
    const other = await createTenant('Vecino');
    const res = await http().get('/api/staff').set(bearer(admin)).expect(200);
    const names = res.body.map((s: { username: string }) => s.username);
    expect(names).toEqual(
      expect.arrayContaining([
        t.admin.username,
        t.cajero.username,
        t.mesero.username,
        t.cocina.username,
      ]),
    );
    expect(names).not.toContain(other.admin.username);
    expect(JSON.stringify(res.body)).not.toMatch(/scrypt|passwordHash/);
  });

  it('crea un mesero con clave temporal que debe cambiar al entrar', async () => {
    const username = `nueva.${Date.now()}`;
    const res = await http()
      .post('/api/staff')
      .set(bearer(admin))
      .send({
        username: ` ${username.toUpperCase()} `,
        fullName: 'Nueva Mesera',
        role: 'MESERO',
      })
      .expect(201);
    expect(res.body.member).toMatchObject({
      username,
      role: 'MESERO',
      isActive: true,
      mustChangePassword: true,
    });
    const s = await login(app, {
      username,
      password: res.body.temporaryPassword,
    });
    expect(s.body.session.user).toMatchObject({
      role: 'MESERO',
      mustChangePassword: true,
    });
  });

  it('no crea administradores ni usuarios repetidos; valida en español', async () => {
    const adm = await http()
      .post('/api/staff')
      .set(bearer(admin))
      .send({ username: 'otro.admin', fullName: 'Otro', role: 'ADMIN' })
      .expect(400);
    expect(JSON.stringify(adm.body.details)).toMatch(/cajero, mesero o cocina/);
    const dup = await http()
      .post('/api/staff')
      .set(bearer(admin))
      .send({
        username: t.mesero.username,
        fullName: 'Repetido',
        role: 'MESERO',
      })
      .expect(409);
    expect(dup.body).toMatchObject({ code: 'USUARIO_YA_EXISTE' });
  });

  it('cambiar el rol se aplica al instante y el token anterior deja de valer', async () => {
    const own = await createTenant('Rol');
    const ownAdmin = (await login(app, own.admin)).token;
    const meseroToken = (await login(app, own.mesero)).token;
    const res = await http()
      .patch(`/api/staff/${own.mesero.id}`)
      .set(bearer(ownAdmin))
      .send({ role: 'CAJERO' })
      .expect(200);
    expect(res.body.role).toBe('CAJERO');
    await http().get('/api/auth/me').set(bearer(meseroToken)).expect(401);
    const again = await login(app, own.mesero);
    expect(again.body.session.user.role).toBe('CAJERO');
  });

  it('desactivar y reactivar', async () => {
    const own = await createTenant('Activo');
    const ownAdmin = (await login(app, own.admin)).token;
    await http()
      .patch(`/api/staff/${own.cocina.id}`)
      .set(bearer(ownAdmin))
      .send({ isActive: false })
      .expect(200);
    await http().post('/api/auth/login').send(own.cocina).expect(401);
    await http()
      .patch(`/api/staff/${own.cocina.id}`)
      .set(bearer(ownAdmin))
      .send({ isActive: true })
      .expect(200);
    await login(app, own.cocina);
  });

  it('restablecer la clave: la anterior deja de servir y la nueva es temporal', async () => {
    const own = await createTenant('Reset');
    const ownAdmin = (await login(app, own.admin)).token;
    const res = await http()
      .post(`/api/staff/${own.cajero.id}/reset-password`)
      .set(bearer(ownAdmin))
      .expect(200);
    await http().post('/api/auth/login').send(own.cajero).expect(401);
    const s = await login(app, {
      username: own.cajero.username,
      password: res.body.temporaryPassword,
    });
    expect(s.body.session.user.mustChangePassword).toBe(true);
  });

  it('no puede tocarse a sí mismo, a un administrador ni a alguien de otro restaurante', async () => {
    const self = await http()
      .patch(`/api/staff/${t.admin.id}`)
      .set(bearer(admin))
      .send({ isActive: false })
      .expect(422);
    expect(self.body.code).toBe('NO_A_SI_MISMO');
    const other = await createTenant('Ajeno');
    const foreign = await http()
      .patch(`/api/staff/${other.mesero.id}`)
      .set(bearer(admin))
      .send({ isActive: false })
      .expect(404);
    expect(foreign.body.code).toBe('NO_ENCONTRADO');
    await http()
      .post(`/api/staff/${other.mesero.id}/reset-password`)
      .set(bearer(admin))
      .expect(404);
    await login(app, other.mesero); // sigue intacto
  });

  it('un id mal formado es 400 y un cuerpo vacío también', async () => {
    await http()
      .patch('/api/staff/no-es-un-uuid')
      .set(bearer(admin))
      .send({ isActive: false })
      .expect(400);
    const empty = await http()
      .patch(`/api/staff/${t.mesero.id}`)
      .set(bearer(admin))
      .send({})
      .expect(400);
    expect(JSON.stringify(empty.body.details)).toMatch(/No hay cambios/);
  });
});
