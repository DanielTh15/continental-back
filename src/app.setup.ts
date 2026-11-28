import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Env } from './core/config/env';

/**
 * Lo que configura la app y que también deben tener las pruebas (el módulo de pruebas no corre main.ts).
 */
export function configureApp(
  app: INestApplication,
  env: Pick<Env, 'CORS_ORIGINS'>,
) {
  const express = app as NestExpressApplication;
  express.disable('x-powered-by');
  express.useBodyParser('json', { limit: '64kb' });
  app.enableCors({ origin: env.CORS_ORIGINS, credentials: true });
  app.enableShutdownHooks();
}
