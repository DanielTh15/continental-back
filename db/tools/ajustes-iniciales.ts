/**
 * Enciende los domicilios por WhatsApp del restaurante principal la primera vez que
 * llega DOMICILIOS_WHATSAPP. Después todo se maneja en Administración: como solo se aplica mientras el
 * restaurante no tiene número de WhatsApp, un reinicio nunca pisa lo que cambió el administrador.
 *
 *   DOMICILIOS_WHATSAPP=3001234567   (10 dígitos de Colombia, o con indicativo: 573001234567)
 *   DOMICILIOS_COSTO=4000            (costo general del domicilio, pesos; por defecto 4.000)
 *   DOMICILIOS_MINIMO=20000          (pedido mínimo, pesos; por defecto 20.000)
 */
import { Client } from 'pg';

export interface AjustesIniciales {
  whatsapp: string;
  costoCop: number;
  minimoCop: number;
}

const pesos = (v: string | undefined, porDefecto: number, nombre: string) => {
  if (v === undefined || v.trim() === '') return porDefecto;
  const n = Number(v.replace(/[.\s$]/g, ''));
  if (!Number.isInteger(n) || n < 0 || n > 2_000_000)
    throw new Error(`${nombre} debe ser un valor en pesos entre 0 y 2.000.000`);
  return n;
};

/** Lee las variables; sin DOMICILIOS_WHATSAPP no hay nada que aplicar (null). */
export function leerAjustesIniciales(
  env: NodeJS.ProcessEnv,
): AjustesIniciales | null {
  const crudo = env.DOMICILIOS_WHATSAPP?.replace(/[\s+()-]/g, '') ?? '';
  if (!crudo) return null;
  const whatsapp = /^3\d{9}$/.test(crudo) ? `57${crudo}` : crudo;
  if (!/^[0-9]{10,15}$/.test(whatsapp))
    throw new Error(
      'DOMICILIOS_WHATSAPP debe ser un celular (10 dígitos) o un número con indicativo',
    );
  return {
    whatsapp,
    costoCop: pesos(env.DOMICILIOS_COSTO, 4000, 'DOMICILIOS_COSTO'),
    minimoCop: pesos(env.DOMICILIOS_MINIMO, 20000, 'DOMICILIOS_MINIMO'),
  };
}

/** Devuelve true si los aplicó (el restaurante aún no tenía número de WhatsApp). */
export async function aplicarAjustesIniciales(
  ownerUrl: string,
  codigoCarta: string,
  a: AjustesIniciales,
): Promise<boolean> {
  const c = new Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    const r = await c.query(
      `update pos.tenant_settings ts
          set delivery_web_enabled = true,
              delivery_whatsapp = $2,
              delivery_fee_default_cop = $3,
              delivery_min_order_cop = $4
         from pos.tenants t
        where t.id = ts.tenant_id and t.public_code = $1 and ts.delivery_whatsapp is null`,
      [codigoCarta, a.whatsapp, a.costoCop, a.minimoCop],
    );
    return (r.rowCount ?? 0) > 0;
  } finally {
    await c.end();
  }
}

/**
 * Puntos Continental encendidos desde el primer día (PUNTOS=0 para no hacerlo). Solo crea las reglas
 * si el restaurante aún no las tiene: si el administrador los apaga, un reinicio no los vuelve a prender.
 */
export async function encenderPuntos(
  ownerUrl: string,
  codigoCarta: string,
): Promise<boolean> {
  const c = new Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    const r = await c.query(
      `insert into pos.loyalty_settings (tenant_id, enabled)
       select id, true from pos.tenants where public_code = $1
       on conflict (tenant_id) do nothing`,
      [codigoCarta],
    );
    return (r.rowCount ?? 0) > 0;
  } finally {
    await c.end();
  }
}

/**
 * Reservas encendidas desde el primer día (RESERVAS=0 para no hacerlo): así la carta pregunta
 * «¿Qué quieres hacer?» aunque los domicilios aún no tengan número. Se aplica UNA sola vez (queda
 * anotado en pos_meta.arranque_aplicado): si el administrador las apaga, un reinicio no las prende.
 */
export async function encenderReservas(
  ownerUrl: string,
  codigoCarta: string,
): Promise<boolean> {
  const c = new Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    await c.query('begin');
    await c.query(
      `create table if not exists pos_meta.arranque_aplicado (
         clave text primary key,
         aplicado_en timestamptz not null default now())`,
    );
    const nuevo = await c.query(
      `insert into pos_meta.arranque_aplicado (clave) values ($1) on conflict do nothing`,
      [`reservas:${codigoCarta}`],
    );
    let hecho = false;
    if ((nuevo.rowCount ?? 0) > 0) {
      const r = await c.query(
        `update pos.tenant_settings ts set reservations_enabled = true
           from pos.tenants t where t.id = ts.tenant_id and t.public_code = $1`,
        [codigoCarta],
      );
      hecho = (r.rowCount ?? 0) > 0;
    }
    await c.query('commit');
    return hecho;
  } catch (e) {
    await c.query('rollback').catch(() => undefined);
    throw e;
  } finally {
    await c.end();
  }
}
