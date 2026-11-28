import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import {
  Controller,
  Get,
  Injectable,
  Module,
  Param,
  Res,
} from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { Env } from '../../core/config/env';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import type { ImageSize, ProcessedImage } from './images';

/** Clave de una imagen guardada: un uuid nuevo por cada subida (la URL nunca cambia de contenido). */
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FILE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-(s|l)\.webp$/;

export const isMediaKey = (key: string) => KEY.test(key);

export interface ImageUrls {
  /** Para tarjetas y celulares (≈ 480 px de ancho en fotos de producto). */
  small: string;
  /** Para el detalle y pantallas grandes (≈ 1200 px). */
  large: string;
}

/** URLs públicas de una imagen (relativas: la web y la API comparten origen). */
export function imageUrls(key: string | null): ImageUrls | null {
  if (!key || !KEY.test(key)) return null;
  return {
    small: `/api/public/fotos/${key}-s.webp`,
    large: `/api/public/fotos/${key}-l.webp`,
  };
}

/**
 * Archivos de imagen en disco (MEDIA_DIR), en una sola carpeta y con nombres que no se pueden
 * adivinar ni manipular: `<uuid>-s.webp` y `<uuid>-l.webp`. Cambiar una foto crea una clave nueva;
 * la anterior se queda en disco (nada se borra), así una carta en caché nunca muestra otra foto.
 */
@Injectable()
export class MediaStorage {
  readonly dir: string;

  constructor(config: ConfigService<Env, true>) {
    const dir = config.get('MEDIA_DIR', { infer: true });
    this.dir = isAbsolute(dir) ? dir : resolve(process.cwd(), dir);
  }

  async save(image: ProcessedImage): Promise<string> {
    return saveImage(this.dir, image);
  }

  pathOf(file: string): string | null {
    return FILE.test(file) ? join(this.dir, file) : null;
  }
}

/** También la usa el script que importa las fotos de la diseñadora. */
export async function saveImage(
  dir: string,
  image: ProcessedImage,
): Promise<string> {
  await mkdir(dir, { recursive: true });
  const key = newId();
  for (const size of ['s', 'l'] as ImageSize[]) {
    const final = join(dir, `${key}-${size}.webp`);
    // Se escribe aparte y se renombra: nadie lee nunca un archivo a medias.
    const tmp = `${final}.${process.pid}.tmp`;
    await writeFile(tmp, image[size]);
    await rename(tmp, final);
  }
  return key;
}

const notFound = () =>
  new BusinessError('FOTO_NO_ENCONTRADA', 'No encontramos esa foto.', 404);

/**
 * GET /api/public/fotos/<uuid>-<s|l>.webp: sin sesión (las fotos de la carta son públicas). Como
 * cada foto tiene una clave nueva, se puede guardar en caché un año sin revisarla.
 */
@Public()
@Controller('public/fotos')
export class MediaController {
  constructor(private readonly storage: MediaStorage) {}

  @Get(':file')
  // Una carta abre decenas de fotos al bajar: límite holgado pero con tope.
  @Throttle({ default: { limit: 1500, ttl: 60_000 } })
  async file(@Param('file') file: string, @Res() res: Response) {
    const path = this.storage.pathOf(file);
    if (!path) throw notFound();
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw notFound();
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    // La foto se puede mostrar desde la carta aunque viva en otro puerto en desarrollo.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.sendFile(path);
  }
}

@Module({
  controllers: [MediaController],
  providers: [MediaStorage],
  exports: [MediaStorage],
})
export class MediaModule {}
