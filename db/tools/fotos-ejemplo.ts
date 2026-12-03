/**
 * Fotos de ejemplo para la carta real: cada plato sin foto recibe la de su tipo de comida (perros,
 * hamburguesas, salchipapas…), las mismas de la demo (db/seeds/fotos). Si el nombre del plato habla
 * de otro tipo («Perro suizo», «Hamburguesa…»), usa esa. Cada plato guarda su propia copia, así cambiar
 * o quitar la foto de uno no toca a los demás.
 *
 * Se aplica UNA sola vez por restaurante (pos_meta.arranque_aplicado) y nunca pisa una foto que ya
 * exista. FOTOS_EJEMPLO=0 para no hacerlo.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import {
  type ProcessedImage,
  processImage,
} from '../../src/modules/media/images';
import { saveImage } from '../../src/modules/media/media';
import { crearAlmacenamiento } from '../../src/modules/media/storage';

const CARPETA = resolve(__dirname, '../seeds/fotos');

/** Tipos de comida con foto, de lo más específico a lo más general. */
export const TIPOS = [
  'suizos',
  'hamburguesas',
  'salchipapas',
  'patacones',
  'chuzos',
  'picadas',
  'maicitos',
  'perros',
  'carnes',
  'jugos',
  'bebidas',
] as const;
export type Tipo = (typeof TIPOS)[number];

const sinTildes = (t: string) =>
  t
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** La foto que le toca a un plato según su nombre y su categoría (null: ninguna). */
export function fotoPara(producto: string, categoria: string): Tipo | null {
  const nombre = sinTildes(producto);
  const singular = (t: Tipo) => t.replace(/es$|s$/, '');
  const porNombre = TIPOS.find(
    (t) => t !== 'bebidas' && t !== 'carnes' && nombre.includes(singular(t)),
  );
  if (porNombre) return porNombre;
  const cat = sinTildes(categoria);
  return TIPOS.find((t) => cat.includes(singular(t))) ?? null;
}

export async function ponerFotosEjemplo(
  ownerUrl: string,
  codigoCarta: string,
  mediaDir: string,
): Promise<number> {
  const c = new Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    await c.query(
      `create table if not exists pos_meta.arranque_aplicado (
         clave text primary key,
         aplicado_en timestamptz not null default now())`,
    );
    const ya = await c.query(
      'select 1 from pos_meta.arranque_aplicado where clave = $1',
      [`fotos:${codigoCarta}`],
    );
    if (ya.rowCount) return 0;

    const { rows } = await c.query<{
      id: string;
      producto: string;
      categoria: string;
    }>(
      `select p.id, p.name as producto, mc.name as categoria
         from pos.products p
         join pos.menu_categories mc on mc.id = p.category_id
         join pos.tenants t on t.id = p.tenant_id
        where t.public_code = $1 and p.photo_key is null`,
      [codigoCarta],
    );
    const almacen = crearAlmacenamiento({
      MEDIA_DRIVER: 'local',
      MEDIA_DIR: mediaDir,
    });
    const procesadas = new Map<Tipo, ProcessedImage>();
    let puestas = 0;
    for (const r of rows) {
      const tipo = fotoPara(r.producto, r.categoria);
      if (!tipo) continue;
      let img = procesadas.get(tipo);
      if (!img) {
        img = await processImage(
          readFileSync(resolve(CARPETA, `${tipo}.webp`)),
          'product',
        );
        procesadas.set(tipo, img);
      }
      const key = await saveImage(almacen, img);
      const u = await c.query(
        'update pos.products set photo_key = $2 where id = $1 and photo_key is null',
        [r.id, key],
      );
      puestas += u.rowCount ?? 0;
    }
    await c.query(
      'insert into pos_meta.arranque_aplicado (clave) values ($1)',
      [`fotos:${codigoCarta}`],
    );
    return puestas;
  } finally {
    await c.end();
  }
}
