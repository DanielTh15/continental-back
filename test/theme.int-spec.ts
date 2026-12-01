import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  bearer,
  createTenant,
  createTestApp,
  login,
  type TestTenant,
} from './app';

describe('apariencia del restaurante', () => {
  let app: INestApplication;
  let t: TestTenant;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Tema');
  });
  afterAll(() => app.close());

  it('el administrador elige un tema; todo su personal lo recibe y no cambia el de otro restaurante', async () => {
    const other = await createTenant('OtroTema');
    const admin = (await login(app, t.admin)).token;
    const saved = await http()
      .put('/api/theme')
      .set(bearer(admin))
      .send({ preset: 'bosque', defaultMode: 'dark' })
      .expect(200);
    expect(saved.body).toMatchObject({
      preset: 'bosque',
      defaultMode: 'dark',
      version: 2,
    });

    const mesero = await login(app, t.mesero);
    expect(mesero.body.session).toMatchObject({
      theme: { preset: 'bosque', defaultMode: 'dark' },
    });
    const ajeno = await login(app, other.mesero);
    expect(ajeno.body.session).toMatchObject({
      theme: { preset: 'continental', defaultMode: 'light' },
    });
  });

  it('rechaza temas o modos que no existen', async () => {
    const admin = (await login(app, t.admin)).token;
    const res = await http()
      .put('/api/theme')
      .set(bearer(admin))
      .send({ preset: 'arcoiris', defaultMode: 'noche' })
      .expect(400);
    expect(JSON.stringify(res.body.details)).toMatch(
      /temas predefinidos|claro, oscuro/,
    );
  });

  it('guarda un color base propio, lo entrega al personal y lo quita al restaurar', async () => {
    const admin = (await login(app, t.admin)).token;
    const saved = await http()
      .put('/api/theme')
      .set(bearer(admin))
      .send({
        preset: 'continental',
        defaultMode: 'dark',
        customColor: '#1E88E5',
      })
      .expect(200);
    expect(saved.body).toMatchObject({ customColor: '#1e88e5' });
    const mesero = await login(app, t.mesero);
    expect(mesero.body.session).toMatchObject({
      theme: { customColor: '#1e88e5' },
    });
    await http()
      .put('/api/theme')
      .set(bearer(admin))
      .send({ preset: 'continental', defaultMode: 'dark', customColor: 'azul' })
      .expect(400);
    const reset = await http()
      .put('/api/theme')
      .set(bearer(admin))
      .send({ preset: 'continental', defaultMode: 'dark', customColor: null })
      .expect(200);
    expect(reset.body.customColor).toBeNull();
  });
});
