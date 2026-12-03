import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  smallint,
  text,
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
  sortOrder,
  tenantRef,
  UUID_RE,
  updatedAt,
} from './common';
import { branches, tenants } from './platform';

/** Platos que se pueden destacar a la vez en la carta pública (el carrusel de la portada). */
export const MAX_FEATURED = 5;

/*
 * Catálogo del restaurante: estaciones de cocina, carta, salón y medios de pago.
 * Reglas: nada se borra (se desactiva) y las FKs compuestas (id, tenant_id) impiden mezclar
 * datos de dos restaurantes aunque falle el código.
 */

export const kitchenStations = pos.table(
  'kitchen_stations',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    branchId: uuid().notNull(),
    name: text().notNull(),
    sort: sortOrder(),
    isActive: isActive(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('kitchen_stations_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('kitchen_stations_name_uq').on(
      t.branchId,
      sql`lower(${t.name})`,
    ),
    foreignKey({
      name: 'kitchen_stations_branch_id_fk',
      columns: [t.branchId, t.tenantId],
      foreignColumns: [branches.id, branches.tenantId],
    }),
    check(
      'kitchen_stations_name_len',
      sql`char_length(btrim(${t.name})) between 1 and 40`,
    ),
  ],
);

export const menuCategories = pos.table(
  'menu_categories',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    name: text().notNull(),
    /** Color de la categoría que elige el administrador (dato, no estilo fijo de un componente). */
    color: text().notNull().default('#64748b'),
    stationId: uuid(),
    sort: sortOrder(),
    isActive: isActive(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('menu_categories_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('menu_categories_name_uq').on(
      t.tenantId,
      sql`lower(${t.name})`,
    ),
    foreignKey({
      name: 'menu_categories_station_id_fk',
      columns: [t.stationId, t.tenantId],
      foreignColumns: [kitchenStations.id, kitchenStations.tenantId],
    }),
    check(
      'menu_categories_name_len',
      sql`char_length(btrim(${t.name})) between 1 and 60`,
    ),
    check('menu_categories_color', sql`${t.color} ~ '^#[0-9a-fA-F]{6}$'`),
  ],
);

export const products = pos.table(
  'products',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    categoryId: uuid().notNull(),
    name: text().notNull(),
    description: text(),
    /** Foto opcional (clave de la imagen; ver modules/media). */
    photoKey: text(),
    sort: sortOrder(),
    isActive: isActive(),
    /** Agotado por hoy ("86"): se ve en la carta pero avisa al tomar el pedido. */
    isSoldOut: boolean().notNull().default(false),
    /** Destacado en la carta pública: su puesto en el carrusel (1 a 5), o null si no lo está. */
    featuredRank: smallint(),
    /**
     * Promoción (experimental): DOS_X_UNO (por el precio de uno van dos), DESCUENTO (el precio
     * baja `promoPct` %) o COMBO. Los códigos de descuento no aplican a productos en promoción.
     */
    promoKind: text(),
    promoPct: smallint(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('products_id_tenant').on(t.id, t.tenantId),
    check(
      'products_featured_rank',
      sql`${t.featuredRank} between 1 and ${sql.raw(String(MAX_FEATURED))}`,
    ),
    uniqueIndex('products_featured_uq')
      .on(t.tenantId, t.featuredRank)
      .where(sql`${t.featuredRank} is not null`),
    foreignKey({
      name: 'products_category_id_fk',
      columns: [t.categoryId, t.tenantId],
      foreignColumns: [menuCategories.id, menuCategories.tenantId],
    }),
    uniqueIndex('products_name_uq').on(t.categoryId, sql`lower(${t.name})`),
    index('products_tenant_idx').on(t.tenantId, t.categoryId),
    check(
      'products_name_len',
      sql`char_length(btrim(${t.name})) between 1 and 80`,
    ),
    check(
      'products_promo',
      sql`(${t.promoKind} is null and ${t.promoPct} is null) or (${t.promoKind} in ('DOS_X_UNO', 'COMBO') and ${t.promoPct} is null) or (${t.promoKind} = 'DESCUENTO' and ${t.promoPct} between 1 and 90)`,
    ),
    check('products_photo_key', sql`${t.photoKey} ~ ${sql.raw(UUID_RE)}`),
  ],
);

/** El precio vive en la variante ("Único", "En agua", "En leche"). */
export const productVariants = pos.table(
  'product_variants',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    productId: uuid().notNull(),
    name: text().notNull().default('Único'),
    priceCop: cop().notNull(),
    sort: sortOrder(),
    isActive: isActive(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('product_variants_id_tenant').on(t.id, t.tenantId),
    foreignKey({
      name: 'product_variants_product_id_fk',
      columns: [t.productId, t.tenantId],
      foreignColumns: [products.id, products.tenantId],
    }),
    uniqueIndex('product_variants_name_uq').on(
      t.productId,
      sql`lower(${t.name})`,
    ),
    check('product_variants_price', sql`${t.priceCop} between 0 and 10000000`),
    check(
      'product_variants_name_len',
      sql`char_length(btrim(${t.name})) between 1 and 40`,
    ),
  ],
);

