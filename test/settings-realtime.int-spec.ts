import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Realtime } from '../src/modules/realtime/realtime';
import {
  bearer,
  createTenant,
  createTestApp,
  login,
  type TestTenant,
} from './app';

describe('Ajustes del restaurante y avisos en tiempo real', () => {
  let app: INestApplication;
  let t: TestTenant;
  let admin: string;
  let cocina: string;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant('Ajustes');
    admin = (await login(app, t.admin)).token;
    cocina = (await login(app, t.cocina)).token;
  });
  afterAll(() => app.close());

  it('el administrador cambia los minutos de la cocina; la cocina los lee pero no los cambia', async () => {
    const now = await http()
      .get('/api/settings')
      .set(bearer(cocina))
      .expect(200);
    const body = { ...now.body, kdsDelayedMin: 5, kdsLateMin: 12 };
    await http()
      .put('/api/settings')
      .set(bearer(cocina))
      .send(body)
      .expect(403);
    const saved = await http()
      .put('/api/settings')
      .set(bearer(admin))
      .send(body)
      .expect(200);
    expect(saved.body).toMatchObject({ kdsDelayedMin: 5, kdsLateMin: 12 });
    const board = await http()
      .get('/api/kitchen')
      .set(bearer(cocina))
      .expect(200);
    expect(board.body.settings).toMatchObject({ delayedMin: 5, lateMin: 12 });
  });

  it('rechaza «atrasada» antes de «se demora»', async () => {
    const now = await http()
      .get('/api/settings')
      .set(bearer(admin))
      .expect(200);
    const res = await http()
      .put('/api/settings')
      .set(bearer(admin))
      .send({ ...now.body, kdsDelayedMin: 20, kdsLateMin: 10 })
      .expect(400);
    expect(JSON.stringify(res.body)).toMatch(/Atrasada/);
  });

  it('guardar ajustes avisa solo a las pantallas del mismo restaurante', async () => {
    const rt = app.get(Realtime);
    const mine: string[] = [];
    const other: string[] = [];
    const s1 = rt.stream(t.tenantId).subscribe((x) => mine.push(x));
    const s2 = rt
      .stream('00000000-0000-4000-8000-000000000000')
      .subscribe((x) => other.push(x));
    const now = await http()
      .get('/api/settings')
      .set(bearer(admin))
      .expect(200);
    await http()
      .put('/api/settings')
      .set(bearer(admin))
      .send(now.body)
      .expect(200);
    s1.unsubscribe();
    s2.unsubscribe();
    expect(mine).toEqual(['ajustes']);
    expect(other).toEqual([]);
  });

  it('GET /api/events pide sesión', async () => {
    await http().get('/api/events').expect(401);
  });
});
