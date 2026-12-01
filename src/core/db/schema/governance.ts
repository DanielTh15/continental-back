import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { id, pos, tenantRef } from './common';
import { tenants, users } from './platform';

/** Temas predefinidos (los colores de cada uno viven en la web: pos-web/src/app/core/theme/presets.ts). */
export const THEME_PRESETS = [
  'indigo',
  'brasa',
  'bosque',
  'oceano',
  'grafito',
  'alto-contraste',
  'continental',
] as const;
export type ThemePreset = (typeof THEME_PRESETS)[number];
/**
 * Apariencia de la carta pública que ve el cliente: un FONDO y un COLOR de botones y precios (los
 * valores de cada uno viven en pos-web/src/shared/theme/carta-presets.ts). Va aparte del tema del
 * personal: cambiar uno no toca las pantallas del otro. El color puede ser uno propio (#rrggbb).
 */
/** "negra" es el fondo de Continental (negro con dorado). El de fábrica es "clara". */
export const CARTA_FONDOS = [
  'clara',
  'gris',
  'vainilla',
  'oscura',
  'negra',
] as const;
export type CartaFondo = (typeof CARTA_FONDOS)[number];
/** "dorado" es el color de Continental. El de fábrica es "tomate". */
export const CARTA_COLORES = [
  'tomate',
  'naranja',
  'verde',
  'azul',
  'dorado',
] as const;
export type CartaColorId = (typeof CARTA_COLORES)[number];
export const CARTA_HEX_RE = /^#[0-9a-f]{6}$/;
export const THEME_MODES = ['light', 'dark', 'system'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

/** Apariencia del restaurante. `tokens` (paleta propia) llega con el editor de la Fase 2. */
export const tenantThemes = pos.table(
  'tenant_themes',
  {
    tenantId: uuid()
      .primaryKey()
      .references(() => tenants.id),
    preset: text().notNull().default('indigo'),
    defaultMode: text().notNull().default('system'),
    tokens: jsonb(),
    /** Apariencia de la carta pública (el cliente): fondo y color de botones y precios. */
    cartaFondo: text().notNull().default('clara'),
    /** Uno de CARTA_COLORES o uno propio en hexadecimal (#rrggbb, minúsculas). */
    cartaColor: text().notNull().default('tomate'),
    version: integer().notNull().default(1),
    updatedBy: uuid().references(() => users.id),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  () => [
    check(
      'tenant_themes_preset',
      sql.raw(`preset in (${THEME_PRESETS.map((p) => `'${p}'`).join(', ')})`),
    ),
    check(
      'tenant_themes_carta_fondo',
      sql.raw(
        `carta_fondo in (${CARTA_FONDOS.map((p) => `'${p}'`).join(', ')})`,
      ),
    ),
    check(
      'tenant_themes_carta_color',
      sql.raw(
        `carta_color in (${CARTA_COLORES.map((p) => `'${p}'`).join(', ')}) or carta_color ~ '^#[0-9a-f]{6}$'`,
      ),
    ),
    check(
      'tenant_themes_mode',
      sql.raw(
        `default_mode in (${THEME_MODES.map((m) => `'${m}'`).join(', ')})`,
      ),
    ),
  ],
);

/** Modo soporte del super administrador: 60 minutos, solo lectura, con motivo y en la auditoría. */
export const supportSessions = pos.table(
  'support_sessions',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    tenantId: tenantRef().references(() => tenants.id),
    reason: text().notNull(),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    endedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    check(
      'support_sessions_reason_len',
      sql`char_length(btrim(${t.reason})) between 5 and 200`,
    ),
    check('support_sessions_window', sql`${t.expiresAt} > ${t.startedAt}`),
    index('support_sessions_open_idx')
      .on(t.userId)
      .where(sql`${t.endedAt} is null`),
  ],
);

/**
 * Auditoría con significado ("PRECIO_CAMBIADO", "ROL_CAMBIADO", "SOPORTE_ENTRO"...). No se edita ni
 * se borra (trigger). `tenantId` nulo = evento de plataforma.
 */
export const auditEvents = pos.table(
  'audit_events',
  {
    id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    tenantId: uuid().references(() => tenants.id),
    actorId: uuid().references(() => users.id),
    actorRole: text(),
    /** En la caja: el administrador que autorizó a nombre de quien opera (Fase 4). */
    onBehalfOf: uuid().references(() => users.id),
    action: text().notNull(),
    entity: text().notNull(),
    entityId: text(),
    before: jsonb(),
    after: jsonb(),
    reason: text(),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('audit_events_action', sql`${t.action} ~ '^[A-Z][A-Z_]{2,59}$'`),
    index('audit_events_tenant_at_idx').on(t.tenantId, t.at.desc()),
  ],
);
