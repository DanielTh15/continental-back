import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import type { Env } from './core/config/env';
import { createPosLogger } from './core/logging/pos-logger';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    // JSON a stdout en producción; legible en desarrollo. Claves, tokens, teléfonos, direcciones y
    // correos se ocultan, también dentro del texto de los mensajes (core/logging/redact.ts).
    logger: createPosLogger(process.env.NODE_ENV === 'production'),
  });
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  configureApp(app, {
    CORS_ORIGINS: config.get('CORS_ORIGINS', { infer: true }),
    NODE_ENV: config.get('NODE_ENV', { infer: true }),
    TRUST_PROXY: config.get('TRUST_PROXY', { infer: true }),
  });
  await app.listen(config.get('PORT', { infer: true }));
}
void bootstrap();
