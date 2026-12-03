import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  bp,
  cop,
  createdAt,
  id,
  isActive,
  pos,
  tenantRef,
  UUID_RE,
  updatedAt,
} from './common';

/** Restaurante. Nunca se borra: se desactiva (solo el super administrador). */
export const tenants = pos.table(
  'tenants',
  {
    id: id(),
    name: text().notNull(),
    legalName: text(),
    nit: text(),
    timezone: text().notNull().default('America/Bogota'),
    currency: text().notNull().default('COP'),
    isActive: isActive(),
    /** Sube con cada cambio de la carta: el celular la pide de nuevo solo si cambió. */
    menuVersion: integer().notNull().default(1),
    /**
     * Código de la carta pública (`/c/<codigo>`): minúsculas, números y guiones sueltos. Sin código,
     * el restaurante no tiene carta pública.
     */
    publicCode: text(),
    /** Logo y foto de portada de la carta pública (clave de la imagen; ver modules/media). */
    logoKey: text(),
    coverKey: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('tenants_public_code_uq').on(t.publicCode),
    check(
      'tenants_public_code_format',
      sql`${t.publicCode} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(${t.publicCode}) between 3 and 40`,
    ),
    check(
      'tenants_image_keys',
      sql`(${t.logoKey} is null or ${t.logoKey} ~ ${sql.raw(UUID_RE)}) and (${t.coverKey} is null or ${t.coverKey} ~ ${sql.raw(UUID_RE)})`,
    ),
    check(
      'tenants_name_len',
      sql`char_length(btrim(${t.name})) between 2 and 120`,
    ),
    check('tenants_currency', sql`${t.currency} = 'COP'`),
  ],
);

/** Sede. La interfaz trabaja con una por restaurante; el esquema admite varias. */
export const branches = pos.table(
  'branches',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    code: text().notNull(),
    name: text().notNull(),
    address: text(),
    phone: text(),
    isActive: isActive(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('branches_tenant_code').on(t.tenantId, t.code),
    unique('branches_id_tenant').on(t.id, t.tenantId),
  ],
);

export const roleEnum = pos.enum('role', [
  'ADMIN',
  'CAJERO',
  'MESERO',
  'COCINA',
]);
export type Role = (typeof roleEnum.enumValues)[number];

/** Persona que entra al sistema. Usuario simple (`maria`); el correo es opcional. */
export const users = pos.table(
  'users',
  {
    id: id(),
    username: text().notNull(),
    email: text(),
    fullName: text().notNull(),
    passwordHash: text().notNull(),
    /** PIN de 4 a 6 dígitos para autorizar en la caja (solo administradores; Fase 4). */
    pinHash: text(),
    pinFailedCount: integer().notNull().default(0),
    pinLockedUntil: timestamp({ withTimezone: true }),
    isPlatformAdmin: boolean().notNull().default(false),
    /** Sube al cambiar clave, rol o desactivar: los tokens anteriores dejan de valer. */
    tokenVersion: integer().notNull().default(1),
    mustChangePassword: boolean().notNull().default(false),
    lastLoginAt: timestamp({ withTimezone: true }),
    isActive: isActive(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('users_username_uq').on(sql`lower(${t.username})`),
    uniqueIndex('users_email_uq')
      .on(sql`lower(${t.email})`)
      .where(sql`${t.email} is not null`),
    check('users_username_format', sql`${t.username} ~ '^[a-z0-9._-]{3,30}$'`),
    check(
      'users_full_name_len',
      sql`char_length(btrim(${t.fullName})) between 2 and 80`,
    ),
  ],
);

/** Rol de una persona en un restaurante (y su sede). Una sola membresía activa por persona. */
export const memberships = pos.table(
  'memberships',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id),
    tenantId: tenantRef().references(() => tenants.id),
    branchId: uuid().notNull(),
    role: roleEnum().notNull(),
    /** Excepciones a los permisos del rol (ver core/auth/permissions.ts), p. ej. {"inventario": true}. */
    permissions: jsonb()
      .$type<Record<string, boolean>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    isActive: isActive(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.tenantId] }),
    foreignKey({
      name: 'memberships_branch_id_fk',
      columns: [t.branchId, t.tenantId],
      foreignColumns: [branches.id, branches.tenantId],
    }),
    uniqueIndex('memberships_one_active_uq')
      .on(t.userId)
      .where(sql`${t.isActive}`),
    index('memberships_tenant_idx').on(t.tenantId),
  ],
);

