import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/** Carga `.env` si existe, sin pisar variables que ya vengan del entorno. */
export function loadDotEnv(path = resolve(__dirname, '../../.env')): void {
  if (existsSync(path)) process.loadEnvFile(path);
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Falta la variable ${name} (ver .env.example)`);
  return value;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Las herramientas que BORRAN (reiniciar la base) solo corren contra una base local permitida.
 * Así un error de configuración nunca borra una base remota o con otro nombre.
 */
export function assertLocalDatabase(
  url: string,
  allowedNames: readonly string[],
): { database: string; user: string } {
  const u = new URL(url);
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (!LOCAL_HOSTS.has(u.hostname)) {
    throw new Error(
      `Por seguridad esta herramienta solo corre contra una base local (host: ${u.hostname})`,
    );
  }
  if (!allowedNames.includes(database)) {
    throw new Error(
      `Por seguridad esta herramienta solo corre contra ${allowedNames.join(' o ')} (base: ${database})`,
    );
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Esta herramienta no corre con NODE_ENV=production');
  }
  return { database, user: decodeURIComponent(u.username) };
}
