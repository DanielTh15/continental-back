/**
 * Personas extra que el arranque de producción crea si faltan (variable USUARIOS_EXTRA), por ejemplo
 * los usuarios de prueba de cada rol o otro super administrador:
 *
 *   USUARIOS_EXTRA=cristian.doria:Cristian Doria:SUPER,cajero:Cajera de prueba:CAJERO,mesero:Mesera de prueba:MESERO
 *
 * Cada una entra con ADMIN_CLAVE_INICIAL y debe cambiarla la primera vez. Las que ya existen no se tocan
 * (ni su clave ni su rol): quitar a alguien de la lista no lo borra.
 */
import { PasswordHasher } from '@nestjs/authentication';
import { asc, eq, sql } from 'drizzle-orm';
import { createDatabase } from '../../src/core/db/database';
import * as s from '../../src/core/db/schema';
import { newId } from '../../src/core/ids';

export type RolExtra = s.Role | 'SUPER';

export interface UsuarioExtra {
  username: string;
  fullName: string;
  rol: RolExtra;
}

const ROLES: readonly RolExtra[] = [
  'SUPER',
  'ADMIN',
  'CAJERO',
  'MESERO',
  'COCINA',
];
const USUARIO = /^[a-z0-9._-]{3,30}$/;

/** "usuario:Nombre completo:ROL, …" → lista. Un elemento mal escrito detiene el arranque con el motivo. */
export function leerUsuariosExtra(texto: string | undefined): UsuarioExtra[] {
  if (!texto?.trim()) return [];
  return texto
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((item) => {
      const [usuario = '', nombre = '', rol = ''] = item
        .split(':')
        .map((p) => p.trim());
      const username = usuario.toLowerCase();
      const r = rol.toUpperCase() as RolExtra;
      if (!USUARIO.test(username) || nombre.length < 3 || !ROLES.includes(r))
        throw new Error(
          `USUARIOS_EXTRA: «${item}» debe ser usuario:Nombre completo:ROL (ROL = ${ROLES.join(', ')})`,
        );
      return { username, fullName: nombre, rol: r };
    });
}

/** Crea las que falten en el restaurante de la carta principal. Devuelve los usuarios creados. */
export async function crearUsuariosExtra(
  ownerUrl: string,
  lista: readonly UsuarioExtra[],
  opciones: { clave: string; codigoCarta: string; hasher?: PasswordHasher },
): Promise<string[]> {
  if (lista.length === 0) return [];
  if (opciones.clave.length < 10)
    throw new Error('ADMIN_CLAVE_INICIAL debe tener 10 caracteres o más');
  const { db, pool } = createDatabase(ownerUrl, 'pos-usuarios-extra');
  try {
    const [rest] = await db
      .select({ tenantId: s.tenants.id, branchId: s.branches.id })
      .from(s.tenants)
      .innerJoin(s.branches, eq(s.branches.tenantId, s.tenants.id))
      .where(eq(s.tenants.publicCode, opciones.codigoCarta))
      .orderBy(asc(s.branches.createdAt))
      .limit(1);
    const hash = await (opciones.hasher ?? new PasswordHasher()).hash(
      opciones.clave,
    );
    const creados: string[] = [];
    await db.transaction(async (tx) => {
      for (const u of lista) {
        const hay = await tx
          .select({ id: s.users.id })
          .from(s.users)
          .where(sql`lower(${s.users.username}) = ${u.username}`);
        if (hay.length > 0) continue;
        if (u.rol !== 'SUPER' && !rest)
          throw new Error(
            `No hay restaurante con la carta «${opciones.codigoCarta}» para ${u.username}`,
          );
        const userId = newId();
        await tx.insert(s.users).values({
          id: userId,
          username: u.username,
          fullName: u.fullName,
          passwordHash: hash,
          isPlatformAdmin: u.rol === 'SUPER',
          mustChangePassword: true,
        });
        if (u.rol !== 'SUPER' && rest)
          await tx.insert(s.memberships).values({
            userId,
            tenantId: rest.tenantId,
            branchId: rest.branchId,
            role: u.rol,
          });
        creados.push(u.username);
      }
    });
    return creados;
  } finally {
    await pool.end();
  }
}
