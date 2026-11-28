import { SetMetadata } from '@nestjs/common';

export const ALLOW_PENDING_PASSWORD = 'pos:allowPendingPassword';
export const ALLOW_INACTIVE_TENANT = 'pos:allowInactiveTenant';
export const ALLOW_WRITE_IN_SUPPORT = 'pos:allowWriteInSupport';

/** La ruta sirve aunque la persona deba cambiar su clave (perfil, cambiar clave, salir). */
export const AllowPendingPassword = () =>
  SetMetadata(ALLOW_PENDING_PASSWORD, true);

/** La ruta sirve aunque el restaurante esté desactivado (perfil y salir: para explicarlo). */
export const AllowInactiveTenant = () =>
  SetMetadata(ALLOW_INACTIVE_TENANT, true);

/** Escritura permitida en modo soporte (solo para salir del modo soporte). */
export const AllowWriteInSupport = () =>
  SetMetadata(ALLOW_WRITE_IN_SUPPORT, true);
