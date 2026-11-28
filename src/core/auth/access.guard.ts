import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BusinessError } from '../errors/business-error';
import {
  ALLOW_INACTIVE_TENANT,
  ALLOW_PENDING_PASSWORD,
  ALLOW_WRITE_IN_SUPPORT,
} from './access.decorators';
import type { Principal } from './principal';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Reglas que valen para TODA ruta con sesión, después de autenticar y antes de los permisos por rol:
 *  - restaurante desactivado → 403 RESTAURANTE_DESACTIVADO;
 *  - clave temporal sin cambiar → 403 CAMBIO_DE_CLAVE_PENDIENTE;
 *  - modo soporte → solo lectura (403 SOLO_LECTURA a cualquier escritura).
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    // En los guards AuthenticationContext está vacío (se abre alrededor del handler): se lee request.user.
    const user = context
      .switchToHttp()
      .getRequest<{ user?: Principal | null }>().user;
    if (!user) return true; // ruta pública: la autenticación ya decidió
    const flag = (key: string) =>
      this.reflector.getAllAndOverride<boolean>(key, [
        context.getHandler(),
        context.getClass(),
      ]) === true;

    if (
      !user.isPlatformAdmin &&
      !user.tenantActive &&
      !flag(ALLOW_INACTIVE_TENANT)
    ) {
      throw new BusinessError(
        'RESTAURANTE_DESACTIVADO',
        'Este restaurante está desactivado. Habla con el administrador de la plataforma.',
        403,
      );
    }
    if (user.mustChangePassword && !flag(ALLOW_PENDING_PASSWORD)) {
      throw new BusinessError(
        'CAMBIO_DE_CLAVE_PENDIENTE',
        'Antes de seguir, cambia tu clave temporal.',
        403,
      );
    }
    if (user.support) {
      const method = context
        .switchToHttp()
        .getRequest<{ method: string }>().method;
      if (!SAFE_METHODS.has(method) && !flag(ALLOW_WRITE_IN_SUPPORT)) {
        throw new BusinessError(
          'SOLO_LECTURA',
          'Estás en modo soporte: solo puedes mirar, no cambiar nada.',
          403,
        );
      }
      if (!user.support.tenantActive) {
        throw new BusinessError(
          'RESTAURANTE_DESACTIVADO',
          'Ese restaurante está desactivado.',
          403,
        );
      }
    }
    return true;
  }
}
