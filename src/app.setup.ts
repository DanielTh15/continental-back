import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Reflector } from '@nestjs/core';
import { ResponseContractInterceptor } from './core/api/responde';
import type { Env } from './core/config/env';

/** Todas las rutas cuelgan de /api (la web y la API comparten origen: /api/...). */
export const API_PREFIX = 'api';

/**
 * Lo que configura la app y que también deben tener las pruebas (el módulo de pruebas no corre main.ts).
 */
export function configureApp(
  app: INestApplication,
  env: Pick<Env, 'CORS_ORIGINS' | 'NODE_ENV'> &
    Partial<Pick<Env, 'TRUST_PROXY'>>,
) {
  const express = app as NestExpressApplication;
  express.disable('x-powered-by');
  express.set('trust proxy', env.TRUST_PROXY ?? 'loopback');
  express.useBodyParser('json', { limit: '64kb' });
  app.use(cookieParser());
  // La documentación (Swagger UI) usa scripts propios: la CSP estricta solo en producción, donde no se publica.
  app.use(
    helmet({
      contentSecurityPolicy: env.NODE_ENV === 'production' ? undefined : false,
    }),
  );
  app.setGlobalPrefix(API_PREFIX);
  app.enableCors({ origin: env.CORS_ORIGINS, credentials: true });
  app.enableShutdownHooks();
  if (env.NODE_ENV !== 'production') {
    // Cada respuesta se valida contra su contrato (@Responde): el OpenAPI y los tipos de la web
    // nunca se quedan atrás. En producción no se paga ese costo.
    app.useGlobalInterceptors(
      new ResponseContractInterceptor(app.get(Reflector)),
    );
    SwaggerModule.setup(`${API_PREFIX}/docs`, app, () => buildOpenApi(app), {
      jsonDocumentUrl: `${API_PREFIX}/docs-json`,
    });
  }
}

/** Contrato de la API (OpenAPI). Lo usan Swagger UI, los tipos de la web y la prueba de aislamiento. */
export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('POS Restaurante API')
    .setDescription(
      'API del POS de restaurante. Errores: { code, message, details?, requestId }.',
    )
    .setVersion('1')
    .addBearerAuth()
    .build();
  return SwaggerModule.createDocument(app, config);
}
