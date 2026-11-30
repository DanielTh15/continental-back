import {
  Controller,
  Get,
  Headers,
  Injectable,
  Module,
  Param,
  Res,
} from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Throttle } from '@nestjs/throttler';
import { and, eq, sql } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import type { Database } from '../../core/db/database';
import {
  type CartaFondo,
  menuCategories,
  modifierGroups,
  modifiers,
  productModifierGroups,
  products,
  productVariants,
  tenants,
  tenantSettings,
  tenantThemes,
} from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { type ImageUrls, imageUrls } from '../media/media';

/**
 * Carta pública: lo que ve el cliente sin iniciar sesión. SOLO lectura y SOLO lo que se le puede
 * mostrar: nombres, descripciones, precios de venta, agotado y colores de categoría. Nada de
 * estaciones de cocina, costos, inventario, personal ni configuración.
 * Cada campo está escrito a mano (nunca `select *` hacia la respuesta): un campo nuevo de la base
 * no llega aquí por accidente.
 */
export interface PublicCarta {
  /** Cambia con la carta o el tema de la carta. Es el ETag. */
  version: string;
  restaurant: {
    code: string;
    name: string;
    logo: ImageUrls | null;
    /** Foto grande de la portada; sin ella, la carta usa la de un producto. */
    cover: ImageUrls | null;
  };
  /** Apariencia elegida en Administración → Apariencia: fondo y color (id o #rrggbb propio). */
  theme: { fondo: CartaFondo; color: string };
  /** Platos destacados para el carrusel de la portada, en su orden (hasta 5; solo los disponibles). */
  featured: string[];
  categories: {
    id: string;
    name: string;
    color: string;
    products: {
      id: string;
      name: string;
      description: string | null;
      photo: ImageUrls | null;
      isSoldOut: boolean;
      variants: { id: string; name: string; priceCop: number }[];
      modifierGroupIds: string[];
    }[];
  }[];
  modifierGroups: {
    id: string;
    name: string;
    minSelect: number;
    maxSelect: number;
    modifiers: { id: string; name: string; priceDeltaCop: number }[];
  }[];
}

const bySort = <T extends { sort: number }>(a: T, b: T) => a.sort - b.sort;

/** Igual que la columna: minúsculas, números y guiones sueltos (se acepta en mayúsculas). */
export const publicCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .min(3)
  .max(40);

const notFound = () =>
  new BusinessError(
    'CARTA_NO_ENCONTRADA',
    'No encontramos esta carta. Revisa la dirección o pídela en el restaurante.',
    404,
  );

