import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp } from './app';

describe('límite de intentos de login por IP', () => {
  let app: INestApplication;
  const before = process.env.LOGIN_IP_LIMIT;

  beforeAll(async () => {
    process.env.LOGIN_IP_LIMIT = '3';
    app = await createTestApp();
  });
  afterAll(async () => {
    process.env.LOGIN_IP_LIMIT = before;
    await app.close();
  });

  it('pasado el límite, la misma IP recibe 429 en español con Retry-After, aunque cambie de usuario', async () => {
    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ username: `nadie${i}`, password: 'x' })
        .expect(401);
    }
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ username: 'otro.usuario', password: 'x' })
      .expect(429);
    expect(res.body.code).toBe('DEMASIADOS_INTENTOS');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    // Las demás rutas no se ven afectadas por el límite del login.
    await request(app.getHttpServer()).get('/api/health').expect(200);
  });
});
