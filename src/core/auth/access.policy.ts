import { Policy } from '@nestjs/authorization';
import type { Principal } from './principal';

/**
 * Permisos por rol. Con @nestjs/authorization toda ruta sin @Can() se NIEGA por defecto.
 *  - platform:    super administrador (restaurantes, sus administradores, modo soporte).
 *  - tenantAdmin: administrador del restaurante; también el super administrador en modo soporte
 *                 (solo lectura: el AccessGuard rechaza sus escrituras).
 *  - tenantMember: cualquier persona del restaurante (o el soporte).
 *  - cashier / waiter / kitchen: zonas de cada rol (el administrador también entra).
 */
@Policy()
export class AccessPolicy {
  platform(user: Principal | null) {
    return user?.isPlatformAdmin === true;
  }

  tenantAdmin(user: Principal | null) {
    if (!user) return false;
    return (
      user.role === 'ADMIN' || (user.isPlatformAdmin && user.support !== null)
    );
  }

  tenantMember(user: Principal | null) {
    if (!user) return false;
    return (
      user.tenantId !== null || (user.isPlatformAdmin && user.support !== null)
    );
  }

  cashier(user: Principal | null) {
    return user?.role === 'CAJERO' || this.tenantAdmin(user);
  }

  waiter(user: Principal | null) {
    return (
      user?.role === 'MESERO' ||
      user?.role === 'CAJERO' ||
      this.tenantAdmin(user)
    );
  }

  kitchen(user: Principal | null) {
    return (
      user?.role === 'COCINA' ||
      user?.role === 'CAJERO' ||
      this.tenantAdmin(user)
    );
  }
}
