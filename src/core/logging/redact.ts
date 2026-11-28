/**
 * Qué se oculta en los logs.
 *
 * El `redact` de Nest solo oculta nombres de campo EXACTOS (se le escapan `accessToken`,
 * `passwordHash` o `customerPhone`) y no revisa el texto de los mensajes. Aquí:
 *  1. un campo se oculta si ALGUNA PALABRA de su nombre es sensible (camelCase, snake_case o
 *     guiones): `customerPhone`, `password_hash`, `set-cookie`, `x-api-key`...;
 *  2. el TEXTO (mensajes y valores de texto) se limpia de teléfonos, correos, tokens JWT y
 *     credenciales `Bearer`.
 */

export const REDACTED = '[OCULTO]';

const SENSITIVE_WORDS = new Set([
  'password',
  'passwd',
  'pass',
  'pwd',
  'contrasena',
  'clave',
  'pin',
  'token',
  'secret',
  'authorization',
  'cookie',
  'hash',
  'phone',
  'telefono',
  'celular',
  'mobile',
  'address',
  'direccion',
  'email',
  'correo',
  'nit',
  'cedula',
  'apikey',
]);

/** Palabras de un nombre de campo: `customerPhone` → [customer, phone]; `x-api-key` → [x, api, key, apikey]. */
export function keyWords(key: string): string[] {
  const words = key
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  // Pares unidos ("api key" → "apikey", "access token" → "accesstoken").
  const joined = words.slice(1).map((w, i) => `${words[i]}${w}`);
  return [...words, ...joined];
}

export function isSensitiveKey(key: string): boolean {
  return keyWords(key).some((w) => SENSITIVE_WORDS.has(w));
}

const TEXT_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+/g, REDACTED], // JWT
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, REDACTED], // correo
  // Teléfonos: 7 a 15 dígitos (con espacios o guiones entre grupos), con o sin indicativo +57.
  // Sin puntos como separador: así los montos ($1.234.567) no se confunden con teléfonos.
  [
    /(?<![\w.,$])(?:\+\d{1,3}[\s-]?)?(?:\d[\s-]?){6,14}\d(?!\w|[.,]\d)/g,
    REDACTED,
  ],
];

export function redactText(text: string): string {
  let out = text;
  for (const [re, replacement] of TEXT_PATTERNS)
    out = out.replace(re, replacement);
  return out;
}

/** Copia del valor con lo sensible oculto. No modifica el original; tolera ciclos. */
export function redactValue(
  value: unknown,
  seen = new WeakSet<object>(),
): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactText(value.message),
      stack: value.stack ? redactText(value.stack) : undefined,
    };
  }
  if (Array.isArray(value)) return value.map((v) => redactValue(v, seen));
  if (value instanceof Date) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = isSensitiveKey(k) ? REDACTED : redactValue(v, seen);
  }
  return out;
}
