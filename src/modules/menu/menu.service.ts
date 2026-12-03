import { Injectable } from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  and,
  asc,
  count,
  eq,
  inArray,
  max,
  notInArray,
  sql,
} from 'drizzle-orm';
import { AuditService } from '../../core/audit/audit.service';
import {
  explainDuplicate,
  mainBranch,
  reorderRows,
  type SortableTable,
} from '../../core/db/catalog-helpers';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import {
  kitchenStations,
  menuCategories,
  modifierGroups,
  modifiers,
  productModifierGroups,
  products,
  productVariants,
  tenantSettings,
} from '../../core/db/schema';
import { inTenant, type TenantScope, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import { type ImageUrls, imageUrls } from '../media/media';
import type {
  CreateCategory,
  CreateGroup,
  CreateModifier,
  CreateProduct,
  CreateStation,
  CreateVariant,
  Featured,
  Reorder,
  ReorderKind,
  UpdateCategory,
  UpdateGroup,
  UpdateModifier,
  UpdateProduct,
  UpdateStation,
  UpdateVariant,
} from './menu.schemas';
import {
  menuAdminSchema,
  menuCategorySchema,
  menuGroupSchema,
  menuModifierSchema,
  menuProductSchema,
  menuStationSchema,
  menuVariantSchema,
} from '../../core/api/contract';
import type { z } from 'zod';

/** Contrato: src/core/api/contract.ts. */
export type StationView = z.infer<typeof menuStationSchema>;
/** Contrato: src/core/api/contract.ts. */
export type VariantView = z.infer<typeof menuVariantSchema>;
/** Contrato: src/core/api/contract.ts. */
export type ProductView = z.infer<typeof menuProductSchema>;
/** Contrato: src/core/api/contract.ts. */
export type CategoryView = z.infer<typeof menuCategorySchema>;
/** Contrato: src/core/api/contract.ts. */
export type ModifierView = z.infer<typeof menuModifierSchema>;
/** Contrato: src/core/api/contract.ts. */
export type GroupView = z.infer<typeof menuGroupSchema>;
/** La carta completa para administrarla (incluye lo desactivado). */
/** Contrato: src/core/api/contract.ts. */
export type MenuAdminView = z.infer<typeof menuAdminSchema>;

const DUPLICATE: Record<string, string> = {
  kitchen_stations_name_uq: 'Ya hay una estación de cocina con ese nombre.',
  menu_categories_name_uq: 'Ya hay una categoría con ese nombre.',
  products_name_uq: 'Ya hay un producto con ese nombre en esa categoría.',
  product_variants_name_uq:
    'Ese producto ya tiene una variante con ese nombre.',
  modifier_groups_name_uq: 'Ya hay un grupo de adicionales con ese nombre.',
  modifiers_name_uq: 'Ese grupo ya tiene un adicional con ese nombre.',
};

const REORDER_TABLE: Record<ReorderKind, SortableTable> = {
  stations: 'kitchen_stations',
  categories: 'menu_categories',
  products: 'products',
  variants: 'product_variants',
  modifierGroups: 'modifier_groups',
  modifiers: 'modifiers',
};

const notFound = (what: string) =>
  new BusinessError('NO_ENCONTRADO', `No encontramos ${what}.`, 404);

const bySort = <T extends { sort: number; name: string }>(a: T, b: T) =>
  a.sort - b.sort || a.name.localeCompare(b.name, 'es');

/**
 * Carta del restaurante: estaciones, categorías, productos con sus precios y adicionales.
 * Nada se borra (se desactiva). RLS hace que lo de otro restaurante no exista: responde 404.
 */
@Injectable()
export class MenuService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly audit: AuditService,
  ) {}

  /** Corre en el restaurante de la persona y traduce los nombres repetidos a un mensaje claro. */
  private async run<T>(
    fn: (tx: Tx, scope: TenantScope & { tenantId: string }) => Promise<T>,
  ): Promise<T> {
    const scope = tenantScopeOf(this.auth.requireUser());
    try {
      return await inTenant(this.db, scope, (tx) => fn(tx, scope));
    } catch (error) {
      throw explainDuplicate(error, DUPLICATE);
    }
  }

  // ---- Lectura ------------------------------------------------------------------------------

  async get(): Promise<MenuAdminView> {
    return this.run(async (tx, { tenantId }) => {
      const [settings] = await tx
        .select({ version: tenantSettings.catalogVersion })
        .from(tenantSettings)
        .where(eq(tenantSettings.tenantId, tenantId));
      const stations = await tx
        .select({
          id: kitchenStations.id,
          name: kitchenStations.name,
          sort: kitchenStations.sort,
          isActive: kitchenStations.isActive,
        })
        .from(kitchenStations)
        .where(eq(kitchenStations.tenantId, tenantId));
      const cats = await tx
        .select({
          id: menuCategories.id,
          name: menuCategories.name,
          color: menuCategories.color,
          stationId: menuCategories.stationId,
          sort: menuCategories.sort,
          isActive: menuCategories.isActive,
        })
        .from(menuCategories)
        .where(eq(menuCategories.tenantId, tenantId));
      const prods = await tx
        .select({
          id: products.id,
          categoryId: products.categoryId,
          name: products.name,
          description: products.description,
          photoKey: products.photoKey,
          sort: products.sort,
          isActive: products.isActive,
          isSoldOut: products.isSoldOut,
          featuredRank: products.featuredRank,
          promoKind: products.promoKind,
          promoPct: products.promoPct,
        })
        .from(products)
        .where(eq(products.tenantId, tenantId));
      const vars = await tx
        .select({
          id: productVariants.id,
          productId: productVariants.productId,
          name: productVariants.name,
          priceCop: productVariants.priceCop,
          sort: productVariants.sort,
          isActive: productVariants.isActive,
        })
        .from(productVariants)
        .where(eq(productVariants.tenantId, tenantId));
      const links = await tx
        .select({
          productId: productModifierGroups.productId,
          groupId: productModifierGroups.groupId,
          sort: productModifierGroups.sort,
        })
        .from(productModifierGroups)
        .where(
          and(
            eq(productModifierGroups.tenantId, tenantId),
            eq(productModifierGroups.isActive, true),
          ),
        )
        .orderBy(asc(productModifierGroups.sort));
      const groups = await tx
        .select({
          id: modifierGroups.id,
          name: modifierGroups.name,
          minSelect: modifierGroups.minSelect,
          maxSelect: modifierGroups.maxSelect,
          sort: modifierGroups.sort,
          isActive: modifierGroups.isActive,
        })
        .from(modifierGroups)
        .where(eq(modifierGroups.tenantId, tenantId));
      const mods = await tx
        .select({
          id: modifiers.id,
          groupId: modifiers.groupId,
          name: modifiers.name,
          priceDeltaCop: modifiers.priceDeltaCop,
          sort: modifiers.sort,
          isActive: modifiers.isActive,
        })
        .from(modifiers)
        .where(eq(modifiers.tenantId, tenantId));

      const variantsOf = group(vars, (v) => v.productId);
      const linksOf = group(links, (l) => l.productId);
      const productsOf = group(prods, (p) => p.categoryId);
      const modsOf = group(mods, (m) => m.groupId);
      return {
        version: settings?.version ?? 1,
        stations: stations.sort(bySort),
        categories: cats.sort(bySort).map((c) => ({
          ...c,
          products: (productsOf.get(c.id) ?? [])
            .sort(bySort)
            .map(({ photoKey, promoKind, promoPct, ...p }) => ({
              ...p,
              promo: promoOf(promoKind, promoPct),
              photo: imageUrls(photoKey),
              variants: (variantsOf.get(p.id) ?? []).sort(bySort).map((v) => ({
                id: v.id,
                name: v.name,
                priceCop: v.priceCop,
                sort: v.sort,
                isActive: v.isActive,
              })),
              modifierGroupIds: (linksOf.get(p.id) ?? []).map((l) => l.groupId),
            })),
        })),
        modifierGroups: groups.sort(bySort).map((g) => ({
          ...g,
          modifiers: (modsOf.get(g.id) ?? []).sort(bySort).map((x) => ({
            id: x.id,
            name: x.name,
            priceDeltaCop: x.priceDeltaCop,
            sort: x.sort,
            isActive: x.isActive,
          })),
        })),
      };
    });
  }

  // ---- Estaciones de cocina ------------------------------------------------------------------

  async createStation(input: CreateStation): Promise<StationView> {
    return this.run(async (tx, { tenantId }) => {
      const branchId = await mainBranch(tx, tenantId);
      const [row] = await tx
        .insert(kitchenStations)
        .values({
          id: newId(),
          tenantId,
          branchId,
          name: input.name,
          sort: await nextSort(tx, kitchenStations, tenantId),
        })
        .returning();
      return pickStation(row!);
    });
  }

  async updateStation(id: string, input: UpdateStation): Promise<StationView> {
    return this.run(async (tx, { tenantId }) => {
      const [before] = await tx
        .select()
        .from(kitchenStations)
        .where(
          and(
            eq(kitchenStations.id, id),
            eq(kitchenStations.tenantId, tenantId),
          ),
        )
        .for('update');
      if (!before) throw notFound('esa estación de cocina');
      if (input.isActive === false && before.isActive) {
        const using = await tx
          .select({ name: menuCategories.name })
          .from(menuCategories)
          .where(
            and(
              eq(menuCategories.tenantId, tenantId),
              eq(menuCategories.stationId, id),
              eq(menuCategories.isActive, true),
            ),
          )
          .orderBy(asc(menuCategories.sort));
        if (using.length > 0)
          throw new BusinessError(
            'ESTACION_EN_USO',
            `La estación ${before.name} recibe las comandas de ${list(using.map((c) => c.name))}. ` +
              'Pasa esas categorías a otra estación antes de desactivarla.',
            422,
            { categories: using.map((c) => c.name) },
          );
      }
      const [row] = await tx
        .update(kitchenStations)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        })
        .where(eq(kitchenStations.id, id))
        .returning();
      return pickStation(row!);
    });
  }

  // ---- Categorías ---------------------------------------------------------------------------------

  async createCategory(input: CreateCategory) {
    return this.run(async (tx, { tenantId }) => {
      if (input.stationId) await activeStation(tx, tenantId, input.stationId);
      const [row] = await tx
        .insert(menuCategories)
        .values({
          id: newId(),
          tenantId,
          name: input.name,
          color: input.color.toLowerCase(),
          stationId: input.stationId,
          sort: await nextSort(tx, menuCategories, tenantId),
        })
        .returning();
      return pickCategory(row!);
    });
  }

  async updateCategory(id: string, input: UpdateCategory) {
    return this.run(async (tx, { tenantId }) => {
      const [before] = await tx
        .select({ id: menuCategories.id, stationId: menuCategories.stationId })
        .from(menuCategories)
        .where(
          and(eq(menuCategories.id, id), eq(menuCategories.tenantId, tenantId)),
        )
        .for('update');
      if (!before) throw notFound('esa categoría');
      if (input.stationId && input.stationId !== before.stationId)
        await activeStation(tx, tenantId, input.stationId);
      const [row] = await tx
        .update(menuCategories)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.color !== undefined
            ? { color: input.color.toLowerCase() }
            : {}),
          ...(input.stationId !== undefined
            ? { stationId: input.stationId }
            : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        })
        .where(eq(menuCategories.id, id))
        .returning();
      return pickCategory(row!);
    });
  }

  // ---- Productos ------------------------------------------------------------------------------

  async createProduct(input: CreateProduct): Promise<ProductView> {
    return this.run(async (tx, { tenantId }) => {
      await existingCategory(tx, tenantId, input.categoryId);
      const productId = newId();
      await tx.insert(products).values({
        id: productId,
        tenantId,
        categoryId: input.categoryId,
        name: input.name,
        description: input.description ?? null,
        sort: await nextSort(
          tx,
          products,
          tenantId,
          eq(products.categoryId, input.categoryId),
        ),
      });
      await tx.insert(productVariants).values(
        input.variants.map((v, sort) => ({
          id: newId(),
          tenantId,
          productId,
          name: v.name,
          priceCop: v.priceCop,
          sort,
        })),
      );
      if (input.modifierGroupIds?.length)
        await this.syncGroups(tx, tenantId, productId, input.modifierGroupIds);
      return this.product(tx, tenantId, productId);
    });
  }

  async updateProduct(id: string, input: UpdateProduct): Promise<ProductView> {
    return this.run(async (tx, { tenantId }) => {
      const before = await lockProduct(tx, tenantId, id);
      if (input.categoryId && input.categoryId !== before.categoryId)
        await existingCategory(tx, tenantId, input.categoryId);
      if (input.isActive === true && !before.isActive) {
        const [{ n }] = (await tx
          .select({ n: count() })
          .from(productVariants)
          .where(
            and(
              eq(productVariants.productId, id),
              eq(productVariants.isActive, true),
            ),
          )) as [{ n: number }];
        if (n === 0)
          throw new BusinessError(
            'SIN_PRECIO',
            `${before.name} no tiene ningún precio activo. Activa o agrega uno antes de activar el producto.`,
            422,
          );
      }
      const changes = {
        ...(input.categoryId !== undefined
          ? { categoryId: input.categoryId }
          : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.promo !== undefined
          ? {
              promoKind: input.promo?.kind ?? null,
              promoPct:
                input.promo?.kind === 'DESCUENTO'
                  ? (input.promo.percent ?? null)
                  : null,
            }
          : {}),
      };
      if (Object.keys(changes).length > 0)
        await tx.update(products).set(changes).where(eq(products.id, id));
      if (input.modifierGroupIds)
        await this.syncGroups(tx, tenantId, id, input.modifierGroupIds);
      return this.product(tx, tenantId, id);
    });
  }

  /** "86": agotado por hoy. Lo marca la cocina, la caja o el administrador; queda en la auditoría. */
  async setSoldOut(id: string, soldOut: boolean): Promise<ProductView> {
    return this.run(async (tx, { tenantId }) => {
      const before = await lockProduct(tx, tenantId, id);
      if (before.isSoldOut !== soldOut) {
        await tx
          .update(products)
          .set({ isSoldOut: soldOut })
          .where(eq(products.id, id));
        await this.audit.record(tx, {
          tenantId,
          action: soldOut ? 'PRODUCTO_AGOTADO' : 'PRODUCTO_DISPONIBLE',
          entity: 'products',
          entityId: id,
          before: { name: before.name, isSoldOut: before.isSoldOut },
          after: { isSoldOut: soldOut },
        });
      }
      return this.product(tx, tenantId, id);
    });
  }

  /**
   * Deja destacados en la carta pública exactamente estos platos, en este orden (hasta 5; lista
   * vacía = ninguno, y la carta elige uno sola). Solo platos activos de este restaurante.
   */
  async setFeatured(input: Featured): Promise<string[]> {
    return this.run(async (tx, { tenantId }) => {
      const before = (
        await tx
          .select({ id: products.id, rank: products.featuredRank })
          .from(products)
          .where(
            and(
              eq(products.tenantId, tenantId),
              sql`${products.featuredRank} is not null`,
            ),
          )
      )
        .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
        .map((p) => p.id);
      if (input.productIds.length) {
        const found = await tx
          .select({ id: products.id })
          .from(products)
          .where(
            and(
              eq(products.tenantId, tenantId),
              eq(products.isActive, true),
              inArray(products.id, input.productIds),
            ),
          );
        if (found.length !== input.productIds.length)
          throw new BusinessError(
            'DESTACADO_INVALIDO',
            'Solo se pueden destacar platos activos de la carta.',
            422,
          );
      }
      if (before.join() === input.productIds.join()) return before;
      // Primero se quitan todos (el índice único no admite dos platos en el mismo puesto).
      await tx
        .update(products)
        .set({ featuredRank: null })
        .where(
          and(
            eq(products.tenantId, tenantId),
            sql`${products.featuredRank} is not null`,
          ),
        );
      for (const [i, id] of input.productIds.entries())
        await tx
          .update(products)
          .set({ featuredRank: i + 1 })
          .where(and(eq(products.id, id), eq(products.tenantId, tenantId)));
      await this.audit.record(tx, {
        tenantId,
        action: 'DESTACADOS_CAMBIADOS',
        entity: 'products',
        entityId: tenantId,
        before: { productIds: before },
        after: { productIds: input.productIds },
      });
      return input.productIds;
    });
  }

  /** Comprueba que el producto existe en este restaurante (antes de procesar una foto). */
  async assertProduct(id: string): Promise<void> {
    await this.run((tx, { tenantId }) => lockProduct(tx, tenantId, id));
  }

  /** Pone (clave nueva) o quita (null) la foto de un producto; queda en la auditoría. */
  async setPhoto(id: string, photoKey: string | null): Promise<ProductView> {
    return this.run(async (tx, { tenantId }) => {
      const before = await lockProduct(tx, tenantId, id);
      if (before.photoKey !== photoKey) {
        await tx.update(products).set({ photoKey }).where(eq(products.id, id));
        await this.audit.record(tx, {
          tenantId,
          action: photoKey ? 'FOTO_CAMBIADA' : 'FOTO_QUITADA',
          entity: 'products',
          entityId: id,
          before: { name: before.name, photoKey: before.photoKey },
          after: { photoKey },
        });
      }
      return this.product(tx, tenantId, id);
    });
  }

  /** Deja activos exactamente estos grupos, en este orden (los quitados se desactivan, no se borran). */
  private async syncGroups(
    tx: Tx,
    tenantId: string,
    productId: string,
    groupIds: string[],
  ) {
    if (groupIds.length > 0) {
      const found = await tx
        .select({ id: modifierGroups.id })
        .from(modifierGroups)
        .where(
          and(
            eq(modifierGroups.tenantId, tenantId),
            inArray(modifierGroups.id, groupIds),
          ),
        );
      if (found.length !== groupIds.length)
        throw notFound('uno de los grupos de adicionales');
      await tx
        .insert(productModifierGroups)
        .values(
          groupIds.map((groupId, sort) => ({
            tenantId,
            productId,
            groupId,
            sort,
          })),
        )
        .onConflictDoUpdate({
          target: [
            productModifierGroups.productId,
            productModifierGroups.groupId,
          ],
          set: { isActive: true, sort: sql`excluded.sort` },
        });
    }
    await tx
      .update(productModifierGroups)
      .set({ isActive: false })
      .where(
        and(
          eq(productModifierGroups.productId, productId),
          eq(productModifierGroups.isActive, true),
          notInArray(productModifierGroups.groupId, groupIds),
        ),
      );
  }

  private async product(
    tx: Tx,
    tenantId: string,
    id: string,
  ): Promise<ProductView> {
    const [p] = await tx
      .select({
        id: products.id,
        categoryId: products.categoryId,
        name: products.name,
        description: products.description,
        photoKey: products.photoKey,
        sort: products.sort,
        isActive: products.isActive,
        isSoldOut: products.isSoldOut,
        featuredRank: products.featuredRank,
        promoKind: products.promoKind,
        promoPct: products.promoPct,
      })
      .from(products)
      .where(and(eq(products.id, id), eq(products.tenantId, tenantId)));
    if (!p) throw notFound('ese producto');
    const variants = await tx
      .select({
        id: productVariants.id,
        name: productVariants.name,
        priceCop: productVariants.priceCop,
        sort: productVariants.sort,
        isActive: productVariants.isActive,
      })
      .from(productVariants)
      .where(eq(productVariants.productId, id));
    const links = await tx
      .select({ groupId: productModifierGroups.groupId })
      .from(productModifierGroups)
      .where(
        and(
          eq(productModifierGroups.productId, id),
          eq(productModifierGroups.isActive, true),
        ),
      )
      .orderBy(asc(productModifierGroups.sort));
    const { photoKey, promoKind, promoPct, ...rest } = p;
    return {
      ...rest,
      promo: promoOf(promoKind, promoPct),
      photo: imageUrls(photoKey),
      variants: variants.sort(bySort),
      modifierGroupIds: links.map((l) => l.groupId),
    };
  }

  // ---- Variantes (precios) --------------------------------------------------------------------

  async createVariant(
    productId: string,
    input: CreateVariant,
  ): Promise<ProductView> {
    return this.run(async (tx, { tenantId }) => {
      const product = await lockProduct(tx, tenantId, productId);
      const id = newId();
      await tx.insert(productVariants).values({
        id,
        tenantId,
        productId,
        name: input.name,
        priceCop: input.priceCop,
        sort: await nextSort(
          tx,
          productVariants,
          tenantId,
          eq(productVariants.productId, productId),
        ),
      });
      await this.audit.record(tx, {
        tenantId,
        action: 'PRECIO_NUEVO',
        entity: 'product_variants',
        entityId: id,
        after: {
          product: product.name,
          variant: input.name,
          priceCop: input.priceCop,
        },
      });
      return this.product(tx, tenantId, productId);
    });
  }

  async updateVariant(id: string, input: UpdateVariant): Promise<ProductView> {
    return this.run(async (tx, { tenantId }) => {
      const [before] = await tx
        .select()
        .from(productVariants)
        .where(
          and(
            eq(productVariants.id, id),
            eq(productVariants.tenantId, tenantId),
          ),
        )
        .for('update');
      if (!before) throw notFound('ese precio');
      const product = await lockProduct(tx, tenantId, before.productId);
      if (input.isActive === false && before.isActive && product.isActive) {
        const [{ n }] = (await tx
          .select({ n: count() })
          .from(productVariants)
          .where(
            and(
              eq(productVariants.productId, before.productId),
              eq(productVariants.isActive, true),
            ),
          )) as [{ n: number }];
        if (n <= 1)
          throw new BusinessError(
            'ULTIMO_PRECIO',
            `Es el único precio activo de ${product.name}. Agrega otro precio o desactiva el producto.`,
            422,
          );
      }
      await tx
        .update(productVariants)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.priceCop !== undefined ? { priceCop: input.priceCop } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        })
        .where(eq(productVariants.id, id));
      if (input.priceCop !== undefined && input.priceCop !== before.priceCop)
        await this.audit.record(tx, {
          tenantId,
          action: 'PRECIO_CAMBIADO',
          entity: 'product_variants',
          entityId: id,
          before: {
            product: product.name,
            variant: before.name,
            priceCop: before.priceCop,
          },
          after: { priceCop: input.priceCop },
        });
      return this.product(tx, tenantId, before.productId);
    });
  }

  // ---- Grupos de adicionales ----------------------------------------------------------------

  async createGroup(input: CreateGroup): Promise<GroupView> {
    return this.run(async (tx, { tenantId }) => {
      const id = newId();
      await tx.insert(modifierGroups).values({
        id,
        tenantId,
        name: input.name,
        minSelect: input.minSelect,
        maxSelect: input.maxSelect,
        sort: await nextSort(tx, modifierGroups, tenantId),
      });
      return this.group(tx, tenantId, id);
    });
  }

  async updateGroup(id: string, input: UpdateGroup): Promise<GroupView> {
    return this.run(async (tx, { tenantId }) => {
      const [before] = await tx
        .select()
        .from(modifierGroups)
        .where(
          and(eq(modifierGroups.id, id), eq(modifierGroups.tenantId, tenantId)),
        )
        .for('update');
      if (!before) throw notFound('ese grupo de adicionales');
      const minSelect = input.minSelect ?? before.minSelect;
      const maxSelect = input.maxSelect ?? before.maxSelect;
      if (maxSelect < minSelect)
        throw new BusinessError(
          'MAXIMO_MENOR',
          `El máximo (${maxSelect}) no puede ser menor que el mínimo (${minSelect}).`,
          422,
        );
      await tx
        .update(modifierGroups)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          minSelect,
          maxSelect,
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        })
        .where(eq(modifierGroups.id, id));
      return this.group(tx, tenantId, id);
    });
  }

  async createModifier(
    groupId: string,
    input: CreateModifier,
  ): Promise<GroupView> {
    return this.run(async (tx, { tenantId }) => {
      const [g] = await tx
        .select({ id: modifierGroups.id })
        .from(modifierGroups)
        .where(
          and(
            eq(modifierGroups.id, groupId),
            eq(modifierGroups.tenantId, tenantId),
          ),
        );
      if (!g) throw notFound('ese grupo de adicionales');
      await tx.insert(modifiers).values({
        id: newId(),
        tenantId,
        groupId,
        name: input.name,
        priceDeltaCop: input.priceDeltaCop,
        sort: await nextSort(
          tx,
          modifiers,
          tenantId,
          eq(modifiers.groupId, groupId),
        ),
      });
      return this.group(tx, tenantId, groupId);
    });
  }

  async updateModifier(id: string, input: UpdateModifier): Promise<GroupView> {
    return this.run(async (tx, { tenantId }) => {
      const [before] = await tx
        .select()
        .from(modifiers)
        .where(and(eq(modifiers.id, id), eq(modifiers.tenantId, tenantId)))
        .for('update');
      if (!before) throw notFound('ese adicional');
      await tx
        .update(modifiers)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.priceDeltaCop !== undefined
            ? { priceDeltaCop: input.priceDeltaCop }
            : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        })
        .where(eq(modifiers.id, id));
      if (
        input.priceDeltaCop !== undefined &&
        input.priceDeltaCop !== before.priceDeltaCop
      )
        await this.audit.record(tx, {
          tenantId,
          action: 'PRECIO_ADICIONAL_CAMBIADO',
          entity: 'modifiers',
          entityId: id,
          before: {
            modifier: before.name,
            priceDeltaCop: before.priceDeltaCop,
          },
          after: { priceDeltaCop: input.priceDeltaCop },
        });
      return this.group(tx, tenantId, before.groupId);
    });
  }

  private async group(
    tx: Tx,
    tenantId: string,
    id: string,
  ): Promise<GroupView> {
    const [g] = await tx
      .select({
        id: modifierGroups.id,
        name: modifierGroups.name,
        minSelect: modifierGroups.minSelect,
        maxSelect: modifierGroups.maxSelect,
        sort: modifierGroups.sort,
        isActive: modifierGroups.isActive,
      })
      .from(modifierGroups)
      .where(
        and(eq(modifierGroups.id, id), eq(modifierGroups.tenantId, tenantId)),
      );
    if (!g) throw notFound('ese grupo de adicionales');
    const mods = await tx
      .select({
        id: modifiers.id,
        name: modifiers.name,
        priceDeltaCop: modifiers.priceDeltaCop,
        sort: modifiers.sort,
        isActive: modifiers.isActive,
      })
      .from(modifiers)
      .where(eq(modifiers.groupId, id));
    return { ...g, modifiers: mods.sort(bySort) };
  }

  // ---- Orden ----------------------------------------------------------------------------------------

  /** Pone el orden de una lista tal como llega (0, 1, 2…). Todos deben existir en el restaurante. */
  async reorder(input: Reorder): Promise<{ updated: number }> {
    return this.run((tx) =>
      reorderRows(tx, REORDER_TABLE[input.kind], input.ids),
    );
  }
}

