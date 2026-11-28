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
] as const;
export type ThemePreset = (typeof THEME_PRESETS)[number];
/**
 * Temas de la carta pública que ve el cliente (colores en pos-web/src/shared/theme/carta-presets.ts).
 * Van aparte de los del personal: cambiar uno no toca las pantallas del otro.
 */
export const CARTA_PRESETS = ['aji'] as const;
export type CartaPreset = (typeof CARTA_PRESETS)[number];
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
    /** Tema de la carta pública (el cliente). El modo claro u oscuro lo decide su celular. */
    cartaPreset: text().notNull().default('aji'),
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
      'tenant_themes_carta_preset',
      sql.raw(
        `carta_preset in (${CARTA_PRESETS.map((p) => `'${p}'`).join(', ')})`,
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
