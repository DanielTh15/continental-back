/**
 * Crea un super administrador (de plataforma) con una clave temporal al azar, que debe cambiar al
 * entrar por primera vez. La API no tiene pantalla para esto a propósito: se hace desde el servidor.
 *
 *   node --import tsx db/tools/crear-super.ts <usuario> "<Nombre completo>"
 *
 * Usa las mismas conexiones que el arranque de producción (MIGRATIONS_URL, o ADMIN_DATABASE_URL con
 * CLAVE_OWNER). Si el usuario ya existe, no cambia nada.
 */
import { randomInt } from 'node:crypto';
import { PasswordHasher } from '@nestjs/authentication';
import { sql } from 'drizzle-orm';
import { createDatabase } from '../../src/core/db/database';
import * as s from '../../src/core/db/schema';
import { newId } from '../../src/core/ids';
import { loadDotEnv } from './env';
import { resolverConexiones } from './produccion';

const USUARIO = /^[a-z0-9._-]{3,30}$/;
/** Sin letras ni números que se confunden (0/O, 1/l/I). */
const ALFABETO = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function claveTemporal(largo = 12): string {
  let c = '';
  while (!/[a-zA-Z]/.test(c) || !/\d/.test(c)) {
    c = Array.from(
      { length: largo },
      () => ALFABETO[randomInt(ALFABETO.length)],
    ).join('');
  }
  return c;
}

export async function crearSuper(
  ownerUrl: string,
  usuario: string,
  nombre: string,
  clave: string,
): Promise<boolean> {
  if (!USUARIO.test(usuario))
    throw new Error(
      'Usuario inválido: 3 a 30 letras minúsculas, números, punto, guion o guion bajo',
    );
  if (nombre.trim().length < 3) throw new Error('Falta el nombre completo');
  const { db, pool } = createDatabase(ownerUrl, 'pos-crear-super');
  try {
    const hay = await db
      .select({ id: s.users.id })
      .from(s.users)
      .where(sql`lower(${s.users.username}) = ${usuario}`);
    if (hay.length > 0) return false;
    await db.insert(s.users).values({
      id: newId(),
      username: usuario,
      fullName: nombre.trim(),
      passwordHash: await new PasswordHasher().hash(clave),
      isPlatformAdmin: true,
      mustChangePassword: true,
    });
    return true;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  loadDotEnv();
  const [usuario = '', ...resto] = process.argv.slice(2);
  const clave = claveTemporal();
  crearSuper(
    resolverConexiones(process.env).owner,
    usuario.toLowerCase(),
    resto.join(' '),
    clave,
  )
    .then((creado) =>
      console.log(
        creado
          ? `Super administrador creado. Usuario: ${usuario.toLowerCase()} · Clave temporal: ${clave} (la pide cambiar al entrar)`
          : `El usuario ${usuario.toLowerCase()} ya existe: no se cambió nada.`,
      ),
    )
    .catch((error: unknown) => {
      console.error(
        'No se pudo crear:',
        error instanceof Error ? error.message : error,
      );
      process.exitCode = 1;
    });
}
