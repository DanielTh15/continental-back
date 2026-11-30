import { createReadStream } from 'node:fs';
import { mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import type { Readable } from 'node:stream';

/**
 * Dónde viven los archivos subidos (por ahora, las fotos de la carta). El resto de la API solo
 * conoce esta interfaz: pasar a un bucket compatible con S3 (Cloudflare R2, por ejemplo) es agregar
 * otra implementación y elegirla con MEDIA_DRIVER en `crearAlmacenamiento`, sin tocar nada más.
 */
export abstract class AlmacenamientoArchivos {
  /** Guarda (o reemplaza) un archivo. */
  abstract guardar(nombre: string, datos: Buffer, tipo: string): Promise<void>;
  /** El archivo para que la API lo sirva, o null si no existe. */
  abstract leer(
    nombre: string,
  ): Promise<{ datos: Readable; tamano: number } | null>;
  /**
   * URL pública directa (un bucket o una CDN), o null si la sirve la propia API en
   * /api/public/fotos/<nombre> (el almacenamiento local).
   */
  abstract urlPublica(nombre: string): string | null;
  /** Borra el archivo; no falla si ya no existe. */
  abstract borrar(nombre: string): Promise<void>;
}

/** Nombres simples y seguros: nada de carpetas ni "..". */
const NOMBRE = /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9]+)?$/;

export function assertNombre(nombre: string): void {
  if (!NOMBRE.test(nombre))
    throw new RangeError(`Nombre de archivo inválido: ${nombre}`);
}

/**
 * En disco, en una carpeta FUERA del control de versiones (MEDIA_DIR; por defecto storage/media,
 * ignorada en .gitignore). Escribe aparte y renombra: nadie lee nunca un archivo a medias.
 */
export class AlmacenamientoLocal extends AlmacenamientoArchivos {
  readonly dir: string;

  constructor(dir: string) {
    super();
    this.dir = isAbsolute(dir) ? dir : resolve(process.cwd(), dir);
  }

  /** En disco el tipo no se guarda: todas las fotos son .webp y el nombre lo dice. */
  async guardar(nombre: string, datos: Buffer, _tipo?: string): Promise<void> {
    assertNombre(nombre);
    await mkdir(this.dir, { recursive: true });
    const final = join(this.dir, nombre);
    const tmp = `${final}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, datos);
    await rename(tmp, final);
  }

  async leer(nombre: string) {
    if (!NOMBRE.test(nombre)) return null;
    const path = join(this.dir, nombre);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) return null;
    return { datos: createReadStream(path), tamano: info.size };
  }

  urlPublica(): string | null {
    return null;
  }

  async borrar(nombre: string): Promise<void> {
    assertNombre(nombre);
    await unlink(join(this.dir, nombre)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }
}

export const MEDIA_DRIVERS = ['local'] as const;
export type MediaDriver = (typeof MEDIA_DRIVERS)[number];

/**
 * El almacenamiento según la configuración. Para un bucket: agregar su clase (guardar = PutObject,
 * leer = GetObject, urlPublica = la URL pública del bucket o su CDN, borrar = DeleteObject), su
 * nombre en MEDIA_DRIVERS y sus variables en env.ts.
 */
export function crearAlmacenamiento(config: {
  MEDIA_DRIVER: MediaDriver;
  MEDIA_DIR: string;
}): AlmacenamientoArchivos {
  switch (config.MEDIA_DRIVER) {
    case 'local':
      return new AlmacenamientoLocal(config.MEDIA_DIR);
  }
}
