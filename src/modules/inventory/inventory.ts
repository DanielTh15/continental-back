import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Module,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  notInArray,
  sql,
} from 'drizzle-orm';
import { z } from 'zod';
import { Responde } from '../../core/api/responde';
import { AccessPolicy } from '../../core/auth/access.policy';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import {
  INGREDIENT_UNITS,
  ingredients,
  inventoryMoves,
  orderLines,
  products,
  productVariants,
  recipeItems,
} from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import { uuidParam } from '../platform/platform.schemas';
import { readSettings } from '../settings/settings';

/*
 * Inventario y recetas (Fase 5). El stock es la suma del libro (inventory_moves); cada venta,
 * reversa, compra, merma o ajuste es una fila nueva. Ver core/db/schema/inventory.ts.
 */

// ---- Contrato -------------------------------------------------------------------------------

const id = z.string().uuid('Identificador inválido');
const qty = (msg: string) =>
  z
    .number({ message: msg })
    .int('Solo números enteros (gramos, mililitros o unidades)')
    .min(1, 'Debe ser mayor que cero')
    .max(10_000_000, 'La cantidad es demasiado alta');
const name = z
  .string({ message: 'Escribe el nombre del insumo' })
  .trim()
  .min(1, 'Escribe el nombre del insumo')
  .max(60, 'El nombre admite hasta 60 letras');
const minQty = z
  .number({ message: 'Escribe el mínimo' })
  .int('Solo números enteros')
  .min(0, 'No puede ser negativo')
  .max(10_000_000, 'El mínimo es demasiado alto');