// ---- Ayudantes ----------------------------------------------------------------------------------

function group<T, K>(rows: T[], key: (r: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = map.get(k);
    if (list) list.push(r);
    else map.set(k, [r]);
  }
  return map;
}

function list(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} y ${names.at(-1)}`;
}

type SortedTable =
  | typeof kitchenStations
  | typeof menuCategories
  | typeof products
  | typeof productVariants
  | typeof modifierGroups
  | typeof modifiers;

/** Lo nuevo va al final de su lista. */
async function nextSort(
  tx: Tx,
  table: SortedTable,
  tenantId: string,
  scope?: ReturnType<typeof eq>,
): Promise<number> {
  const [row] = await tx
    .select({ top: max(table.sort) })
    .from(table)
    .where(and(eq(table.tenantId, tenantId), scope));
  return row?.top === null || row?.top === undefined ? 0 : row.top + 1;
}

async function activeStation(tx: Tx, tenantId: string, id: string) {
  const [s] = await tx
    .select({ name: kitchenStations.name, isActive: kitchenStations.isActive })
    .from(kitchenStations)
    .where(
      and(eq(kitchenStations.id, id), eq(kitchenStations.tenantId, tenantId)),
    );
  if (!s) throw notFound('esa estación de cocina');
  if (!s.isActive)
    throw new BusinessError(
      'ESTACION_INACTIVA',
      `La estación ${s.name} está desactivada. Actívala o elige otra.`,
      422,
    );
}

async function existingCategory(tx: Tx, tenantId: string, id: string) {
  const [c] = await tx
    .select({ id: menuCategories.id })
    .from(menuCategories)
    .where(
      and(eq(menuCategories.id, id), eq(menuCategories.tenantId, tenantId)),
    );
  if (!c) throw notFound('esa categoría');
}

async function lockProduct(tx: Tx, tenantId: string, id: string) {
  const [p] = await tx
    .select()
    .from(products)
    .where(and(eq(products.id, id), eq(products.tenantId, tenantId)))
    .for('update');
  if (!p) throw notFound('ese producto');
  return p;
}

const pickStation = (r: typeof kitchenStations.$inferSelect): StationView => ({
  id: r.id,
  name: r.name,
  sort: r.sort,
  isActive: r.isActive,
});

const pickCategory = (r: typeof menuCategories.$inferSelect) => ({
  id: r.id,
  name: r.name,
  color: r.color,
  stationId: r.stationId,
  sort: r.sort,
  isActive: r.isActive,
});

/** La promoción del producto como la ven las pantallas (null si no tiene). */
export function promoOf(
  kind: string | null,
  pct: number | null,
): {
  kind: 'DOS_X_UNO' | 'DESCUENTO' | 'COMBO';
  percent: number | null;
} | null {
  if (kind !== 'DOS_X_UNO' && kind !== 'DESCUENTO' && kind !== 'COMBO')
    return null;
  return { kind, percent: kind === 'DESCUENTO' ? pct : null };
}
