import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
// Vitest fija el entorno de pruebas (test.env: pos_test) antes de cargar este archivo.
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

describe('API: salud y formato de errores (HTTP)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { CORS_ORIGINS: ['http://localhost:4200'] });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health responde 200 sin tocar la base', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('GET /ready confirma que la base responde', async () => {
    const res = await request(app.getHttpServer()).get('/ready').expect(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.info.database.status).toBe('up');
  });

  it('una ruta que no existe devuelve el formato de error en español con el id de la petición', async () => {
    const res = await request(app.getHttpServer())
      .get('/no-existe')
      .set('X-Request-Id', 'prueba-abc-123')
      .expect(404);
    expect(res.body).toEqual({
      code: 'NO_ENCONTRADO',
      message: 'No encontramos lo que buscas.',
      requestId: 'prueba-abc-123',
    });
    expect(res.headers['x-request-id']).toBe('prueba-abc-123');
  });

  it('un X-Request-Id inválido se reemplaza (no se refleja lo que mande el cliente)', async () => {
    const res = await request(app.getHttpServer())
      .get('/health')
      .set('X-Request-Id', '<script>')
      .expect(200);
    expect(res.headers['x-request-id']).not.toBe('<script>');
  });

  it('CORS solo para los orígenes configurados', async () => {
    const ok = await request(app.getHttpServer())
      .get('/health')
      .set('Origin', 'http://localhost:4200');
    expect(ok.headers['access-control-allow-origin']).toBe(
      'http://localhost:4200',
    );
    const other = await request(app.getHttpServer())
      .get('/health')
      .set('Origin', 'https://sitio-ajeno.com');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rechaza cuerpos de más de 64 KB', async () => {
    const res = await request(app.getHttpServer())
      .post('/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ x: 'a'.repeat(70_000) }));
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('DEMASIADO_GRANDE');
  });
});