@Injectable()
export class PublicMenuService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  /** Restaurante activo con ese código, o 404 (también si está desactivado: no se distingue). */
  private async tenantOf(code: string): Promise<string> {
    const parsed = publicCodeSchema.safeParse(code);
    if (!parsed.success) throw notFound();
    const rows = await this.db.execute<{ id: string | null }>(
      sql`select pos.public_tenant_by_code(${parsed.data}) as id`,
    );
    const id = rows.rows[0]?.id;
    if (!id) throw notFound();
    return id;
  }

  async version(code: string): Promise<string> {
    const tenantId = await this.tenantOf(code);
    return inTenant(this.db, { tenantId }, (tx) => versionOf(tx, tenantId));
  }

  async carta(code: string): Promise<PublicCarta> {
    const tenantId = await this.tenantOf(code);
    return inTenant(this.db, { tenantId }, async (tx) => {
      const t = tenantId;
      const version = await versionOf(tx, t);
      const [tenant] = await tx
        .select({
          name: tenants.name,
          code: tenants.publicCode,
          logoKey: tenants.logoKey,
          coverKey: tenants.coverKey,
        })
        .from(tenants)
        .where(eq(tenants.id, t));
      const [theme] = await tx
        .select({
          fondo: tenantThemes.cartaFondo,
          color: tenantThemes.cartaColor,
        })
        .from(tenantThemes)
        .where(eq(tenantThemes.tenantId, t));

      const cats = await tx
        .select({
          id: menuCategories.id,
          name: menuCategories.name,
          color: menuCategories.color,
          sort: menuCategories.sort,
        })
        .from(menuCategories)
        .where(
          and(
            eq(menuCategories.tenantId, t),
            eq(menuCategories.isActive, true),
          ),
        );
      const prods = await tx
        .select({
          id: products.id,
          categoryId: products.categoryId,
          name: products.name,
          description: products.description,
          photoKey: products.photoKey,
          isSoldOut: products.isSoldOut,
          featuredRank: products.featuredRank,
          sort: products.sort,
        })
        .from(products)
        .where(and(eq(products.tenantId, t), eq(products.isActive, true)));
      const vars = await tx
        .select({
          id: productVariants.id,
          productId: productVariants.productId,
          name: productVariants.name,
          priceCop: productVariants.priceCop,
          sort: productVariants.sort,
        })
        .from(productVariants)
        .where(
          and(
            eq(productVariants.tenantId, t),
            eq(productVariants.isActive, true),
          ),
        );
      const groups = await tx
        .select({
          id: modifierGroups.id,
          name: modifierGroups.name,
          minSelect: modifierGroups.minSelect,
          maxSelect: modifierGroups.maxSelect,
          sort: modifierGroups.sort,
        })
        .from(modifierGroups)
        .where(
          and(
            eq(modifierGroups.tenantId, t),
            eq(modifierGroups.isActive, true),
          ),
        );
      const mods = await tx
        .select({
          id: modifiers.id,
          groupId: modifiers.groupId,
          name: modifiers.name,
          priceDeltaCop: modifiers.priceDeltaCop,
          sort: modifiers.sort,
        })
        .from(modifiers)
        .where(and(eq(modifiers.tenantId, t), eq(modifiers.isActive, true)));
      const links = await tx
        .select({
          productId: productModifierGroups.productId,
          groupId: productModifierGroups.groupId,
          sort: productModifierGroups.sort,
        })
        .from(productModifierGroups)
        .where(
          and(
            eq(productModifierGroups.tenantId, t),
            eq(productModifierGroups.isActive, true),
          ),
        );

      const groupList = groups
        .sort(bySort)
        .map((g) => ({
          id: g.id,
          name: g.name,
          minSelect: g.minSelect,
          maxSelect: g.maxSelect,
          modifiers: mods
            .filter((m) => m.groupId === g.id)
            .sort(bySort)
            .map((m) => ({
              id: m.id,
              name: m.name,
              priceDeltaCop: m.priceDeltaCop,
            })),
        }))
        // Un grupo sin opciones no se puede elegir: no se muestra.
        .filter((g) => g.modifiers.length > 0);
      const visibleGroups = new Set(groupList.map((g) => g.id));

      const categories = cats
        .sort(bySort)
        .map((c) => ({
          id: c.id,
          name: c.name,
          color: c.color,
          products: prods
            .filter((p) => p.categoryId === c.id)
            .sort(bySort)
            .map((p) => ({
              id: p.id,
              name: p.name,
              description: p.description,
              photo: imageUrls(p.photoKey),
              isSoldOut: p.isSoldOut,
              variants: vars
                .filter((v) => v.productId === p.id)
                .sort(bySort)
                .map((v) => ({
                  id: v.id,
                  name: v.name,
                  priceCop: v.priceCop,
                })),
              modifierGroupIds: links
                .filter(
                  (l) => l.productId === p.id && visibleGroups.has(l.groupId),
                )
                .sort(bySort)
                .map((l) => l.groupId),
            }))
            // Sin un precio activo no se puede pedir: no se muestra.
            .filter((p) => p.variants.length > 0),
        }))
        .filter((c) => c.products.length > 0);

      // Destacados que el cliente puede pedir ahora: visibles en la carta y no agotados.
      const available = new Set(
        categories.flatMap((c) =>
          c.products.filter((p) => !p.isSoldOut).map((p) => p.id),
        ),
      );
      const featured = prods
        .filter((p) => p.featuredRank !== null && available.has(p.id))
        .sort((a, b) => (a.featuredRank ?? 0) - (b.featuredRank ?? 0))
        .map((p) => p.id);

      return {
        version,
        restaurant: {
          code: tenant?.code ?? '',
          name: tenant?.name ?? '',
          logo: imageUrls(tenant?.logoKey ?? null),
          cover: imageUrls(tenant?.coverKey ?? null),
        },
        theme: {
          fondo: (theme?.fondo ?? 'clara') as CartaFondo,
          color: theme?.color ?? 'tomate',
        },
        featured,
        categories,
        modifierGroups: groupList,
      };
    });
  }
}

async function versionOf(tx: Tx, tenantId: string): Promise<string> {
  const [row] = await tx
    .select({
      catalog: tenantSettings.catalogVersion,
      theme: tenantThemes.version,
    })
    .from(tenantSettings)
    .leftJoin(tenantThemes, eq(tenantThemes.tenantId, tenantSettings.tenantId))
    .where(eq(tenantSettings.tenantId, tenantId));
  return `c${row?.catalog ?? 0}-t${row?.theme ?? 0}`;
}

const etagOf = (version: string) => `W/"${version}"`;

/**
 * GET /api/public/carta/:codigo. Sin sesión, con su propio límite por IP. Con ETag: si el celular
 * ya tiene la versión, responde 304 sin cuerpo. Se puede guardar en caché un minuto (también en un
 * proxy o CDN): la carta es pública y no cambia según quién la pida.
 */
@Public()
@Controller('public')
export class PublicMenuController {
  constructor(private readonly menu: PublicMenuService) {}

  @Get('carta/:code')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async carta(
    @Param('code') code: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PublicCarta | undefined> {
    // Se puede guardar, pero se revalida siempre (con el ETag: 304 sin cuerpo si no cambió). Así, un
    // cambio de Apariencia o de la carta se ve en cuanto el cliente vuelve a abrirla.
    res.setHeader('Cache-Control', 'public, no-cache');
    if (ifNoneMatch) {
      const etag = etagOf(await this.menu.version(code));
      if (ifNoneMatch === etag) {
        res.setHeader('ETag', etag);
        res.status(304);
        return undefined;
      }
    }
    const body = await this.menu.carta(code);
    res.setHeader('ETag', etagOf(body.version));
    return body;
  }
}

@Module({
  controllers: [PublicMenuController],
  providers: [PublicMenuService],
})
export class PublicMenuModule {}
