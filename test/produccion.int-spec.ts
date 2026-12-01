import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

/** En producción no se publica la documentación y las cabeceras de seguridad están puestas. */
describe('Producción: lo que no debe quedar expuesto', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, {
      CORS_ORIGINS: ['https://pos.ejemplo.co'],
      NODE_ENV: 'production',
    });
    await app.init();
  });
  afterAll(() => app.close());

  it('no hay Swagger ni el contrato en JSON', async () => {
    await http().get('/api/docs').expect(404);
    await http().get('/api/docs-json').expect(404);
  });

  it('cabeceras de seguridad, sin «x-powered-by» y CORS solo para el origen propio', async () => {
    const res = await http()
      .get('/api/auth/me')
      .set('Origin', 'https://otro.sitio');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['content-security-policy']).toMatch(
      /default-src 'self'/,
    );
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const ok = await http()
      .get('/api/auth/me')
      .set('Origin', 'https://pos.ejemplo.co');
    expect(ok.headers['access-control-allow-origin']).toBe(
      'https://pos.ejemplo.co',
    );
  });

  it('los errores no muestran detalles internos', async () => {
    const res = await http().get('/api/orders/no-es-uuid').expect(401);
    expect(JSON.stringify(res.body)).not.toMatch(
      /stack|node_modules|drizzle|SELECT/i,
    );
  });
});