export const modifierGroups = pos.table(
  'modifier_groups',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    name: text().notNull(),
    minSelect: integer().notNull().default(0),
    maxSelect: integer().notNull().default(10),
    sort: sortOrder(),
    isActive: isActive(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('modifier_groups_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('modifier_groups_name_uq').on(
      t.tenantId,
      sql`lower(${t.name})`,
    ),
    check(
      'modifier_groups_select',
      sql`${t.minSelect} >= 0 and ${t.maxSelect} >= 1 and ${t.maxSelect} >= ${t.minSelect}`,
    ),
    check(
      'modifier_groups_name_len',
      sql`char_length(btrim(${t.name})) between 1 and 60`,
    ),
  ],
);

export const modifiers = pos.table(
  'modifiers',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    groupId: uuid().notNull(),
    name: text().notNull(),
    priceDeltaCop: cop().notNull().default(0),
    sort: sortOrder(),
    isActive: isActive(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('modifiers_id_tenant').on(t.id, t.tenantId),
    foreignKey({
      name: 'modifiers_group_id_fk',
      columns: [t.groupId, t.tenantId],
      foreignColumns: [modifierGroups.id, modifierGroups.tenantId],
    }),
    uniqueIndex('modifiers_name_uq').on(t.groupId, sql`lower(${t.name})`),
    check('modifiers_price', sql`${t.priceDeltaCop} between 0 and 1000000`),
    check(
      'modifiers_name_len',
      sql`char_length(btrim(${t.name})) between 1 and 60`,
    ),
  ],
);

export const productModifierGroups = pos.table(
  'product_modifier_groups',
  {
    tenantId: tenantRef().references(() => tenants.id),
    productId: uuid().notNull(),
    groupId: uuid().notNull(),
    sort: sortOrder(),
    /** Quitar un grupo de un producto lo desactiva aquí (la API no borra filas). */
    isActive: isActive(),
  },
  (t) => [
    primaryKey({ columns: [t.productId, t.groupId] }),
    foreignKey({
      name: 'product_modifier_groups_product_id_fk',
      columns: [t.productId, t.tenantId],
      foreignColumns: [products.id, products.tenantId],
    }),
    foreignKey({
      name: 'product_modifier_groups_group_id_fk',
      columns: [t.groupId, t.tenantId],
      foreignColumns: [modifierGroups.id, modifierGroups.tenantId],
    }),
  ],
);

export const zones = pos.table(
  'zones',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    branchId: uuid().notNull(),
    name: text().notNull(),
    sort: sortOrder(),
    isActive: isActive(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('zones_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('zones_name_uq').on(t.branchId, sql`lower(${t.name})`),
    foreignKey({
      name: 'zones_branch_id_fk',
      columns: [t.branchId, t.tenantId],
      foreignColumns: [branches.id, branches.tenantId],
    }),
    check(
      'zones_name_len',
      sql`char_length(btrim(${t.name})) between 1 and 40`,
    ),
  ],
);

/** Mesa. Su ocupación NO se guarda aquí: se deriva de los pedidos abiertos (Fase 3). */
export const diningTables = pos.table(
  'dining_tables',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    branchId: uuid().notNull(),
    zoneId: uuid().notNull(),
    label: text().notNull(),
    seats: integer().notNull().default(4),
    sort: sortOrder(),
    isActive: isActive(),
    /** Posición opcional en el plano del salón. */
    posX: integer(),
    posY: integer(),
    /**
     * Código del QR pegado en la mesa (/c/<restaurante>?mesa=<código>): el cliente pide desde ahí sin
     * iniciar sesión. Al azar, para que no se adivine la mesa de otro.
     */
    qrToken: text()
      .notNull()
      .default(
        sql`substr(md5(random()::text || clock_timestamp()::text), 1, 12)`,
      ),
    createdAt: createdAt(),
  },
  (t) => [
    unique('dining_tables_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('dining_tables_qr_token_uq').on(t.tenantId, t.qrToken),
    foreignKey({
      name: 'dining_tables_branch_id_fk',
      columns: [t.branchId, t.tenantId],
      foreignColumns: [branches.id, branches.tenantId],
    }),
    foreignKey({
      name: 'dining_tables_zone_id_fk',
      columns: [t.zoneId, t.tenantId],
      foreignColumns: [zones.id, zones.tenantId],
    }),
    uniqueIndex('dining_tables_label_uq').on(
      t.branchId,
      sql`lower(${t.label})`,
    ),
    check(
      'dining_tables_label_len',
      sql`char_length(btrim(${t.label})) between 1 and 20`,
    ),
    check('dining_tables_seats', sql`${t.seats} between 1 and 50`),
  ],
);

export const paymentMethods = pos.table(
  'payment_methods',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    name: text().notNull(),
    isCash: boolean().notNull().default(false),
    /** Comisión del medio (datáfono, Nequi Negocios...) en puntos básicos. */
    feeBp: bp().notNull().default(0),
    sort: sortOrder(),
    isActive: isActive(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('payment_methods_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('payment_methods_name_uq').on(
      t.tenantId,
      sql`lower(${t.name})`,
    ),
    check('payment_methods_fee', sql`${t.feeBp} between 0 and 5000`),
    check(
      'payment_methods_name_len',
      sql`char_length(btrim(${t.name})) between 1 and 40`,
    ),
  ],
);