export const createIngredientSchema = z.object({
  name,
  unit: z.enum(INGREDIENT_UNITS, {
    message: 'Elige gramos, mililitros o unidades',
  }),
  minQty,
});
export const updateIngredientSchema = z
  .object({
    name: name.optional(),
    minQty: minQty.optional(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (v) => Object.values(v).some((x) => x !== undefined),
    'No hay cambios para guardar',
  );
export const purchaseSchema = z.object({
  ingredientId: id,
  qty: qty('Escribe cuánto compraste'),
  totalCop: z
    .number({ message: 'Escribe cuánto costó' })
    .int('Solo pesos enteros')
    .min(0, 'No puede ser negativo')
    .max(100_000_000, 'El valor es demasiado alto'),
  expiresAt: z.string().date('Fecha inválida').nullable().optional(),
  note: z.string().trim().max(200).nullable().optional(),
});
export const wasteSchema = z.object({
  ingredientId: id,
  qty: qty('Escribe cuánto se perdió'),
  reason: z
    .string({ message: 'Escribe el motivo' })
    .trim()
    .min(3, 'Escribe el motivo (mínimo 3 letras)')
    .max(200),
});
export const countSchema = z.object({
  items: z
    .array(
      z.object({
        ingredientId: id,
        countedQty: z
          .number({ message: 'Escribe lo contado' })
          .int('Solo números enteros')
          .min(0, 'No puede ser negativo')
          .max(10_000_000),
      }),
    )
    .min(1, 'Cuenta al menos un insumo')
    .max(500)
    .refine(
      (xs) => new Set(xs.map((x) => x.ingredientId)).size === xs.length,
      'Hay insumos repetidos',
    ),
  note: z.string().trim().max(200).nullable().optional(),
});
export const recipeSchema = z.object({
  items: z
    .array(z.object({ ingredientId: id, qty: qty('Escribe cuánto lleva') }))
    .max(40, 'Una receta admite hasta 40 insumos')
    .refine(
      (xs) => new Set(xs.map((x) => x.ingredientId)).size === xs.length,
      'Hay insumos repetidos',
    ),
});
type CreateIngredient = z.infer<typeof createIngredientSchema>;
type UpdateIngredient = z.infer<typeof updateIngredientSchema>;
export type Purchase = z.infer<typeof purchaseSchema>;
export type Waste = z.infer<typeof wasteSchema>;
export type Count = z.infer<typeof countSchema>;
type Recipe = z.infer<typeof recipeSchema>;

const unitSchema = z.enum(INGREDIENT_UNITS);
export const ingredientViewSchema = z
  .object({
    id,
    name: z.string(),
    unit: unitSchema,
    minQty: z.number().int(),
    /** Costo promedio por unidad base, en milésimas de peso. */
    unitCostMilli: z.number().int(),
    stockQty: z.number().int(),
    /** Valor del stock (en pesos, redondeado). */
    valueCop: z.number().int(),
    low: z.boolean(),
    isActive: z.boolean(),
  })
  .meta({ id: 'Ingredient' });
export const inventoryViewSchema = z
  .object({
    ingredients: z.array(ingredientViewSchema),
    /** Platos vendidos en los últimos 7 días que no tienen receta (no descuentan inventario). */
    soldWithoutRecipe: z.array(
      z.object({ variantId: id, name: z.string(), qty: z.number().int() }),
    ),
  })
  .meta({ id: 'InventoryView' });
export const moveViewSchema = z
  .object({
    id,
    ingredientId: id,
    ingredientName: z.string(),
    kind: z.string(),
    qty: z.number().int(),
    costCop: z.number().int(),
    note: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'InventoryMove' });
export const varianceSchema = z
  .object({
    variance: z.array(
      z.object({
        ingredientId: id,
        name: z.string(),
        unit: unitSchema,
        expectedQty: z.number().int(),
        countedQty: z.number().int(),
        diffQty: z.number().int(),
        diffCop: z.number().int(),
      }),
    ),
  })
  .meta({ id: 'CountVariance' });
export const recipeViewSchema = z
  .object({
    variantId: id,
    productName: z.string(),
    variantName: z.string(),
    priceCop: z.number().int(),
    /** Costo de los insumos de una unidad del plato, en pesos. */
    costCop: z.number().int(),
    /** Margen sobre el precio, en puntos básicos (6500 = 65 %). null sin precio. */
    marginBp: z.number().int().nullable(),
    items: z.array(
      z.object({
        ingredientId: id,
        name: z.string(),
        unit: unitSchema,
        qty: z.number().int(),
        costCop: z.number().int(),
      }),
    ),
  })
  .meta({ id: 'RecipeView' });

// ---- Descuento por ventas (lo llaman pedidos y caja) ----------------------------------------

/** milésimas de peso → pesos, redondeado. */
const toCop = (milli: number) => Math.round(milli / 1000);

/** Contingencia: los movimientos digitados del papel llevan su hora original y la jornada. */
export interface PaperStamp {
  at: Date;
  contingencyDayId: string;
}
const stamp = (extra?: PaperStamp) =>
  extra
    ? { createdAt: extra.at, contingencyDayId: extra.contingencyDayId }
    : {};

/**
 * Descuenta el inventario de esos platos según su receta. Un plato que ya descontó no vuelve a
 * hacerlo; uno sin receta no descuenta (aparece en «vendidos sin receta").
 */
export async function depleteLines(
  tx: Tx,
  tenantId: string,
  lineIds: string[],
  userId: string | null,
  extra?: PaperStamp,
) {
  if (!lineIds.length) return;
  const rows = await tx
    .select({
      lineId: orderLines.id,
      lineQty: orderLines.qty,
      ingredientId: recipeItems.ingredientId,
      perUnit: recipeItems.qty,
      unitCostMilli: ingredients.unitCostMilli,
    })
    .from(orderLines)
    .innerJoin(
      recipeItems,
      and(
        eq(recipeItems.variantId, orderLines.variantId),
        isNull(recipeItems.removedAt),
      ),
    )
    .innerJoin(ingredients, eq(ingredients.id, recipeItems.ingredientId))
    .where(
      and(
        inArray(orderLines.id, lineIds),
        sql`${orderLines.status} <> 'ANULADO'`,
        sql`not exists (select 1 from pos.inventory_moves m where m.order_line_id = "order_lines"."id" and m.kind = 'VENTA')`,
      ),
    );
  if (!rows.length) return;
  await tx.insert(inventoryMoves).values(
    rows.map((r) => {
      const q = r.lineQty * r.perUnit;
      return {
        id: newId(),
        tenantId,
        ingredientId: r.ingredientId,
        kind: 'VENTA',
        qty: -q,
        costMilli: q * r.unitCostMilli,
        orderLineId: r.lineId,
        createdBy: userId,
        ...stamp(extra),
      };
    }),
  );
}

/** Platos que se envían a cocina: descuentan ahora si así está configurado. */
export async function onLinesFired(
  tx: Tx,
  tenantId: string,
  lineIds: string[],
  userId: string | null,
) {
  const s = await readSettings(tx, tenantId);
  if (s.depleteOn === 'SEND_TO_KITCHEN')
    await depleteLines(tx, tenantId, lineIds, userId);
}

/** Pedido pagado: si el descuento es al pagar, descuenta todos sus platos vigentes. */
export async function onOrderPaid(
  tx: Tx,
  tenantId: string,
  orderId: string,
  userId: string | null,
) {
  const s = await readSettings(tx, tenantId);
  if (s.depleteOn !== 'PAYMENT') return;
  const lines = await tx
    .select({ id: orderLines.id })
    .from(orderLines)
    .where(eq(orderLines.orderId, orderId));
  await depleteLines(
    tx,
    tenantId,
    lines.map((l) => l.id),
    userId,
  );
}

/**
 * Plato anulado ANTES de prepararse: devuelve exactamente lo que descontó. Si ya se estaba
 * preparando, lo gastado no vuelve (queda como venta anulada en los informes).
 */
export async function reverseLines(
  tx: Tx,
  tenantId: string,
  lineIds: string[],
  userId: string | null,
) {
  if (!lineIds.length) return;
  const sold = await tx
    .select({
      ingredientId: inventoryMoves.ingredientId,
      qty: inventoryMoves.qty,
      costMilli: inventoryMoves.costMilli,
      lineId: inventoryMoves.orderLineId,
    })
    .from(inventoryMoves)
    .where(
      and(
        inArray(inventoryMoves.orderLineId, lineIds),
        eq(inventoryMoves.kind, 'VENTA'),
        sql`not exists (select 1 from pos.inventory_moves r where r.order_line_id = "inventory_moves"."order_line_id" and r.ingredient_id = "inventory_moves"."ingredient_id" and r.kind = 'REVERSA')`,
      ),
    );
  if (!sold.length) return;
  await tx.insert(inventoryMoves).values(
    sold.map((m) => ({
      id: newId(),
      tenantId,
      ingredientId: m.ingredientId,
      kind: 'REVERSA',
      qty: -m.qty,
      costMilli: m.costMilli,
      orderLineId: m.lineId,
      note: 'Plato anulado antes de prepararse',
      createdBy: userId,
    })),
  );
}

// ---- Servicio ---------------------------------------------------------------------------------

const stockSql = sql<number>`coalesce((select sum(m.qty) from pos.inventory_moves m where m.ingredient_id = "ingredients"."id"), 0)::int`;

@Injectable()
export class InventoryService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
  ) {}

  private run<T>(fn: (tx: Tx, tenantId: string, userId: string) => Promise<T>) {
    const scope = tenantScopeOf(this.auth.requireUser());
    return inTenant(this.db, scope, (tx) =>
      fn(tx, scope.tenantId, scope.userId!),
    );
  }

  view() {
    return this.run(async (tx, tenantId) => {
      const list = await this.ingredientsOf(tx, tenantId);
      const since = new Date(Date.now() - 7 * 86_400_000);
      const sold = await tx
        .select({
          variantId: orderLines.variantId,
          name: sql<string>`max(${orderLines.productName} || case when ${orderLines.variantName} = 'Único' then '' else ' · ' || ${orderLines.variantName} end)`,
          qty: sql<number>`sum(${orderLines.qty})::int`,
        })
        .from(orderLines)
        .where(
          and(
            gte(orderLines.firedAt, since),
            sql`${orderLines.status} <> 'ANULADO'`,
            sql`not exists (select 1 from pos.recipe_items ri where ri.variant_id = "order_lines"."variant_id" and ri.removed_at is null)`,
          ),
        )
        .groupBy(orderLines.variantId)
        .orderBy(desc(sql`sum(${orderLines.qty})`))
        .limit(50);
      return { ingredients: list, soldWithoutRecipe: sold };
    });
  }

  private async ingredientsOf(tx: Tx, tenantId: string, ids?: string[]) {
    const rows = await tx
      .select({
        id: ingredients.id,
        name: ingredients.name,
        unit: ingredients.unit,
        minQty: ingredients.minQty,
        unitCostMilli: ingredients.unitCostMilli,
        isActive: ingredients.isActive,
        stockQty: stockSql,
      })
      .from(ingredients)
      .where(
        and(
          eq(ingredients.tenantId, tenantId),
          ids ? inArray(ingredients.id, ids) : undefined,
        ),
      )
      .orderBy(ingredients.name);
    return rows.map((r) => ({
      ...r,
      unit: r.unit as (typeof INGREDIENT_UNITS)[number],
      valueCop: toCop(Math.max(0, r.stockQty) * r.unitCostMilli),
      low: r.isActive && r.stockQty <= r.minQty,
    }));
  }

  private async one(tx: Tx, tenantId: string, ingredientId: string) {
    const [row] = await this.ingredientsOf(tx, tenantId, [ingredientId]);
    if (!row)
      throw new BusinessError(
        'NO_ENCONTRADO',
        'No encontramos ese insumo.',
        404,
      );
    return row;
  }

  create(body: CreateIngredient) {
    return this.run(async (tx, tenantId) => {
      const newIdValue = newId();
      try {
        await tx
          .insert(ingredients)
          .values({ id: newIdValue, tenantId, ...body });
      } catch (e) {
        throw duplicateName(e);
      }
      return this.one(tx, tenantId, newIdValue);
    });
  }

  update(ingredientId: string, body: UpdateIngredient) {
    return this.run(async (tx, tenantId) => {
      await this.one(tx, tenantId, ingredientId);
      try {
        await tx
          .update(ingredients)
          .set(body)
          .where(eq(ingredients.id, ingredientId));
      } catch (e) {
        throw duplicateName(e);
      }
      return this.one(tx, tenantId, ingredientId);
    });
  }

  /** Compra: entra al libro y recalcula el costo promedio ponderado. */
  purchase(body: Purchase) {
    return this.run((tx, tenantId, userId) =>
      this.purchaseIn(tx, tenantId, userId, body),
    );
  }

  async purchaseIn(
    tx: Tx,
    tenantId: string,
    userId: string,
    body: Purchase,
    extra?: PaperStamp,
  ) {
    // Bloquea el insumo: dos compras a la vez no pierden el promedio.
    await tx
      .select({ id: ingredients.id })
      .from(ingredients)
      .where(eq(ingredients.id, body.ingredientId))
      .for('update');
    const cur = await this.one(tx, tenantId, body.ingredientId);
    const costMilli = body.totalCop * 1000;
    const stock = Math.max(0, cur.stockQty);
    const avg = Math.round(
      (stock * cur.unitCostMilli + costMilli) / (stock + body.qty),
    );
    await tx.insert(inventoryMoves).values({
      id: newId(),
      tenantId,
      ingredientId: body.ingredientId,
      kind: 'COMPRA',
      qty: body.qty,
      costMilli,
      note: body.note ?? null,
      expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
      createdBy: userId,
      ...stamp(extra),
    });
    await tx
      .update(ingredients)
      .set({ unitCostMilli: avg })
      .where(eq(ingredients.id, body.ingredientId));
    return this.one(tx, tenantId, body.ingredientId);
  }

  waste(body: Waste) {
    return this.run((tx, tenantId, userId) =>
      this.wasteIn(tx, tenantId, userId, body),
    );
  }

  async wasteIn(
    tx: Tx,
    tenantId: string,
    userId: string,
    body: Waste,
    extra?: PaperStamp,
  ) {
    const cur = await this.one(tx, tenantId, body.ingredientId);
    await tx.insert(inventoryMoves).values({
      id: newId(),
      tenantId,
      ingredientId: body.ingredientId,
      kind: 'MERMA',
      qty: -body.qty,
      costMilli: body.qty * cur.unitCostMilli,
      note: body.reason,
      createdBy: userId,
      ...stamp(extra),
    });
    return this.one(tx, tenantId, body.ingredientId);
  }

  /** Conteo físico: ajusta el libro a lo contado y devuelve la varianza (lo que faltó o sobró). */
  count(body: Count) {
    return this.run((tx, tenantId, userId) =>
      this.countIn(tx, tenantId, userId, body),
    );
  }

  async countIn(
    tx: Tx,
    tenantId: string,
    userId: string,
    body: Count,
    extra?: PaperStamp,
  ) {
    const ids = body.items.map((i) => i.ingredientId);
    const current = await this.ingredientsOf(tx, tenantId, ids);
    if (current.length !== ids.length)
      throw new BusinessError(
        'NO_ENCONTRADO',
        'Alguno de los insumos no existe.',
        404,
      );
    const byId = new Map(current.map((c) => [c.id, c]));
    const variance = body.items.map((i) => {
      const c = byId.get(i.ingredientId)!;
      const diffQty = i.countedQty - c.stockQty;
      return {
        ingredientId: c.id,
        name: c.name,
        unit: c.unit,
        expectedQty: c.stockQty,
        countedQty: i.countedQty,
        diffQty,
        diffCop: toCop(diffQty * c.unitCostMilli),
        unitCostMilli: c.unitCostMilli,
      };
    });
    const adjust = variance.filter((v) => v.diffQty !== 0);
    if (adjust.length)
      await tx.insert(inventoryMoves).values(
        adjust.map((v) => ({
          id: newId(),
          tenantId,
          ingredientId: v.ingredientId,
          kind: 'AJUSTE',
          qty: v.diffQty,
          costMilli: Math.abs(v.diffQty) * v.unitCostMilli,
          note:
            (body.note ? `${body.note} · ` : '') +
            (v.expectedQty < 0
              ? 'Conteo (venía en negativo: ¿faltaron compras por registrar?)'
              : 'Conteo'),
          createdBy: userId,
          ...stamp(extra),
        })),
      );
    return {
      variance: variance.map((v) => ({
        ingredientId: v.ingredientId,
        name: v.name,
        unit: v.unit,
        expectedQty: v.expectedQty,
        countedQty: v.countedQty,
        diffQty: v.diffQty,
        diffCop: v.diffCop,
      })),
    };
  }

  moves(ingredientId?: string) {
    return this.run(async (tx, tenantId) => {
      const rows = await tx
        .select({
          id: inventoryMoves.id,
          ingredientId: inventoryMoves.ingredientId,
          ingredientName: ingredients.name,
          kind: inventoryMoves.kind,
          qty: inventoryMoves.qty,
          costMilli: inventoryMoves.costMilli,
          note: inventoryMoves.note,
          createdAt: inventoryMoves.createdAt,
        })
        .from(inventoryMoves)
        .innerJoin(ingredients, eq(ingredients.id, inventoryMoves.ingredientId))
        .where(
          and(
            eq(inventoryMoves.tenantId, tenantId),
            ingredientId
              ? eq(inventoryMoves.ingredientId, ingredientId)
              : undefined,
          ),
        )
        .orderBy(desc(inventoryMoves.createdAt), desc(inventoryMoves.id))
        .limit(200);
      return {
        moves: rows.map(({ costMilli, createdAt, ...m }) => ({
          ...m,
          costCop: toCop(costMilli),
          createdAt: createdAt.toISOString(),
        })),
      };
    });
  }

  recipes() {
    return this.run((tx, tenantId) => this.recipesOf(tx, tenantId));
  }

  private async recipesOf(tx: Tx, tenantId: string, variantId?: string) {
    const variants = await tx
      .select({
        variantId: productVariants.id,
        productName: products.name,
        variantName: productVariants.name,
        priceCop: productVariants.priceCop,
      })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(
        and(
          eq(productVariants.tenantId, tenantId),
          eq(products.isActive, true),
          eq(productVariants.isActive, true),
          variantId ? eq(productVariants.id, variantId) : undefined,
        ),
      )
      .orderBy(products.name, productVariants.name);
    const items = await tx
      .select({
        variantId: recipeItems.variantId,
        ingredientId: recipeItems.ingredientId,
        name: ingredients.name,
        unit: ingredients.unit,
        qty: recipeItems.qty,
        unitCostMilli: ingredients.unitCostMilli,
      })
      .from(recipeItems)
      .innerJoin(ingredients, eq(ingredients.id, recipeItems.ingredientId))
      .where(
        and(
          eq(recipeItems.tenantId, tenantId),
          isNull(recipeItems.removedAt),
          variantId ? eq(recipeItems.variantId, variantId) : undefined,
        ),
      )
      .orderBy(ingredients.name);
    return {
      recipes: variants.map((v) => {
        const mine = items.filter((i) => i.variantId === v.variantId);
        const costMilli = mine.reduce((s, i) => s + i.qty * i.unitCostMilli, 0);
        const costCop = toCop(costMilli);
        return {
          ...v,
          costCop,
          marginBp:
            v.priceCop > 0
              ? Math.round(((v.priceCop - costCop) * 10_000) / v.priceCop)
              : null,
          items: mine.map((i) => ({
            ingredientId: i.ingredientId,
            name: i.name,
            unit: i.unit as (typeof INGREDIENT_UNITS)[number],
            qty: i.qty,
            costCop: toCop(i.qty * i.unitCostMilli),
          })),
        };
      }),
    };
  }

  /** Reemplaza la receta de una variante (lista vacía = sin receta). */
  saveRecipe(variantId: string, body: Recipe) {
    return this.run(async (tx, tenantId) => {
      const { recipes } = await this.recipesOf(tx, tenantId, variantId);
      if (!recipes.length)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese plato.',
          404,
        );
      const ids = body.items.map((i) => i.ingredientId);
      if (ids.length) {
        const found = await this.ingredientsOf(tx, tenantId, ids);
        if (found.length !== ids.length)
          throw new BusinessError(
            'NO_ENCONTRADO',
            'Alguno de los insumos no existe.',
            404,
          );
      }
      // Nada se borra: lo que sale de la receta queda marcado como quitado.
      await tx
        .update(recipeItems)
        .set({ removedAt: new Date() })
        .where(
          and(
            eq(recipeItems.variantId, variantId),
            isNull(recipeItems.removedAt),
            ids.length ? notInArray(recipeItems.ingredientId, ids) : undefined,
          ),
        );
      if (body.items.length)
        await tx
          .insert(recipeItems)
          .values(body.items.map((i) => ({ tenantId, variantId, ...i })))
          .onConflictDoUpdate({
            target: [recipeItems.variantId, recipeItems.ingredientId],
            set: { qty: sql`excluded.qty`, removedAt: null },
          });
      return (await this.recipesOf(tx, tenantId, variantId)).recipes[0]!;
    });
  }
}

