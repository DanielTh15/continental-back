import type { OpenAPIObject } from '@nestjs/swagger';

/** Claves ordenadas: el archivo cambia solo cuando cambia el contrato, no por el orden de lectura. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sorted((value as Record<string, unknown>)[k])]),
    );
  return value;
}

/** El contrato tal como se guarda en openapi.json (estable y con salto de línea final). */
export function openApiJson(doc: OpenAPIObject): string {
  return `${JSON.stringify(sorted(doc), null, 2)}\n`;
}
