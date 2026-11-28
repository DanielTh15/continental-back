import sharp from 'sharp';

/**
 * Procesamiento de fotos: se aceptan SOLO JPG, PNG y WebP, reconocidos por su contenido real (los
 * primeros bytes) y no por la extensión ni por el tipo que diga el navegador. Después sharp las
 * decodifica de verdad (un archivo con la cabecera correcta pero roto también se rechaza), las
 * endereza según la cámara, las recorta y las guarda en WebP en dos tamaños.
 * sharp no copia los metadatos a la salida: se van el GPS, la cámara y la fecha de la foto.
 */
export type ImageKind = 'jpeg' | 'png' | 'webp';
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** Más que esto (unos 40 megapíxeles) es un archivo armado para agotar la memoria. */
const MAX_INPUT_PIXELS = 40_000_000;

export function detectImageKind(buf: Uint8Array): ImageKind | null {
  const at = (i: number, ...bytes: number[]) =>
    bytes.every((b, k) => buf[i + k] === b);
  if (buf.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return 'jpeg';
  if (buf.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))
    return 'png';
  // RIFF....WEBP
  if (
    buf.length >= 12 &&
    at(0, 0x52, 0x49, 0x46, 0x46) &&
    at(8, 0x57, 0x45, 0x42, 0x50)
  )
    return 'webp';
  return null;
}

/** Cómo se guarda cada clase de imagen: tamaño chico (s) y grande (l). */
export const IMAGE_SPECS = {
  /** Foto de un producto: 4:3, recortada donde está la comida. */
  product: {
    s: { width: 480, height: 360, fit: 'cover' },
    l: { width: 1200, height: 900, fit: 'cover' },
  },
  /** Foto de portada del restaurante: panorámica. */
  cover: {
    s: { width: 960, height: 640, fit: 'cover' },
    l: { width: 1920, height: 1080, fit: 'cover' },
  },
  /** Logo: sin recortar y con su transparencia. */
  logo: {
    s: { width: 192, height: 192, fit: 'inside' },
    l: { width: 512, height: 512, fit: 'inside' },
  },
} as const;
export type ImageClass = keyof typeof IMAGE_SPECS;
export type ImageSize = 's' | 'l';

export class InvalidImageError extends Error {
  constructor(readonly reason: 'type' | 'decode' | 'too-small') {
    super(reason);
  }
}

export interface ProcessedImage {
  s: Buffer;
  l: Buffer;
}

/**
 * Valida y convierte. `allowSvg` es solo para los archivos de la diseñadora que importa el script
 * (carpeta local de confianza); por la API nunca entra un SVG.
 */
export async function processImage(
  input: Buffer,
  kind: ImageClass,
  options: { allowSvg?: boolean } = {},
): Promise<ProcessedImage> {
  const isSvg =
    options.allowSvg === true &&
    /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(
      input.subarray(0, 512).toString('utf8'),
    );
  if (!isSvg && !detectImageKind(input)) throw new InvalidImageError('type');

  let meta: sharp.Metadata;
  try {
    meta = await sharp(input, {
      limitInputPixels: MAX_INPUT_PIXELS,
    }).metadata();
  } catch {
    throw new InvalidImageError('decode');
  }
  if (
    !isSvg &&
    (!meta.width || !meta.height || meta.width < 200 || meta.height < 150)
  )
    throw new InvalidImageError('too-small');

  const spec = IMAGE_SPECS[kind];
  const render = async (size: ImageSize) => {
    const { width, height, fit } = spec[size];
    try {
      return await sharp(input, {
        limitInputPixels: MAX_INPUT_PIXELS,
        density: isSvg ? 300 : undefined,
      })
        .rotate()
        .resize({
          width,
          height,
          fit,
          // Recorta donde hay más detalle (la comida), no siempre en el centro.
          position: fit === 'cover' ? sharp.strategy.attention : undefined,
          withoutEnlargement: !isSvg,
        })
        .webp({
          quality: kind === 'logo' ? 90 : 78,
          effort: 5,
          alphaQuality: 90,
        })
        .toBuffer();
    } catch {
      throw new InvalidImageError('decode');
    }
  };
  return { s: await render('s'), l: await render('l') };
}
