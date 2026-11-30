import { pipeline } from 'node:stream/promises';
import { Controller, Get, Module, Param, Res } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { Env } from '../../core/config/env';
import { RespondeArchivo } from '../../core/api/responde';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import type { ImageSize, ProcessedImage } from './images';
import { AlmacenamientoArchivos, crearAlmacenamiento } from './storage';
import { imageUrlsSchema } from '../../core/api/contract';
import type { z } from 'zod';

/** Clave de una imagen guardada: un uuid nuevo por cada subida (la URL nunca cambia de contenido). */
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FILE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(s|l)\.webp$/;
const SIZES: ImageSize[] = ['s', 'l'];

export const isMediaKey = (key: string) => KEY.test(key);
const fileOf = (key: string, size: ImageSize) => `${key}-${size}.webp`;

/** Contrato: src/core/api/contract.ts. */
export type ImageUrls = z.infer<typeof imageUrlsSchema>;

/**
 * Quién da la URL pública de un archivo. Lo fija MediaModule al arrancar con el almacenamiento
 * configurado; mientras tanto (o con el local), la API sirve las fotos en /api/public/fotos.
 */
let publicUrlOf: (nombre: string) => string | null = () => null;

export function configurePublicUrls(
  almacenamiento: AlmacenamientoArchivos,
): void {
  publicUrlOf = (nombre) => almacenamiento.urlPublica(nombre);
}

/** URLs públicas de una imagen: las del bucket si tiene, o las de la API (relativas, mismo origen). */
export function imageUrls(key: string | null): ImageUrls | null {
  if (!key || !KEY.test(key)) return null;
  const url = (size: ImageSize) => {
    const nombre = fileOf(key, size);
    return publicUrlOf(nombre) ?? `/api/public/fotos/${nombre}`;
  };
  return { small: url('s'), large: url('l') };
}

/**
 * Guarda una imagen procesada en sus dos tamaños con una clave nueva y la devuelve. Si un tamaño
 * falla, borra el otro: no quedan fotos a medias. La foto anterior de un producto no se borra
 * (cada foto tiene su propia clave, así una carta en caché nunca muestra otra foto).
 */
export async function saveImage(
  almacenamiento: AlmacenamientoArchivos,
  image: ProcessedImage,
): Promise<string> {
  const key = newId();
  const saved: string[] = [];
  try {
    for (const size of SIZES) {
      const nombre = fileOf(key, size);
      await almacenamiento.guardar(nombre, image[size], 'image/webp');
      saved.push(nombre);
    }
  } catch (error) {
    await Promise.all(
      saved.map((n) => almacenamiento.borrar(n).catch(() => undefined)),
    );
    throw error;
  }
  return key;
}

const notFound = () =>
  new BusinessError('FOTO_NO_ENCONTRADA', 'No encontramos esa foto.', 404);

/**
 * GET /api/public/fotos/<uuid>-<s|l>.webp: sin sesión (las fotos de la carta son públicas). Como
 * cada foto tiene una clave nueva, se puede guardar en caché un año sin revisarla. Con un bucket
 * de URL pública, la carta ya no pasa por aquí (las URLs apuntan al bucket).
 */
@Public()
@Controller('public/fotos')
export class MediaController {
  constructor(private readonly almacenamiento: AlmacenamientoArchivos) {}

  @Get(':file')
  @RespondeArchivo('image/webp', 'La foto en WebP')
  // Una carta abre decenas de fotos al bajar: límite holgado pero con tope.
  @Throttle({ default: { limit: 1500, ttl: 60_000 } })
  async file(@Param('file') file: string, @Res() res: Response) {
    if (!FILE.test(file)) throw notFound();
    const found = await this.almacenamiento.leer(file);
    if (!found) throw notFound();
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Content-Length', String(found.tamano));
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    // La foto se puede mostrar desde la carta aunque viva en otro puerto en desarrollo.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    await pipeline(found.datos, res);
  }
}

@Module({
  controllers: [MediaController],
  providers: [
    {
      provide: AlmacenamientoArchivos,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const almacenamiento = crearAlmacenamiento({
          MEDIA_DRIVER: config.get('MEDIA_DRIVER', { infer: true }),
          MEDIA_DIR: config.get('MEDIA_DIR', { infer: true }),
        });
        configurePublicUrls(almacenamiento);
        return almacenamiento;
      },
    },
  ],
  exports: [AlmacenamientoArchivos],
})
export class MediaModule {}
