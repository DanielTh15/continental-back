/**
 * Importa las fotos de la diseñadora a la carta de un restaurante (SOLO base local: pos_dev, o pos_test para probarlo).
 *
 *   npm run fotos:importar                       (carpeta ../marca, restaurante "demo")
 *   npm run fotos:importar -- --carpeta D:/marca --codigo demo --reemplazar
 *
 * En la carpeta:
 *   logo.(svg|png|webp|jpg)      → logo de la carta
 *   portada.(jpg|png|webp)       → foto grande de la portada
 *   fotos/<producto>.(jpg|png|webp) → foto de cada producto, por su nombre (ver fotos-match.ts)
 *
 * Cada foto pasa por la misma validación y conversión que una subida desde la app (WebP en dos
 * tamaños, sin metadatos). No pisa la foto que un producto ya tenga, salvo con --reemplazar.
 * Al final dice qué archivos no encontraron su producto y por qué.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { and, eq } from 'drizzle-orm';
import { assertLocalDatabase, loadDotEnv, requireEnv } from '../db/tools/env';
import { createDatabase } from '../src/core/db/database';
import * as s from '../src/core/db/schema';
import {
  type ImageClass,
  InvalidImageError,
  processImage,
} from '../src/modules/media/images';
import { saveImage } from '../src/modules/media/media';
import {
  crearAlmacenamiento,
  MEDIA_DRIVERS,
  type MediaDriver,
} from '../src/modules/media/storage';
import {
  fileKey,
  matchPhotos,
  type MatchProduct,
  PHOTO_EXTENSIONS,
} from './fotos-match';

const API_ROOT = resolve(__dirname, '..');

function findSpecial(dir: string, name: string, svg: boolean): string | null {
  if (!existsSync(dir)) return null;
  const exts = svg ? ['.svg', ...PHOTO_EXTENSIONS] : PHOTO_EXTENSIONS;
  for (const ext of exts) {
    const hit = readdirSync(dir).find(
      (f) => f.toLowerCase() === `${name}${ext}`,
    );
    if (hit) return join(dir, hit);
  }
  return null;
}

async function main() {
  const { values } = parseArgs({
    options: {
      carpeta: { type: 'string', default: resolve(API_ROOT, '../marca') },
      codigo: { type: 'string', default: 'demo' },
      reemplazar: { type: 'boolean', default: false },
    },
  });
  loadDotEnv();
  const url = requireEnv('MIGRATIONS_URL');
  const { database } = assertLocalDatabase(url, ['pos_dev', 'pos_test']);
  // El mismo almacenamiento que usa la API (local o, más adelante, un bucket).
  const mediaDir = process.env.MEDIA_DIR ?? 'storage/media';
  const driver = (process.env.MEDIA_DRIVER ?? 'local') as MediaDriver;
  if (!MEDIA_DRIVERS.includes(driver))
    throw new Error(`MEDIA_DRIVER desconocido: ${driver}`);
  const almacenamiento = crearAlmacenamiento({
    MEDIA_DRIVER: driver,
    MEDIA_DIR: isAbsolute(mediaDir) ? mediaDir : resolve(API_ROOT, mediaDir),
  });
  const folder = resolve(values.carpeta);
  if (!existsSync(folder))
    throw new Error(
      `No existe la carpeta ${folder}. Crea marca/ con logo, portada y fotos/ (ver el inicio de este script).`,
    );

  const { db, pool } = createDatabase(url, 'pos-fotos');
  try {
    const [tenant] = await db
      .select({
        id: s.tenants.id,
        name: s.tenants.name,
        logoKey: s.tenants.logoKey,
        coverKey: s.tenants.coverKey,
      })
      .from(s.tenants)
      .where(eq(s.tenants.publicCode, values.codigo));
    if (!tenant)
      throw new Error(
        `No hay un restaurante con el código "${values.codigo}" en ${database}.`,
      );

    const convert = async (path: string, kind: ImageClass) => {
      try {
        return await saveImage(
          almacenamiento,
          await processImage(readFileSync(path), kind, {
            allowSvg: kind === 'logo',
          }),
        );
      } catch (error) {
        if (error instanceof InvalidImageError) {
          console.warn(
            `  ✗ ${path}: no es una imagen válida (${error.reason}).`,
          );
          return null;
        }
        throw error;
      }
    };
    const audit = (entity: string, entityId: string, after: object) =>
      db.insert(s.auditEvents).values({
        tenantId: tenant.id,
        actorId: null,
        actorRole: 'script',
        action: 'FOTO_IMPORTADA',
        entity,
        entityId,
        after,
        reason: 'npm run fotos:importar',
      });

    console.log(`Importando a "${tenant.name}" (${database}) desde ${folder}`);

    // Logo y portada
    for (const [name, kind, column] of [
      ['logo', 'logo', 'logoKey'],
      ['portada', 'cover', 'coverKey'],
    ] as const) {
      const path = findSpecial(folder, name, kind === 'logo');
      if (!path) {
        console.log(
          `  · sin ${name} (la carta usa ${kind === 'logo' ? 'el logo provisional' : 'la foto de un producto'})`,
        );
        continue;
      }
      if (tenant[column] && !values.reemplazar) {
        console.log(`  · ${name}: ya tiene (usa --reemplazar para cambiarlo)`);
        continue;
      }
      const key = await convert(path, kind);
      if (!key) continue;
      await db
        .update(s.tenants)
        .set({ [column]: key })
        .where(eq(s.tenants.id, tenant.id));
      await audit('tenants', tenant.id, { [column]: key });
      console.log(`  ✓ ${name}`);
    }

    // Productos
    const photosDir = join(folder, 'fotos');
    const files = existsSync(photosDir)
      ? readdirSync(photosDir).filter((f) =>
          (PHOTO_EXTENSIONS as readonly string[]).includes(
            f.slice(f.lastIndexOf('.')).toLowerCase(),
          ),
        )
      : [];
    const products = await db
      .select({
        id: s.products.id,
        name: s.products.name,
        category: s.menuCategories.name,
        photoKey: s.products.photoKey,
      })
      .from(s.products)
      .innerJoin(
        s.menuCategories,
        eq(s.menuCategories.id, s.products.categoryId),
      )
      .where(
        and(eq(s.products.tenantId, tenant.id), eq(s.products.isActive, true)),
      );
    const byId = new Map(products.map((p) => [p.id, p]));

    let done = 0;
    let kept = 0;
    const problems: string[] = [];
    for (const r of matchPhotos(files, products as MatchProduct[])) {
      if (r.status === 'unmatched') {
        problems.push(
          `  ? ${r.file}: ningún producto se llama "${fileKey(r.file)}".`,
        );
        continue;
      }
      if (r.status === 'ambiguous') {
        const options = r.candidates.map(
          (c) => `"${c.category.toLowerCase()} ${c.name.toLowerCase()}"`,
        );
        problems.push(
          `  ? ${r.file}: hay varios productos con ese nombre; llámalo ${options.join(' o ')}.`,
        );
        continue;
      }
      const product = byId.get(r.product.id)!;
      if (product.photoKey && !values.reemplazar) {
        kept++;
        continue;
      }
      const key = await convert(join(photosDir, r.file), 'product');
      if (!key) continue;
      await db
        .update(s.products)
        .set({ photoKey: key })
        .where(eq(s.products.id, product.id));
      await audit('products', product.id, { photoKey: key });
      done++;
    }
    console.log(
      `  ✓ ${done} fotos de productos` +
        (kept
          ? ` (${kept} ya tenían foto: usa --reemplazar para cambiarlas)`
          : '') +
        `; ${products.length - products.filter((p) => p.photoKey).length - done} productos siguen sin foto.`,
    );
    if (files.length === 0)
      console.log(`  · ${photosDir} no tiene fotos (.jpg, .png o .webp).`);
    if (problems.length)
      console.log(`Archivos sin producto:\n${problems.join('\n')}`);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
