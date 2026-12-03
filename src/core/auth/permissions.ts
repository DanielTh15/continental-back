import type { Role } from '../db/schema';

/**
 * Permisos que se pueden encender o apagar a cada persona (pantalla Administración → Usuarios).
 * Cada rol trae los suyos por defecto; la membresía guarda solo las EXCEPCIONES
 * (`memberships.permissions`, p. ej. `{"inventario": true, "mesas": false}`).
 * «Usuarios» no está aquí a propósito: siempre es del administrador, para que nadie se quede fuera.
 */
export const PERMISSIONS = [
  // Trabajo del día
  {
    key: 'mesas',
    group: 'dia',
    label: 'Mesas y pedidos',
    hint: 'Tomar pedidos en las mesas y aprobar los pedidos por QR.',
  },
  {
    key: 'reservas',
    group: 'dia',
    label: 'Reservas',
    hint: 'Ver y atender las reservas del día.',
  },
  {
    key: 'cocina',
    group: 'dia',
    label: 'Cocina',
    hint: 'Pantalla de cocina y marcar productos agotados.',
  },
  {
    key: 'caja',
    group: 'dia',
    label: 'Caja y cobros',
    hint: 'Abrir y cerrar caja, cobrar, descuentos y domicilios.',
  },
  {
    key: 'gastos',
    group: 'dia',
    label: 'Registrar gastos',
    hint: 'Anotar los gastos del día desde la caja.',
  },
  {
    key: 'puntos',
    group: 'dia',
    label: 'Puntos Continental',
    hint: 'Sumar y canjear puntos de los clientes.',
  },
  // Administración
  {
    key: 'informes',
    group: 'admin',
    label: 'Resumen y turnos de caja',
    hint: 'Ver las ventas, los informes y aprobar los cierres de caja.',
  },
  {
    key: 'carta',
    group: 'admin',
    label: 'Carta y precios',
    hint: 'Productos, precios, fotos, promociones y códigos de descuento.',
  },
  {
    key: 'salon',
    group: 'admin',
    label: 'Salón y mesas',
    hint: 'Zonas, mesas y sus códigos QR.',
  },
  {
    key: 'inventario',
    group: 'admin',
    label: 'Inventario',
    hint: 'Insumos, compras, recetas y conteos.',
  },
  {
    key: 'nomina',
    group: 'admin',
    label: 'Gastos y nómina',
    hint: 'Revisar y anular gastos, y llevar la nómina.',
  },
  {
    key: 'contingencia',
    group: 'admin',
    label: 'Modo contingencia',
    hint: 'Formatos en papel y cargar jornadas en papel.',
  },
  {
    key: 'ajustes',
    group: 'admin',
    label: 'Ajustes y apariencia',
    hint: 'Ajustes, medios de pago, puntos, domicilios, reservas y colores.',
  },
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number]['key'];
export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key) as [
  PermissionKey,
  ...PermissionKey[],
];

const ALL: readonly PermissionKey[] = PERMISSION_KEYS;

/** Lo que trae cada rol si nadie lo cambia (igual que antes de existir los permisos por persona). */
export const ROLE_DEFAULTS: Record<Role, readonly PermissionKey[]> = {
  ADMIN: ALL,
  CAJERO: ['mesas', 'reservas', 'cocina', 'caja', 'gastos', 'puntos'],
  MESERO: ['mesas', 'reservas'],
  COCINA: ['cocina'],
};

export type PermissionOverrides = Partial<Record<PermissionKey, boolean>>;
export type PermissionMap = Record<PermissionKey, boolean>;

/** Deja solo claves conocidas con valor booleano (lo que venga de la base puede ser viejo). */
export function cleanOverrides(raw: unknown): PermissionOverrides {
  const out: PermissionOverrides = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of PERMISSION_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === 'boolean') out[key] = v;
  }
  return out;
}

/** Permisos efectivos: los del rol, cambiados por las excepciones de la persona. */
export function effectivePermissions(
  role: Role | null,
  overrides: PermissionOverrides,
): PermissionMap {
  const defaults = new Set(role ? ROLE_DEFAULTS[role] : []);
  const map = {} as PermissionMap;
  for (const key of PERMISSION_KEYS) {
    map[key] = overrides[key] ?? defaults.has(key);
  }
  return map;
}

/**
 * Guarda solo lo que se aparta del rol: si después cambia el rol, la persona recibe lo nuevo del
 * rol salvo lo que se le cambió a propósito.
 */
export function overridesFor(
  role: Role,
  wanted: Partial<PermissionMap>,
  previous: PermissionOverrides = {},
): PermissionOverrides {
  const defaults = new Set(ROLE_DEFAULTS[role]);
  const out: PermissionOverrides = {};
  for (const key of PERMISSION_KEYS) {
    const value = wanted[key] ?? previous[key];
    if (value === undefined) continue;
    if (value !== defaults.has(key)) out[key] = value;
  }
  return out;
}
