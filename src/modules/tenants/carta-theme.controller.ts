import { Body, Controller, Get, Injectable, Put } from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../core/audit/audit.service';
import { AccessPolicy } from '../../core/auth/access.policy';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import {
  CARTA_COLORES,
  CARTA_FONDOS,
  CARTA_HEX_RE,
  type CartaFondo,
  tenants,
  tenantThemes,
} from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { Responde } from '../../core/api/responde';
import { cartaThemeViewSchema } from '../../core/api/contract';

/**
 * Fondo y superficie de los fondos claros de la carta (copiados de
 * pos-web/src/shared/theme/carta-presets.ts). Con ellos se valida un color propio: el precio va en
 * ese color sobre el fondo y las tarjetas, y los botones llevan texto blanco encima. En el fondo
 * oscuro la carta usa una versión aclarada del color, que la web genera ya con contraste AA.
 */
const LIGHT_SURFACES: Record<
  Exclude<CartaFondo, 'oscura' | 'negra' | 'carbon'>,
  string[]
> = {
  clara: ['#ffffff', '#f6f3f1'],
  gris: ['#f4f4f5', '#ffffff'],
  vainilla: ['#fffcf2', '#fbf4df'],
  arena: ['#efe8dd', '#f9f5ef'],
};

/** Contraste WCAG 2.x entre dos colores #rrggbb (1 a 21). */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = (c: number) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return (
      0.2126 * ch((n >> 16) & 255) +
      0.7152 * ch((n >> 8) & 255) +
      0.0722 * ch(n & 255)
    );
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** null si el color propio cumple AA con ese fondo; si no, por qué. */
export function customColorProblem(
  color: string,
  fondo: CartaFondo,
): string | null {
  if (contrastRatio('#ffffff', color) < 4.5)
    return 'El texto blanco de los botones no se lee sobre ese color: elige uno más oscuro.';
  if (fondo === 'oscura' || fondo === 'negra' || fondo === 'carbon')
    return null;
  if (LIGHT_SURFACES[fondo].some((bg) => contrastRatio(color, bg) < 4.5))
    return 'Los precios no se leen sobre el fondo con ese color: elige uno más oscuro.';
  return null;
}

export const updateCartaThemeSchema = z.object({
  fondo: z.enum(CARTA_FONDOS, { message: 'Elige uno de los fondos' }),
  color: z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (c) =>
        (CARTA_COLORES as readonly string[]).includes(c) ||
        CARTA_HEX_RE.test(c),
      { message: 'Elige uno de los colores o escribe uno propio (#rrggbb)' },
    ),
});
export type UpdateCartaTheme = z.infer<typeof updateCartaThemeSchema>;

/** Contrato: src/core/api/contract.ts. */
export type CartaThemeView = z.infer<typeof cartaThemeViewSchema>;

export const DEFAULT_CARTA_THEME = {
  fondo: 'carbon',
  color: 'naranja',
} as const;

async function readCartaTheme(
  tx: Tx,
  tenantId: string,
): Promise<CartaThemeView> {
  const [row] = await tx
    .select({
      fondo: tenantThemes.cartaFondo,
      color: tenantThemes.cartaColor,
      version: tenantThemes.version,
    })
    .from(tenantThemes)
    .where(eq(tenantThemes.tenantId, tenantId));
  const [tenant] = await tx
    .select({ publicCode: tenants.publicCode })
    .from(tenants)
    .where(eq(tenants.id, tenantId));
  return {
    fondo: (row?.fondo ?? DEFAULT_CARTA_THEME.fondo) as CartaFondo,
    color: row?.color ?? DEFAULT_CARTA_THEME.color,
    version: row?.version ?? 0,
    publicCode: tenant?.publicCode ?? null,
  };
}

@Injectable()
export class CartaThemeService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly audit: AuditService,
  ) {}

  get(): Promise<CartaThemeView> {
    const scope = tenantScopeOf(this.auth.requireUser());
    return inTenant(this.db, scope, (tx) => readCartaTheme(tx, scope.tenantId));
  }

  async update(input: UpdateCartaTheme): Promise<CartaThemeView> {
    if (CARTA_HEX_RE.test(input.color)) {
      const problem = customColorProblem(input.color, input.fondo);
      if (problem) throw new BusinessError('COLOR_SIN_CONTRASTE', problem, 422);
    }
    const scope = tenantScopeOf(this.auth.requireUser());
    return inTenant(this.db, scope, async (tx) => {
      const before = await readCartaTheme(tx, scope.tenantId);
      if (before.fondo === input.fondo && before.color === input.color)
        return before;
      await tx
        .insert(tenantThemes)
        .values({
          tenantId: scope.tenantId,
          cartaFondo: input.fondo,
          cartaColor: input.color,
          updatedBy: scope.userId,
        })
        .onConflictDoUpdate({
          target: tenantThemes.tenantId,
          set: {
            cartaFondo: input.fondo,
            cartaColor: input.color,
            updatedBy: scope.userId,
            updatedAt: new Date(),
            // La versión entra en el ETag de la carta pública: el cliente ve el cambio al abrirla.
            version: sql`${tenantThemes.version} + 1`,
          },
        });
      await this.audit.record(tx, {
        tenantId: scope.tenantId,
        action: 'CARTA_APARIENCIA_CAMBIADA',
        entity: 'tenant_themes',
        entityId: scope.tenantId,
        before: { fondo: before.fondo, color: before.color },
        after: input,
      });
      return readCartaTheme(tx, scope.tenantId);
    });
  }
}

/** Apariencia de la carta del cliente (aparte del tema del personal). Solo el administrador. */
@Controller('theme/carta')
@Can(AccessPolicy, 'tenantAdmin')
export class CartaThemeController {
  constructor(private readonly themes: CartaThemeService) {}

  @Get()
  @Responde(cartaThemeViewSchema)
  get() {
    return this.themes.get();
  }

  @Put()
  @Responde(cartaThemeViewSchema)
  update(@Body({ schema: updateCartaThemeSchema }) body: UpdateCartaTheme) {
    return this.themes.update(body);
  }
}
