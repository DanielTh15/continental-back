import { Body, Controller, Get, Injectable, Put } from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { InjectDrizzle } from '@nestjs/drizzle';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../core/audit/audit.service';
import { AccessPolicy } from '../../core/auth/access.policy';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import { THEME_MODES, THEME_PRESETS, tenantThemes } from '../../core/db/schema';
import { inTenant } from '../../core/db/tx';
import { readTheme, type ThemeView } from './theme.repository';
import { Responde } from '../../core/api/responde';
import { themeViewSchema } from '../../core/api/contract';
import { Avisa } from '../realtime/realtime';

export const updateThemeSchema = z.object({
  preset: z.enum(THEME_PRESETS, {
    message: 'Elige uno de los temas predefinidos',
  }),
  defaultMode: z.enum(THEME_MODES, {
    message: 'Elige claro, oscuro o según el dispositivo',
  }),
  /** Color base propio; null o ausente vuelve a los colores del tema. */
  customColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'El color debe ser hexadecimal, como #c9a227')
    .transform((c) => c.toLowerCase())
    .nullable()
    .optional(),
});
export type UpdateTheme = z.infer<typeof updateThemeSchema>;

@Injectable()
export class ThemeService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly audit: AuditService,
  ) {}

  get(): Promise<ThemeView> {
    const scope = tenantScopeOf(this.auth.requireUser());
    return inTenant(this.db, scope, (tx) => readTheme(tx, scope.tenantId));
  }

  async update(input: UpdateTheme): Promise<ThemeView> {
    const scope = tenantScopeOf(this.auth.requireUser());
    return inTenant(this.db, scope, async (tx) => {
      const before = await readTheme(tx, scope.tenantId);
      const tokens = input.customColor
        ? { customColor: input.customColor }
        : null;
      await tx
        .insert(tenantThemes)
        .values({
          tenantId: scope.tenantId,
          preset: input.preset,
          defaultMode: input.defaultMode,
          tokens,
          updatedBy: scope.userId,
        })
        .onConflictDoUpdate({
          target: tenantThemes.tenantId,
          set: {
            preset: input.preset,
            defaultMode: input.defaultMode,
            tokens,
            updatedBy: scope.userId,
            updatedAt: new Date(),
            version: sql`${tenantThemes.version} + 1`,
          },
        });
      await this.audit.record(tx, {
        tenantId: scope.tenantId,
        action: 'TEMA_CAMBIADO',
        entity: 'tenant_themes',
        entityId: scope.tenantId,
        before: {
          preset: before.preset,
          defaultMode: before.defaultMode,
          customColor: before.customColor,
        },
        after: { ...input, customColor: input.customColor ?? null },
      });
      return readTheme(tx, scope.tenantId);
    });
  }
}

/** Apariencia del restaurante: la lee cualquiera de su personal; la cambia el administrador. */
@Controller('theme')
export class ThemeController {
  constructor(private readonly themes: ThemeService) {}

  @Get()
  @Responde(themeViewSchema)
  @Can(AccessPolicy, 'tenantMember')
  get() {
    return this.themes.get();
  }

  @Put()
  @Responde(themeViewSchema)
  @Can(AccessPolicy, 'tenantAdmin')
  @Avisa('ajustes')
  update(@Body({ schema: updateThemeSchema }) body: UpdateTheme) {
    return this.themes.update(body);
  }
}
