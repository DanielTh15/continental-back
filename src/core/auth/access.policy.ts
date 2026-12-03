import { Policy } from '@nestjs/authorization';
import { hasPermission, type Principal } from './principal';

/**
 * Permisos por rol y por persona. Con @nestjs/authorization toda ruta sin @Can() se NIEGA por defecto.
 *  - platform:    super administrador (restaurantes, sus administradores, modo soporte).
 *  - tenantAdmin: administrador del restaurante; también el super administrador en modo soporte
 *                 (solo lectura: el AccessGuard rechaza sus escrituras).
 *  - tenantMember: cualquier persona del restaurante (o el soporte).
 *  - el resto: un permiso cada uno (permissions.ts). Cada rol trae los suyos y el administrador
 *    puede encenderle o apagarle cualquiera a cada persona. «Usuarios» queda siempre en tenantAdmin.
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

  // Zonas por permiso (Administración → Usuarios). Cada rol trae los suyos: ver permissions.ts.
  waiter(user: Principal | null) {
    return hasPermission(user, 'mesas');
  }

  /** Ver pedidos abiertos y solicitudes por QR: lo usan el mesero y la caja. */
  ordersView(user: Principal | null) {
    return hasPermission(user, 'mesas') || hasPermission(user, 'caja');
  }

  /** Carta para tomar pedidos (mesero, caja y las jornadas en papel); la cocina no la necesita. */
  bootstrap(user: Principal | null) {
    return (
      hasPermission(user, 'mesas') ||
      hasPermission(user, 'caja') ||
      hasPermission(user, 'contingencia')
    );
  }

  reservations(user: Principal | null) {
    return hasPermission(user, 'reservas');
  }

  kitchen(user: Principal | null) {
    return hasPermission(user, 'cocina');
  }

  cashier(user: Principal | null) {
    return hasPermission(user, 'caja');
  }

  expenses(user: Principal | null) {
    return hasPermission(user, 'gastos');
  }

  loyalty(user: Principal | null) {
    return hasPermission(user, 'puntos');
  }

  reports(user: Principal | null) {
    return hasPermission(user, 'informes');
  }

  menu(user: Principal | null) {
    return hasPermission(user, 'carta');
  }

  floor(user: Principal | null) {
    return hasPermission(user, 'salon');
  }

  inventory(user: Principal | null) {
    return hasPermission(user, 'inventario');
  }

  payroll(user: Principal | null) {
    return hasPermission(user, 'nomina');
  }

  contingency(user: Principal | null) {
    return hasPermission(user, 'contingencia');
  }

  settings(user: Principal | null) {
    return hasPermission(user, 'ajustes');
  }
}
