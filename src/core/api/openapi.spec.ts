import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { OpenAPIObject } from '@nestjs/swagger';

/**
 * El contrato de la API (openapi.json, versionado en la raíz de pos-api) sale de las rutas y de sus
 * esquemas (@Body, @Responde). De él salen los tipos de la web (pos-web: npm run api:tipos).
 *
 *   npm run openapi     → reescribe openapi.json (ESCRIBIR_OPENAPI=1)
 *   npm test            → falla si la API cambió y nadie corrió `npm run openapi`
 *
 * No necesita la base ni el .env: arma la app sin iniciarla.
 */
const FILE = resolve(__dirname, '../../../openapi.json');
const FILLER: Record<string, string> = {
  DATABASE_URL: 'postgres://openapi@localhost:5432/openapi',
  MIGRATIONS_URL: 'postgres://openapi@localhost:5432/openapi',
  JWT_SECRET: 'contrato-openapi-sin-secretos-reales-0123456789',
};

let app: INestApplication;
let doc: OpenAPIObject;
let json: string;

beforeAll(async () => {
  for (const [k, v] of Object.entries(FILLER)) process.env[k] ??= v;
  const { Test } = await import('@nestjs/testing');
  // Se cargan después de los valores de relleno: la configuración se valida al cargar AppModule.
  const { AppModule } = await import('../../app.module.js');
  const { buildOpenApi, configureApp } = await import('../../app.setup.js');
  const { openApiJson } = await import('./openapi-file.js');
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  app = moduleRef.createNestApplication({ logger: false });
  configureApp(app, { CORS_ORIGINS: [], NODE_ENV: 'test' });
  doc = buildOpenApi(app);
  json = openApiJson(doc);
  if (process.env['ESCRIBIR_OPENAPI'] === '1') writeFileSync(FILE, json);
});
afterAll(() => app?.close());

describe('contrato de la API (OpenAPI)', () => {
  it('openapi.json está al día con la API (si no: npm run openapi)', () => {
    expect(existsSync(FILE), 'falta openapi.json: corre npm run openapi').toBe(
      true,
    );
    expect(
      readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n') === json,
      'openapi.json está desactualizado: corre npm run openapi',
    ).toBe(true);
  });

  it('cada ruta declara su respuesta: un esquema con nombre, un archivo o "sin contenido" (204)', () => {
    const problems: string[] = [];
    for (const [path, item] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(
        item as Record<string, { responses?: object }>,
      )) {
        const ok = Object.entries(op.responses ?? {}).filter(([s]) =>
          s.startsWith('2'),
        );
        if (ok.length === 0) {
          problems.push(`${method.toUpperCase()} ${path}: sin respuesta 2xx`);
          continue;
        }
        for (const [status, res] of ok) {
          const content = (
            res as { content?: Record<string, { schema?: object }> }
          ).content;
          if (status === '204') continue;
          const schema =
            content?.['application/json']?.schema ??
            content?.['image/webp']?.schema ??
            content?.['text/event-stream']?.schema;
          if (!schema)
            problems.push(
              `${method.toUpperCase()} ${path} ${status}: sin esquema`,
            );
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('los tipos de la web tienen nombre (componentes), no objetos sueltos', () => {
    const names = Object.keys(doc.components?.schemas ?? {});
    for (const n of [
      'MenuAdmin',
      'SessionResponse',
      'WaiterBootstrap',
      'PublicCarta',
      'ThemeView',
    ])
      expect(names, n).toContain(n);
  });
});
