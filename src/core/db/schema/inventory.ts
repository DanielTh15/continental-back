import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, id, isActive, pos, tenantRef } from './common';
import { productVariants } from './catalog';
import { tenants, users } from './platform';

/*
 * Inventario (Fase 5). Reglas:
 *  - Las cantidades van en la unidad base del insumo, en enteros: gramos, mililitros o unidades.
 *  - El stock NO se guarda: es la suma del libro (inventory_moves). El libro no se edita ni se
 *    borra: un error se corrige con otro movimiento (ajuste, reversa).
 *  - El costo va en milésimas de peso por unidad base (un gramo de queso cuesta 12,5 COP → 12500),
 *    para no perder precisión con insumos baratos por gramo. El costo de un plato se redondea a
 *    pesos al mostrarlo.
 */

export const INGREDIENT_UNITS = ['g', 'ml', 'und'] as const;
export const MOVE_KINDS = [
  'COMPRA',
  'VENTA',
  'REVERSA',
  'MERMA',
  'AJUSTE',
] as const;

export const ingredients = pos.table(
  'ingredients',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    name: text().notNull(),
    unit: text().notNull(),
    /** Aviso de «hay que comprar» por debajo de esta cantidad. */
    minQty: integer().notNull().default(0),
    /** Costo promedio ponderado por unidad base, en milésimas de peso. */
    unitCostMilli: bigint({ mode: 'number' }).notNull().default(0),
    isActive: isActive(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('ingredients_id_tenant').on(t.id, t.tenantId),
    uniqueIndex('ingredients_name_uq').on(t.tenantId, sql`lower(${t.name})`),
    check('ingredients_unit', sql`${t.unit} in ('g', 'ml', 'und')`),
    check('ingredients_min', sql`${t.minQty} >= 0`),
    check('ingredients_cost', sql`${t.unitCostMilli} >= 0`),
    check(
      'ingredients_name_len',
      sql`char_length(btrim(${t.name})) between 1 and 60`,
    ),
  ],
);

/** Receta de una variante: cuánto de cada insumo lleva UNA unidad del plato. */
export const recipeItems = pos.table(
  'recipe_items',
  {
    tenantId: tenantRef().references(() => tenants.id),
    variantId: uuid().notNull(),
    ingredientId: uuid().notNull(),
    qty: integer().notNull(),
    /** Quitado de la receta (nada se borra; volver a agregarlo lo reactiva). */
    removedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.variantId, t.ingredientId] }),
    foreignKey({
      name: 'recipe_items_variant_id_fk',
      columns: [t.variantId, t.tenantId],
      foreignColumns: [productVariants.id, productVariants.tenantId],
    }),
    foreignKey({
      name: 'recipe_items_ingredient_id_fk',
      columns: [t.ingredientId, t.tenantId],
      foreignColumns: [ingredients.id, ingredients.tenantId],
    }),
    check('recipe_items_qty', sql`${t.qty} between 1 and 1000000`),
  ],
);

/** El libro del inventario: cada entrada y salida, con signo. Solo se insertan filas. */
export const inventoryMoves = pos.table(
  'inventory_moves',
  {
    id: id(),
    tenantId: tenantRef().references(() => tenants.id),
    ingredientId: uuid().notNull(),
    kind: text().notNull(),
    /** + entra, − sale (unidad base). */
    qty: integer().notNull(),
    /** Compras: lo que costó en total (milésimas de peso); el resto, al costo promedio del momento. */
    costMilli: bigint({ mode: 'number' }).notNull().default(0),
    /** Ventas y reversas: el plato del pedido que las causó. */
    orderLineId: uuid(),
    note: text(),
    expiresAt: timestamp({ withTimezone: true }),
    createdBy: uuid().references(() => users.id),
    createdAt: createdAt(),
    /** Jornada en papel (modo contingencia) que creó este registro. */
    contingencyDayId: uuid(),
  },
  (t) => [
    index('inventory_moves_ingredient_idx').on(t.ingredientId, t.createdAt),
    index('inventory_moves_line_idx').on(t.orderLineId),
    foreignKey({
      name: 'inventory_moves_ingredient_id_fk',
      columns: [t.ingredientId, t.tenantId],
      foreignColumns: [ingredients.id, ingredients.tenantId],
    }),
    check(
      'inventory_moves_kind',
      sql`${t.kind} in ('COMPRA', 'VENTA', 'REVERSA', 'MERMA', 'AJUSTE')`,
    ),
    check('inventory_moves_qty', sql`${t.qty} <> 0`),
    check(
      'inventory_moves_sign',
      sql`(${t.kind} in ('COMPRA', 'REVERSA') and ${t.qty} > 0) or (${t.kind} in ('VENTA', 'MERMA') and ${t.qty} < 0) or ${t.kind} = 'AJUSTE'`,
    ),
    check(
      'inventory_moves_line',
      sql`(${t.kind} in ('VENTA', 'REVERSA')) = (${t.orderLineId} is not null)`,
    ),
  ],
);
