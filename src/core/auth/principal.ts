import type { Role } from '../db/schema';
import type { TenantScope } from '../db/tx';

/**
 * Quién hace la petición. Se carga de la base en CADA petición (pos.auth_principal), así un cambio
 * de rol, una desactivación o un restaurante apagado se aplican al instante. Nada de esto viaja en
 * el token.
 */
export interface Principal {
  id: string;
  username: string;
  fullName: string;
  isPlatformAdmin: boolean;
  tokenVersion: number;
  mustChangePassword: boolean;
  /** Rol en su restaurante (null para el super administrador). */
  role: Role | null;
  tenantId: string | null;
  branchId: string | null;
  tenantName: string | null;
  tenantActive: boolean;
  /** Modo soporte vigente del super administrador (solo lectura). */
  support: {
    tenantId: string;
    tenantName: string;
    tenantActive: boolean;
    expiresAt: Date;
  } | null;
}

export type DisplayRole = Role | 'SUPER_ADMIN';

export function displayRole(p: Principal): DisplayRole {
  if (p.isPlatformAdmin) return 'SUPER_ADMIN';
  // Una persona sin membresía activa no llega aquí: la autenticación la rechaza.
  if (!p.role) throw new Error(`La persona ${p.id} no tiene rol activo`);
  return p.role;
}

/** El restaurante sobre el que actúa la persona: el suyo, o el del modo soporte. */
export function effectiveTenantId(p: Principal): string | null {
  return p.support?.tenantId ?? p.tenantId;
}

export function isReadOnly(p: Principal): boolean {
  return p.support !== null;
}

export function tenantScopeOf(
  p: Principal,
): TenantScope & { tenantId: string } {
  const tenantId = effectiveTenantId(p);
  if (!tenantId)
    throw new Error('La persona no tiene restaurante en el contexto');
  return { tenantId, userId: p.id };
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: Principal;
  }
}
