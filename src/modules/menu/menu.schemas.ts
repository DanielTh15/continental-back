import { z } from 'zod';
import { MAX_FEATURED } from '../../core/db/schema';

const name = (what: string, max: number) =>
  z
    .string({ message: `Escribe el nombre ${what}` })
    .trim()
    .min(1, `Escribe el nombre ${what}`)
    .max(max, `El nombre ${what} admite hasta ${max} letras`);

/** Pesos enteros, sin centavos. */
const price = (max: number) =>
  z
    .number({ message: 'Escribe el precio en pesos' })
    .int('El precio va en pesos, sin centavos')
    .min(0, 'El precio no puede ser negativo')
    .max(max, `El precio no puede pasar de $${max.toLocaleString('es-CO')}`);

const id = z.string().uuid('Identificador inválido');

const atLeastOne = <T extends Record<string, unknown>>(v: T) =>
  Object.values(v).some((x) => x !== undefined);
const NO_CHANGES = 'No hay cambios para guardar';

// ---- Estaciones de cocina -------------------------------------------------------------------
export const createStationSchema = z.object({
  name: name('de la estación', 40),
});
export type CreateStation = z.infer<typeof createStationSchema>;

export const updateStationSchema = z
  .object({
    name: name('de la estación', 40).optional(),
    isActive: z.boolean().optional(),
  })
  .refine(atLeastOne, NO_CHANGES);
export type UpdateStation = z.infer<typeof updateStationSchema>;

// ---- Categorías ---------------------------------------------------------------------------------
const color = z
  .string({ message: 'Elige un color' })
  .regex(/^#[0-9a-fA-F]{6}$/, 'El color debe ser #RRGGBB');

export const createCategorySchema = z.object({
  name: name('de la categoría', 60),
  color,
  /** null = sin estación (va a la primera estación activa en la Fase 3). */
  stationId: id.nullable(),
});
export type CreateCategory = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = z
  .object({
    name: name('de la categoría', 60).optional(),
    color: color.optional(),
    stationId: id.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine(atLeastOne, NO_CHANGES);
export type UpdateCategory = z.infer<typeof updateCategorySchema>;

// ---- Productos y variantes ------------------------------------------------------------------
export const variantInputSchema = z.object({
  name: name('de la variante', 40),
  priceCop: price(10_000_000),
});

const description = z
  .string()
  .trim()
  .max(300, 'La descripción admite hasta 300 letras')
  .transform((v) => (v === '' ? null : v))
  .nullable();

const groupIds = z
  .array(id)
  .max(20, 'Un producto admite hasta 20 grupos de adicionales')
  .refine((ids) => new Set(ids).size === ids.length, 'Hay grupos repetidos');

export const createProductSchema = z.object({
  categoryId: id,
  name: name('del producto', 80),
  description: description.optional(),
  variants: z
    .array(variantInputSchema)
    .min(1, 'El producto necesita al menos un precio')
    .max(20, 'Un producto admite hasta 20 variantes')
    .refine(
      (vs) => new Set(vs.map((v) => v.name.toLowerCase())).size === vs.length,
      'Hay dos variantes con el mismo nombre',
    ),
  modifierGroupIds: groupIds.optional(),
});
export type CreateProduct = z.infer<typeof createProductSchema>;

const promoSchema = z
  .strictObject({
    kind: z.enum(['DOS_X_UNO', 'DESCUENTO', 'COMBO'], {
      message: 'Elige el tipo de promoción',
    }),
    percent: z
      .number({ message: 'Escribe el porcentaje' })
      .int('Solo números enteros')
      .min(1, 'Mínimo 1 %')
      .max(90, 'Máximo 90 %')
      .nullish(),
  })
  .refine((p) => p.kind !== 'DESCUENTO' || !!p.percent, {
    message: 'Escribe el porcentaje del descuento',
    path: ['percent'],
  });

export const updateProductSchema = z
  .object({
    categoryId: id.optional(),
    name: name('del producto', 80).optional(),
    description: description.optional(),
    isActive: z.boolean().optional(),
    modifierGroupIds: groupIds.optional(),
    /** Promoción: 2x1, descuento (1 a 90 %) o combo; null la quita. */
    promo: promoSchema.nullable().optional(),
  })
  .refine(atLeastOne, NO_CHANGES);
export type UpdateProduct = z.infer<typeof updateProductSchema>;

export const soldOutSchema = z.object({
  soldOut: z.boolean({ message: 'Indica si está agotado' }),
});
export type SoldOut = z.infer<typeof soldOutSchema>;

export const createVariantSchema = variantInputSchema;
export type CreateVariant = z.infer<typeof createVariantSchema>;

export const updateVariantSchema = z
  .object({
    name: name('de la variante', 40).optional(),
    priceCop: price(10_000_000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine(atLeastOne, NO_CHANGES);
export type UpdateVariant = z.infer<typeof updateVariantSchema>;

// ---- Adicionales ----------------------------------------------------------------------------
const selectCount = (label: string) =>
  z
    .number({ message: `Escribe ${label}` })
    .int(`${label} debe ser un número entero`)
    .min(0, `${label} no puede ser negativo`)
    .max(20, `${label} no puede pasar de 20`);

export const createGroupSchema = z
  .object({
    name: name('del grupo', 60),
    minSelect: selectCount('el mínimo'),
    maxSelect: selectCount('el máximo').min(1, 'El máximo debe ser al menos 1'),
  })
  .refine((g) => g.maxSelect >= g.minSelect, {
    message: 'El máximo no puede ser menor que el mínimo',
    path: ['maxSelect'],
  });
export type CreateGroup = z.infer<typeof createGroupSchema>;

export const updateGroupSchema = z
  .object({
    name: name('del grupo', 60).optional(),
    minSelect: selectCount('el mínimo').optional(),
    maxSelect: selectCount('el máximo')
      .min(1, 'El máximo debe ser al menos 1')
      .optional(),
    isActive: z.boolean().optional(),
  })
  .refine(atLeastOne, NO_CHANGES);
export type UpdateGroup = z.infer<typeof updateGroupSchema>;

export const createModifierSchema = z.object({
  name: name('del adicional', 60),
  priceDeltaCop: price(1_000_000),
});
export type CreateModifier = z.infer<typeof createModifierSchema>;

export const updateModifierSchema = z
  .object({
    name: name('del adicional', 60).optional(),
    priceDeltaCop: price(1_000_000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine(atLeastOne, NO_CHANGES);
export type UpdateModifier = z.infer<typeof updateModifierSchema>;

// ---- Orden ----------------------------------------------------------------------------------------
export const REORDER_KINDS = [
  'stations',
  'categories',
  'products',
  'variants',
  'modifierGroups',
  'modifiers',
] as const;
export type ReorderKind = (typeof REORDER_KINDS)[number];

export const reorderSchema = z.object({
  kind: z.enum(REORDER_KINDS, { message: 'Tipo de lista inválido' }),
  ids: z
    .array(id)
    .min(1, 'La lista está vacía')
    .max(500, 'La lista es demasiado larga')
    .refine(
      (ids) => new Set(ids).size === ids.length,
      'Hay elementos repetidos',
    ),
});
export type Reorder = z.infer<typeof reorderSchema>;

// ---- Destacados en la carta pública ---------------------------------------------------------------
export const featuredSchema = z.object({
  productIds: z
    .array(id)
    .max(MAX_FEATURED, `Puedes destacar hasta ${MAX_FEATURED} platos`)
    .refine((ids) => new Set(ids).size === ids.length, 'Hay platos repetidos'),
});
export type Featured = z.infer<typeof featuredSchema>;
