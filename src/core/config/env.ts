import { z } from 'zod';
import { MEDIA_DRIVERS } from '../../modules/media/storage';

const postgresUrl = z
  .string()
  .url()
  .refine(
    (v) => /^postgres(ql)?:\/\//.test(v),
    'Debe ser una cadena postgresql://',
  );

/** Variables de entorno de la API. Si falta o sobra algo inválido, la API no arranca. */
export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** Conexión de la API: rol pos_app (no dueño de las tablas). */
  DATABASE_URL: postgresUrl,
  /** Firma de los tokens de acceso (HS256): 32 bytes o más. */
  JWT_SECRET: z
    .string()
    .refine(
      (v) => Buffer.byteLength(v, 'utf8') >= 32 && !v.startsWith('CAMBIAR'),
      'Debe tener 32 bytes o más y no ser el valor de ejemplo',
    ),
  /** Dónde se guardan las fotos: "local" (MEDIA_DIR). Un bucket se agrega en media/storage.ts. */
  MEDIA_DRIVER: z.enum(MEDIA_DRIVERS).default('local'),
  /** Carpeta de las fotos con MEDIA_DRIVER=local (relativa a donde corre la API). Ignorada por git. */
  MEDIA_DIR: z.string().min(1).default('storage/media'),
  /**
   * Código de la carta del restaurante principal (ej. «continental»): es la pantalla de inicio de la
   * app para quien no ha iniciado sesión. Sin él, el inicio es el inicio de sesión.
   */
  CARTA_PRINCIPAL: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Código de carta inválido')
    .optional(),
  /**
   * Proxies en los que se confía para leer la IP real del cliente (X-Forwarded-For): un número de saltos
   * o una lista de Express (`loopback`, `uniquelocal`…). Sin él, solo localhost. Detrás de Caddy en
   * Docker o Railway: `loopback,linklocal,uniquelocal`.
   */
  TRUST_PROXY: z
    .string()
    .trim()
    .default('loopback')
    .transform((v) => (/^\d+$/.test(v) ? Number(v) : v)),
  /** Orígenes permitidos para el navegador, separados por coma. */
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:4200')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Configuración inválida (revisa .env): ${detail}`);
  }
  return parsed.data;
}