function duplicateName(e: unknown) {
  const code =
    (e as { cause?: { code?: string }; code?: string })?.cause?.code ??
    (e as { code?: string })?.code;
  if (code === '23505')
    return new BusinessError(
      'NOMBRE_REPETIDO',
      'Ya hay un insumo con ese nombre.',
      409,
    );
  return e;
}

// ---- HTTP ---------------------------------------------------------------------------------------

const movesQuery = z.object({ ingredientId: id.optional() });

/** Administración → Inventario. */
@Controller('inventory')
@Can(AccessPolicy, 'tenantAdmin')
export class InventoryController {
  constructor(private readonly inv: InventoryService) {}

  @Get()
  @Responde(inventoryViewSchema)
  view() {
    return this.inv.view();
  }

  @Post('ingredients')
  @Responde(ingredientViewSchema, { status: 201 })
  create(@Body({ schema: createIngredientSchema }) body: CreateIngredient) {
    return this.inv.create(body);
  }

  @Patch('ingredients/:id')
  @Responde(ingredientViewSchema)
  update(
    @Param('id', { schema: uuidParam }) ingredientId: string,
    @Body({ schema: updateIngredientSchema }) body: UpdateIngredient,
  ) {
    return this.inv.update(ingredientId, body);
  }

  @Post('purchases')
  @Responde(ingredientViewSchema, { status: 201 })
  purchase(@Body({ schema: purchaseSchema }) body: Purchase) {
    return this.inv.purchase(body);
  }

  @Post('waste')
  @Responde(ingredientViewSchema, { status: 201 })
  waste(@Body({ schema: wasteSchema }) body: Waste) {
    return this.inv.waste(body);
  }

  @Post('counts')
  @HttpCode(200)
  @Responde(varianceSchema)
  count(@Body({ schema: countSchema }) body: Count) {
    return this.inv.count(body);
  }

  @Get('moves')
  @Responde(z.object({ moves: z.array(moveViewSchema) }))
  moves(@Query({ schema: movesQuery }) q: z.infer<typeof movesQuery>) {
    return this.inv.moves(q.ingredientId);
  }

  @Get('recipes')
  @Responde(z.object({ recipes: z.array(recipeViewSchema) }))
  recipes() {
    return this.inv.recipes();
  }

  @Put('recipes/:variantId')
  @Responde(recipeViewSchema)
  saveRecipe(
    @Param('variantId', { schema: uuidParam }) variantId: string,
    @Body({ schema: recipeSchema }) body: Recipe,
  ) {
    return this.inv.saveRecipe(variantId, body);
  }
}

@Module({
  controllers: [InventoryController],
  providers: [InventoryService],
  exports: [InventoryService],
})
export class InventoryModule {}
