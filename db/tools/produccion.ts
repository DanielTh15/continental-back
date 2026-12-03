/**
 * Arranque de producción (lo corre el contenedor cada vez que inicia):
 *
 *   1. Con ADMIN_DATABASE_URL (el usuario administrador que da el proveedor de Postgres): crea los roles
 *      pos_owner y pos_app si faltan y les pone la clave de CLAVE_OWNER y CLAVE_APP.
 *   2. Aplica las migraciones pendientes con pos_owner.
 *   3. Si la base no tiene ningún restaurante, crea el restaurante real (Continental) con la carta del
 *      Excel, un salón, las estaciones, los medios de pago y dos personas: «super» (super administrador)
 *      y «admin» (administrador), con la clave ADMIN_CLAVE_INICIAL, que deben cambiar al entrar.
 *   4. Arranca la API (node dist/main) con pos_app.
 *
 * Nunca borra nada y se puede correr las veces que sea: lo que ya existe no se toca.
 * `--solo-preparar` hace 1 a 3 y no arranca la API.
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PasswordHasher } from '@nestjs/authentication';
import { Client } from 'pg';
import { createDatabase } from '../../src/core/db/database';
import { newId } from '../../src/core/ids';
import { processImage } from '../../src/modules/media/images';
import { saveImage } from '../../src/modules/media/media';
import { crearAlmacenamiento } from '../../src/modules/media/storage';
import { readCartaJson } from '../seeds/carta/load-carta';
import { sembrarRestaurante } from '../seeds/restaurante';
import { loadDotEnv } from './env';
import {
  aplicarAjustesIniciales,
  encenderPuntos,
  encenderReservas,
  leerAjustesIniciales,
} from './ajustes-iniciales';
import { ponerFotosEjemplo } from './fotos-ejemplo';
import { runMigrations } from './migrate';
import { crearUsuariosExtra, leerUsuariosExtra } from './usuarios-extra';

export const ROL_DUENO = 'pos_owner';
export const ROL_APP = 'pos_app';
const LOGO_MARCA = resolve(__dirname, '../seeds/marca/logo.webp');

/** La misma conexión con otro usuario y otra clave. */
export function conUsuario(
  url: string,
  user: string,
  password: string,
): string {
  const u = new URL(url);
  u.username = encodeURIComponent(user);
  u.password = encodeURIComponent(password);
  return u.toString();
}

export interface Conexiones {
  /** Usuario administrador del proveedor (solo para crear los roles). */
  admin: string | null;
  owner: string;
  app: string;
}

/**
 * De dónde salen las conexiones: DATABASE_URL y MIGRATIONS_URL si vienen escritas; si no, se arman con
 * ADMIN_DATABASE_URL y las claves CLAVE_OWNER y CLAVE_APP.
 */
export function resolverConexiones(env: NodeJS.ProcessEnv): Conexiones {
  const admin = env.ADMIN_DATABASE_URL || null;
  const clave = (nombre: string) => {
    const v = env[nombre];
    if (!v || v.length < 16)
      throw new Error(
        `Falta ${nombre} (16 caracteres o más) para armar la conexión`,
      );
    return v;
  };
  const owner =
    env.MIGRATIONS_URL ||
    (admin ? conUsuario(admin, ROL_DUENO, clave('CLAVE_OWNER')) : null);
  const app =
    env.DATABASE_URL ||
    (admin ? conUsuario(admin, ROL_APP, clave('CLAVE_APP')) : null);
  if (!owner || !app)
    throw new Error(
      'Faltan las conexiones: pon DATABASE_URL y MIGRATIONS_URL, o ADMIN_DATABASE_URL con CLAVE_OWNER y CLAVE_APP',
    );
  return { admin, owner, app };
}

