import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { envSchema } from '../../core/config/env';
import type { ProcessedImage } from './images';
import { configurePublicUrls, imageUrls, saveImage } from './media';
import {
  AlmacenamientoArchivos,
  AlmacenamientoLocal,
  crearAlmacenamiento,
} from './storage';

/** Un bucket de mentira: guarda en memoria y tiene URL pública propia. */
class BucketFalso extends AlmacenamientoArchivos {
  readonly files = new Map<string, Buffer>();
  async guardar(nombre: string, datos: Buffer) {
    this.files.set(nombre, datos);
  }
  async leer() {
    return null;
  }
  urlPublica(nombre: string) {
    return `https://fotos.ejemplo.co/${nombre}`;
  }
  async borrar(nombre: string) {
    this.files.delete(nombre);
  }
}

const image = {
  s: Buffer.from('chica'),
  l: Buffer.from('grande'),
} as unknown as ProcessedImage;

describe('almacenamiento de archivos', () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'pos-media-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('local: guarda, lee, no da URL propia y borra (sin fallar si ya no existe)', async () => {
    const local = new AlmacenamientoLocal(dir);
    await local.guardar('abc-s.webp', Buffer.from('hola'), 'image/webp');
    const found = await local.leer('abc-s.webp');
    expect(found?.tamano).toBe(4);
    expect(await text(found!.datos)).toBe('hola');
    expect(local.urlPublica()).toBeNull();
    await local.borrar('abc-s.webp');
    expect(await local.leer('abc-s.webp')).toBeNull();
    await expect(local.borrar('abc-s.webp')).resolves.toBeUndefined();
  });

  it('local: no acepta nombres con carpetas ni ".."', async () => {
    const local = new AlmacenamientoLocal(dir);
    for (const bad of ['../.env', 'a/b.webp', '..', '.oculto', 'C:\\x.webp'])
      await expect(
        local.guardar(bad, Buffer.from('x'), 'image/webp'),
        bad,
      ).rejects.toThrow(RangeError);
    expect(await local.leer('../package.json')).toBeNull();
  });

  it('la fábrica elige por MEDIA_DRIVER (por defecto, local en storage/media)', () => {
    const env = envSchema.parse({
      DATABASE_URL: 'postgres://u:p@localhost:5432/x',
      MIGRATIONS_URL: 'postgres://u:p@localhost:5432/x',
      JWT_SECRET: 'x'.repeat(40),
    });
    expect(env.MEDIA_DRIVER).toBe('local');
    const a = crearAlmacenamiento(env);
    expect(a).toBeInstanceOf(AlmacenamientoLocal);
    expect((a as AlmacenamientoLocal).dir).toBe(
      resolve(process.cwd(), 'storage/media'),
    );
  });

  it('las fotos subidas nunca entran al repositorio: la carpeta por defecto está en .gitignore', () => {
    expect(readFileSync('.gitignore', 'utf8').split(/\r?\n/)).toContain(
      '/storage',
    );
    // Y git lo confirma (sale con 0 si el archivo está ignorado).
    expect(() =>
      execFileSync('git', ['check-ignore', '-q', 'storage/media/foto-s.webp']),
    ).not.toThrow();
  });

  it('con un bucket de URL pública, las fotos apuntan al bucket; si un tamaño falla, no queda a medias', async () => {
    const bucket = new BucketFalso();
    configurePublicUrls(bucket);
    try {
      const key = await saveImage(bucket, image);
      expect([...bucket.files.keys()].sort()).toEqual([
        `${key}-l.webp`,
        `${key}-s.webp`,
      ]);
      expect(imageUrls(key)).toEqual({
        small: `https://fotos.ejemplo.co/${key}-s.webp`,
        large: `https://fotos.ejemplo.co/${key}-l.webp`,
      });

      bucket.files.clear();
      bucket.guardar = async (nombre, datos) => {
        if (nombre.endsWith('-l.webp')) throw new Error('falla de red');
        bucket.files.set(nombre, datos);
      };
      await expect(saveImage(bucket, image)).rejects.toThrow('falla de red');
      expect(bucket.files.size).toBe(0);
    } finally {
      configurePublicUrls(new AlmacenamientoLocal(dir));
    }
  });

  it('con el local, las fotos las sirve la API', () => {
    configurePublicUrls(new AlmacenamientoLocal(dir));
    const key = '01a22380-ee29-774c-bfa4-ef2c85a94051';
    expect(imageUrls(key)).toEqual({
      small: `/api/public/fotos/${key}-s.webp`,
      large: `/api/public/fotos/${key}-l.webp`,
    });
    expect(imageUrls('../x')).toBeNull();
  });
});