/** Configuración por restaurante. Dinero en pesos, porcentajes en puntos básicos. */
export const tenantSettings = pos.table(
  'tenant_settings',
  {
    tenantId: uuid()
      .primaryKey()
      .references(() => tenants.id),
    // Caja
    openingFloatMinCop: cop().notNull().default(20_000),
    openingFloatMaxCop: cop().notNull().default(500_000),
    cashWarnDiffCop: cop().notNull().default(2_000),
    cashApprovalDiffCop: cop().notNull().default(20_000),
    blockCloseWithOpenOrders: boolean().notNull().default(true),
    // Propina voluntaria (Ley 1935 de 2018: máximo 10 %)
    tipEnabled: boolean().notNull().default(false),
    tipSuggestedBp: bp().notNull().default(1000),
    // Impoconsumo incluido en el precio
    incEnabled: boolean().notNull().default(false),
    incRateBp: bp().notNull().default(800),
    // Pantalla de cocina
    kdsDelayedMin: integer().notNull().default(8),
    kdsLateMin: integer().notNull().default(15),
    kdsBellEnabled: boolean().notNull().default(true),
    kdsUndoSec: integer().notNull().default(5),
    kdsRecallMin: integer().notNull().default(30),
    kdsDensity: text().notNull().default('LARGE'),
    kdsCookCanMark: boolean().notNull().default(false),
    // Inventario
    depleteOn: text().notNull().default('SEND_TO_KITCHEN'),
    maxRecipeDepth: integer().notNull().default(5),
    // Domicilios
    deliveryFeeDefaultCop: cop().notNull().default(0),
    /** Domicilios por link (experimental): el cliente arma el pedido y lo manda por WhatsApp. */
    deliveryWebEnabled: boolean().notNull().default(false),
    /** WhatsApp del restaurante para los domicilios (solo números, con indicativo: 573001234567). */
    deliveryWhatsapp: text(),
    deliveryMinOrderCop: cop().notNull().default(0),
    /** Barrios o zonas con su costo de domicilio; vacío: se cobra `deliveryFeeDefaultCop`. */
    deliveryZones: jsonb().notNull().default([]),
    /** Reservas desde la carta (experimental). */
    reservationsEnabled: boolean().notNull().default(false),
    /** Con cuánta anticipación mínima se reserva (minutos). */
    reservationMinAdvanceMin: integer().notNull().default(120),
    /** Cuánto tiempo queda apartada la mesa (minutos). */
    reservationDurationMin: integer().notNull().default(120),
    /** Hasta cuántos días antes se puede reservar. */
    reservationMaxDays: integer().notNull().default(30),
    /** Horario en que se reciben reservas (hora de Colombia, «HH:MM»). */
    reservationOpenTime: text().notNull().default('12:00'),
    reservationCloseTime: text().notNull().default('21:00'),
    /** Días de la semana con reservas: dígitos 0 (domingo) a 6 (sábado). */
    reservationDays: text().notNull().default('0123456'),
    /** Cada cuántos minutos hay una hora para elegir (12:00, 12:30…). */
    reservationSlotMin: integer().notNull().default(30),
    reservationMaxParty: integer().notNull().default(12),
    /**
     * El cliente debe llegar estos minutos antes de la hora; si no ha llegado, la reserva se libera
     * y la mesa queda disponible.
     */
    reservationArriveBeforeMin: integer().notNull().default(15),
    // Pedido por QR (Fase 8)
    qrEnabled: boolean().notNull().default(false),
    qrTtlMin: integer().notNull().default(20),
    qrMaxPending: integer().notNull().default(15),
    /** Sube con cada cambio de carta, salón, estaciones o medios de pago (trigger): ETag del bootstrap. */
    catalogVersion: bigint({ mode: 'number' }).notNull().default(1),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'settings_float',
      sql`${t.openingFloatMinCop} >= 0 and ${t.openingFloatMaxCop} >= ${t.openingFloatMinCop}`,
    ),
    check(
      'settings_cash_diff',
      sql`${t.cashWarnDiffCop} >= 0 and ${t.cashApprovalDiffCop} >= ${t.cashWarnDiffCop}`,
    ),
    check('settings_tip', sql`${t.tipSuggestedBp} between 0 and 1000`),
    check('settings_inc', sql`${t.incRateBp} between 0 and 10000`),
    check(
      'settings_kds_times',
      sql`${t.kdsDelayedMin} between 1 and 120 and ${t.kdsLateMin} > ${t.kdsDelayedMin} and ${t.kdsLateMin} <= 240`,
    ),
    check(
      'settings_kds_undo',
      sql`${t.kdsUndoSec} between 0 and 60 and ${t.kdsRecallMin} between 1 and 240`,
    ),
    check(
      'settings_kds_density',
      sql`${t.kdsDensity} in ('SMALL','MEDIUM','LARGE','XL')`,
    ),
    check(
      'settings_deplete_on',
      sql`${t.depleteOn} in ('SEND_TO_KITCHEN','PAYMENT')`,
    ),
    check('settings_recipe_depth', sql`${t.maxRecipeDepth} between 1 and 10`),
    check(
      'settings_delivery_fee',
      sql`${t.deliveryFeeDefaultCop} between 0 and 200000`,
    ),
    check(
      'settings_delivery_web',
      sql`${t.deliveryMinOrderCop} between 0 and 2000000 and (${t.deliveryWhatsapp} is null or ${t.deliveryWhatsapp} ~ '^[0-9]{10,15}$')`,
    ),
    check(
      'settings_reservations',
      sql`${t.reservationMinAdvanceMin} between 0 and 10080 and ${t.reservationDurationMin} between 30 and 480 and ${t.reservationMaxDays} between 1 and 180 and ${t.reservationOpenTime} ~ '^[0-2][0-9]:[0-5][0-9]$' and ${t.reservationCloseTime} ~ '^[0-2][0-9]:[0-5][0-9]$' and ${t.reservationCloseTime} > ${t.reservationOpenTime} and ${t.reservationDays} ~ '^[0-6]*$' and ${t.reservationSlotMin} between 10 and 120 and ${t.reservationMaxParty} between 1 and 50 and ${t.reservationArriveBeforeMin} between 0 and 120`,
    ),
    check(
      'settings_qr',
      sql`${t.qrTtlMin} between 5 and 120 and ${t.qrMaxPending} between 1 and 40`,
    ),
  ],
);