/** Crea (o actualiza la clave de) pos_owner y pos_app. pos_app nunca salta RLS. */
export async function prepararRoles(
  adminUrl: string,
  claves: { owner: string; app: string },
): Promise<void> {
  const db = new URL(adminUrl).pathname.replace(/^\//, '');
  const c = new Client({ connectionString: adminUrl });
  await c.connect();
  try {
    for (const [rol, clave, extra] of [
      [ROL_DUENO, claves.owner, ''],
      [ROL_APP, claves.app, ' nobypassrls'],
    ] as const) {
      const lit = (await c.query('select quote_literal($1) as q', [clave]))
        .rows[0].q as string;
      const existe = await c.query(
        'select 1 from pg_roles where rolname = $1',
        [rol],
      );
      await c.query(
        `${existe.rowCount ? 'alter' : 'create'} role ${rol} login nosuperuser${extra} password ${lit}`,
      );
    }
    const ident = (
      await c.query('select quote_ident($1) as q', [decodeURIComponent(db)])
    ).rows[0].q as string;
    await c.query(`grant connect, create on database ${ident} to ${ROL_DUENO}`);
    await c.query(`grant connect on database ${ident} to ${ROL_APP}`);
  } finally {
    await c.end();
  }
}

export interface ArranqueRestaurante {
  creado: boolean;
  productos: number;
  mesas: number;
}

/** Crea el restaurante real si la base no tiene ninguno. */
export async function crearRestauranteReal(
  ownerUrl: string,
  opciones: {
    claveInicial: string;
    codigoCarta: string;
    /** Carpeta de las fotos (MEDIA_DIR): ahí queda el logo de la marca. */
    mediaDir: string;
    nombre: string;
    mesas: number;
    hasher?: PasswordHasher;
  },
): Promise<ArranqueRestaurante> {
  const { db, pool } = createDatabase(ownerUrl, 'pos-produccion');
  try {
    const hay = await pool.query('select count(*)::int as n from pos.tenants');
    if (hay.rows[0].n > 0) return { creado: false, productos: 0, mesas: 0 };
    if (opciones.claveInicial.length < 10)
      throw new Error('ADMIN_CLAVE_INICIAL debe tener 10 caracteres o más');
    const passwordHash = await (opciones.hasher ?? new PasswordHasher()).hash(
      opciones.claveInicial,
    );
    // El logo de la marca (sin fondo) en la carta desde el primer día; se cambia en Apariencia.
    const logoKey = await saveImage(
      crearAlmacenamiento({
        MEDIA_DRIVER: 'local',
        MEDIA_DIR: opciones.mediaDir,
      }),
      await processImage(await readFile(LOGO_MARCA), 'logo'),
    );
    const r = await db.transaction((tx) =>
      sembrarRestaurante(tx, {
        tenantId: newId(),
        branchId: newId(),
        name: opciones.nombre,
        legalName: opciones.nombre,
        publicCode: opciones.codigoCarta,
        logoKey,
        personas: [
          {
            username: 'super',
            fullName: 'Super administrador',
            role: null,
            platformAdmin: true,
          },
          {
            username: 'admin',
            fullName: 'Administrador',
            role: 'ADMIN',
            platformAdmin: false,
          },
        ],
        passwordHash,
        mustChangePassword: true,
        carta: readCartaJson(),
        zonas: [
          {
            name: 'Salón',
            mesas: Array.from({ length: opciones.mesas }, (_, i) => i + 1),
          },
        ],
      }),
    );
    return { creado: true, productos: r.products, mesas: r.tables };
  } finally {
    await pool.end();
  }
}

async function main() {
  loadDotEnv();
  const env = process.env;
  const cx = resolverConexiones(env);
  if (cx.admin && env.CLAVE_OWNER && env.CLAVE_APP) {
    await prepararRoles(cx.admin, {
      owner: env.CLAVE_OWNER,
      app: env.CLAVE_APP,
    });
    console.log('Roles de la base listos (pos_owner, pos_app).');
  }
  await runMigrations(cx.owner);
  console.log('Migraciones aplicadas.');
  const codigoCarta = (env.CARTA_PRINCIPAL || 'continental')
    .trim()
    .toLowerCase();
  const r = await crearRestauranteReal(cx.owner, {
    claveInicial: env.ADMIN_CLAVE_INICIAL ?? '',
    codigoCarta,
    mediaDir: env.MEDIA_DIR || 'storage/media',
    nombre: env.NOMBRE_RESTAURANTE || 'CONTINENTAL',
    mesas: Math.min(Math.max(Number(env.MESAS_INICIALES) || 10, 0), 100),
  });
  console.log(
    r.creado
      ? `Restaurante creado: ${r.productos} productos y ${r.mesas} mesas. Usuarios «super» y «admin» con la clave inicial (piden cambiarla al entrar).`
      : 'La base ya tiene restaurante: no se cambió nada.',
  );
  const extra = await crearUsuariosExtra(
    cx.owner,
    leerUsuariosExtra(env.USUARIOS_EXTRA),
    {
      clave: env.ADMIN_CLAVE_INICIAL ?? '',
      codigoCarta,
    },
  );
  if (extra.length > 0)
    console.log(
      `Usuarios creados con la clave inicial (piden cambiarla al entrar): ${extra.join(', ')}.`,
    );
  if (
    (env.PUNTOS ?? '1').trim() !== '0' &&
    (await encenderPuntos(cx.owner, codigoCarta))
  )
    console.log(
      'Puntos Continental encendidos (el botón «Regístrate» aparece en la carta).',
    );
  if (
    (env.RESERVAS ?? '1').trim() !== '0' &&
    (await encenderReservas(cx.owner, codigoCarta))
  )
    console.log(
      'Reservas encendidas (la carta pregunta «¿Qué quieres hacer?» al entrar).',
    );
  if ((env.FOTOS_EJEMPLO ?? '1').trim() !== '0') {
    const fotos = await ponerFotosEjemplo(
      cx.owner,
      codigoCarta,
      env.MEDIA_DIR || 'storage/media',
    );
    if (fotos > 0) console.log(`Fotos de ejemplo puestas en ${fotos} platos.`);
  }
  const ajustes = leerAjustesIniciales(env);
  if (
    ajustes &&
    (await aplicarAjustesIniciales(cx.owner, codigoCarta, ajustes))
  )
    console.log(
      `Domicilios por WhatsApp encendidos (${ajustes.whatsapp}, domicilio ${ajustes.costoCop}, mínimo ${ajustes.minimoCop}).`,
    );
  if (process.argv.includes('--solo-preparar')) return;

  const api = spawn(process.execPath, [resolve(__dirname, '../../dist/main')], {
    stdio: 'inherit',
    env: { ...env, DATABASE_URL: cx.app, CARTA_PRINCIPAL: codigoCarta },
  });
  for (const sig of ['SIGTERM', 'SIGINT'] as const)
    process.on(sig, () => api.kill(sig));
  api.on('exit', (code) => process.exit(code ?? 1));
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(
      'No se pudo arrancar en producción:',
      error instanceof Error ? error.message : error,
    );
    process.exit(1);
  });
}
