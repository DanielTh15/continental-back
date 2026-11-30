import {
  type CallHandler,
  Controller,
  Delete,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  Param,
  Put,
  Req,
  UseInterceptors,
} from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import type { Request, Response } from 'express';
import multer from 'multer';
import { from, switchMap } from 'rxjs';
import { AccessPolicy } from '../../core/auth/access.policy';
import { BusinessError } from '../../core/errors/business-error';
import {
  InvalidImageError,
  MAX_UPLOAD_BYTES,
  processImage,
} from '../media/images';
import { saveImage } from '../media/media';
import { AlmacenamientoArchivos } from '../media/storage';
import { uuidParam } from '../platform/platform.schemas';
import { MenuService } from './menu.service';
import { Responde } from '../../core/api/responde';
import { menuProductSchema } from '../../core/api/contract';

/** Campo del formulario (multipart/form-data) con la foto. */
export const PHOTO_FIELD = 'foto';

const upload = multer({
  storage: multer.memoryStorage(),
  // Un solo archivo, sin otros campos: nada más entra a la memoria.
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0, parts: 1 },
}).single(PHOTO_FIELD);

function uploadError(error: unknown): BusinessError {
  const code = (error as { code?: string } | null)?.code;
  if (code === 'LIMIT_FILE_SIZE')
    return new BusinessError(
      'FOTO_MUY_PESADA',
      'La foto pesa más de 5 MB. Elige una más liviana o redúcela antes de subirla.',
      422,
    );
  return new BusinessError(
    'FOTO_FALTANTE',
    `Envía una sola foto en el campo "${PHOTO_FIELD}" (multipart/form-data).`,
    422,
  );
}

/** Lee la foto con multer y traduce sus errores a mensajes en español. */
@Injectable()
class PhotoUploadInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    return from(
      new Promise<void>((ok, fail) =>
        upload(req, res, (error: unknown) =>
          error ? fail(uploadError(error)) : ok(),
        ),
      ),
    ).pipe(switchMap(() => next.handle()));
  }
}

const IMAGE_ERRORS: Record<InvalidImageError['reason'], [string, string]> = {
  type: ['FOTO_FORMATO_INVALIDO', 'Solo se aceptan fotos JPG, PNG o WebP.'],
  decode: [
    'FOTO_DANADA',
    'No pudimos abrir esa foto. Prueba con otra o guárdala de nuevo como JPG.',
  ],
  'too-small': [
    'FOTO_MUY_PEQUENA',
    'La foto es muy pequeña: debe medir al menos 200 × 150 píxeles.',
  ],
};

/**
 * Foto de un producto (Administración → Carta). Solo el administrador; en modo soporte no se
 * puede (el AccessGuard rechaza toda escritura). La foto se valida por su contenido, se convierte a
 * WebP en dos tamaños y pierde sus metadatos (GPS incluido) antes de guardarse.
 */
@Controller('menu/products/:id/photo')
@Can(AccessPolicy, 'tenantAdmin')
export class MenuPhotoController {
  constructor(
    private readonly menu: MenuService,
    private readonly almacenamiento: AlmacenamientoArchivos,
  ) {}

  @Put()
  @Responde(menuProductSchema)
  @UseInterceptors(PhotoUploadInterceptor)
  async put(
    @Param('id', { schema: uuidParam }) id: string,
    @Req() req: Request,
  ) {
    const file = req.file;
    if (!file?.buffer.length) throw uploadError(null);
    // Primero que el producto exista aquí; el trabajo pesado va fuera de la transacción.
    await this.menu.assertProduct(id);
    let image;
    try {
      image = await processImage(file.buffer, 'product');
    } catch (error) {
      if (error instanceof InvalidImageError) {
        const [code, message] = IMAGE_ERRORS[error.reason];
        throw new BusinessError(code, message, 422);
      }
      throw error;
    }
    const key = await saveImage(this.almacenamiento, image);
    return this.menu.setPhoto(id, key);
  }

  @Delete()
  @Responde(menuProductSchema)
  remove(@Param('id', { schema: uuidParam }) id: string) {
    return this.menu.setPhoto(id, null);
  }
}
