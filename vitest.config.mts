import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Las pruebas de integración usan SIEMPRE la base de pruebas (pos_test), nunca pos_dev.
const fileEnv = existsSync('.env')
  ? parseEnv(readFileSync('.env', 'utf8'))
  : {};
const pick = (name: string) => process.env[name] ?? fileEnv[name] ?? '';

export default defineConfig({
  // SWC emite la metadata de decoradores que necesita la inyección de dependencias de Nest.
  plugins: [swc.vite()],
  test: {
    globals: true,
    environment: 'node',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: [
            'src/**/*.spec.ts',
            'db/**/*.spec.ts',
            'scripts/**/*.spec.ts',
          ],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/**/*.int-spec.ts'],
          globalSetup: ['test/global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
          env: {
            NODE_ENV: 'test',
            DATABASE_URL: pick('TEST_DATABASE_URL'),
            MIGRATIONS_URL: pick('TEST_MIGRATIONS_URL'),
            CORS_ORIGINS: 'http://localhost:4200',
            // Las fotos de las pruebas van a una carpeta temporal, nunca a storage/.
            MEDIA_DIR: join(tmpdir(), 'pos-api-test-media'),
            // Secreto solo de pruebas (no es el del .env).
            JWT_SECRET: 'secreto-de-pruebas-de-32-bytes-o-mas-0123456789',
            // Las pruebas inician muchas sesiones desde la misma IP; el límite por IP se prueba aparte.
            LOGIN_IP_LIMIT: '10000',
          },
        },
      },
    ],
  },
});
