import { ConsoleLogger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import type { Env } from './core/config/env';

async function bootstrap() {
  const production = process.env.NODE_ENV === 'production';
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    // JSON a stdout en producción; legible en desarrollo. Claves, tokens y datos personales se ocultan.
    logger: new ConsoleLogger({
      json: production,
      colors: !production,
      logLevels: production
        ? ['log', 'warn', 'error', 'fatal']
        : ['log', 'warn', 'error', 'fatal', 'debug'],
      redact: [
        'password',
        'pin',
        'authorization',
        'cookie',
        'token',
        'refreshToken',
        'phone',
        'address',
      ],
    }),
  });
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  configureApp(app, {
    CORS_ORIGINS: config.get('CORS_ORIGINS', { infer: true }),
  });
  await app.listen(config.get('PORT', { infer: true }));
}
void bootstrap();
