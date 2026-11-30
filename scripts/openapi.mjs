// npm run openapi: reescribe openapi.json corriendo la prueba del contrato en modo escritura
// (Vitest con SWC, que emite la metadata de decoradores que Nest necesita; tsx no la emite).
import { execFileSync } from 'node:child_process';

process.env.ESCRIBIR_OPENAPI = '1';
execFileSync(
  'npx',
  ['vitest', 'run', '--project', 'unit', 'src/core/api/openapi.spec.ts'],
  {
    stdio: 'inherit',
    shell: true,
  },
);
console.log('openapi.json actualizado. En pos-web: npm run api:tipos');
