import {
  Controller,
  Get,
  Headers,
  Injectable,
  Module,
  Res,
} from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq } from 'drizzle-orm';
import type { Response } from 'express';
import { AccessPolicy } from '../../core/auth/access.policy';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import {
  diningTables,
  menuCategories,
  modifierGroups,
  modifiers,
  productModifierGroups,
  products,
  productVariants,
  tenants,
  tenantSettings,
  zones,
} from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { readTheme, type ThemeView } from '../tenants/theme.repository';

/** Lo que el celular del mesero necesita para trabajar (y guardar en caché): solo lo activo. */
export interface WaiterBootstrap {
  /** Cambia con cualquier cambio de carta, salón o tema. Es el ETag. */
  version: string;
  tenant: { name: string };
  theme: ThemeView;
  menu: {
    categories: {
      id: string;
      name: string;
      color: string;
      products: {
        id: string;
        name: string;
        description: string | null;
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
  };
  zones: {
    id: string;
    name: string;
    tables: { id: string; label: string; seats: number }[];
  }[];
  /** Los más vendidos de la semana, para la primera pestaña. Se llena desde la Fase 3 (pedidos). */
  frequentProductIds: string[];
}

const bySort = <T extends { sort: number }>(a: T, b: T) => a.sort - b.sort;
const natural = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

@Injectable()
export class BootstrapService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
  ) {}

  private scope() {
    return tenantScopeOf(this.auth.requireUser());
  }

  /** Solo las versiones (una consulta corta): decide si hace falta mandar todo. */
  async version(): Promise<string> {
    const scope = this.scope();
    return inTenant(this.db, scope, (tx) => versionOf(tx, scope.tenantId));
  }

  async waiter(): Promise<WaiterBootstrap> {
    const scope = this.scope();
    return inTenant(this.db, scope, async (tx) => {
      const t = scope.tenantId;
      const version = await versionOf(tx, t);
      const [tenant] = await tx
        .select({ name: tenants.name })
        .from(tenants)
        .where(eq(tenants.id, t));
      const theme = await readTheme(tx, t);

      const cats = await tx
        .select()
        .from(menuCategories)
        .where(
          and(
            eq(menuCategories.tenantId, t),
            eq(menuCategories.isActive, true),
          ),
        );
      const prods = await tx
        .select()
        .from(products)
        .where(and(eq(products.tenantId, t), eq(products.isActive, true)));
      const vars = await tx
        .select()
        .from(productVariants)
        .where(
          and(
            eq(productVariants.tenantId, t),
            eq(productVariants.isActive, true),
          ),
        );
      const groups = await tx
        .select()
        .from(modifierGroups)
        .where(
          and(
            eq(modifierGroups.tenantId, t),
            eq(modifierGroups.isActive, true),
          ),
        );
      const mods = await tx
        .select()
        .from(modifiers)
        .where(and(eq(modifiers.tenantId, t), eq(modifiers.isActive, true)));
      const links = await tx
        .select()
        .from(productModifierGroups)
        .where(
          and(
            eq(productModifierGroups.tenantId, t),
            eq(productModifierGroups.isActive, true),
          ),
        );
      const zs = await tx
        .select()
        .from(zones)
        .where(and(eq(zones.tenantId, t), eq(zones.isActive, true)));
      const ts = await tx
        .select()
        .from(diningTables)
        .where(
          and(eq(diningTables.tenantId, t), eq(diningTables.isActive, true)),
        );

      const activeGroups = new Set(groups.map((g) => g.id));
      return {
        version,
        tenant: { name: tenant?.name ?? '' },
        theme,
        menu: {
          categories: cats.sort(bySort).map((c) => ({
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
                    (l) => l.productId === p.id && activeGroups.has(l.groupId),
                  )
                  .sort(bySort)
                  .map((l) => l.groupId),
              }))
              // Sin un precio activo no se puede vender.
              .filter((p) => p.variants.length > 0),
          })),
          modifierGroups: groups.sort(bySort).map((g) => ({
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
          })),
        },
        zones: zs.sort(bySort).map((z) => ({
          id: z.id,
          name: z.name,
          tables: ts
            .filter((x) => x.zoneId === z.id)
            .sort(
              (a, b) => a.sort - b.sort || natural.compare(a.label, b.label),
            )
            .map((x) => ({ id: x.id, label: x.label, seats: x.seats })),
        })),
        frequentProductIds: [],
      };
    });
  }
}

async function versionOf(tx: Tx, tenantId: string): Promise<string> {
  const [s] = await tx
    .select({ catalog: tenantSettings.catalogVersion })
    .from(tenantSettings)
    .where(eq(tenantSettings.tenantId, tenantId));
  const theme = await readTheme(tx, tenantId);
  return `c${s?.catalog ?? 0}-t${theme.version}`;
}

const etagOf = (version: string) => `W/"${version}"`;

/**
 * GET /api/bootstrap/mesero con ETag: si el celular manda la versión que ya tiene, responde 304 sin
 * cuerpo (una consulta corta). Así la carta abre al instante desde la caché y solo baja si cambió.
 */
@Controller('bootstrap')
@Can(AccessPolicy, 'waiter')
export class BootstrapController {
  constructor(private readonly bootstrap: BootstrapService) {}

  @Get('mesero')
  async waiter(
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WaiterBootstrap | undefined> {
    res.setHeader('Cache-Control', 'private, no-cache');
    if (ifNoneMatch) {
      const etag = etagOf(await this.bootstrap.version());
      if (ifNoneMatch === etag) {
        res.setHeader('ETag', etag);
        res.status(304);
        return undefined;
      }
    }
    const body = await this.bootstrap.waiter();
    res.setHeader('ETag', etagOf(body.version));
    return body;
  }
}

@Module({ controllers: [BootstrapController], providers: [BootstrapService] })
export class BootstrapModule {}
