import { eq } from 'drizzle-orm';
import {
  tenantThemes,
  type ThemeMode,
  type ThemePreset,
} from '../../core/db/schema';
import type { Tx } from '../../core/db/tx';
import { themeViewSchema } from '../../core/api/contract';
import type { z } from 'zod';

/** Contrato: src/core/api/contract.ts. */
export type ThemeView = z.infer<typeof themeViewSchema>;

export const DEFAULT_THEME: ThemeView = {
  preset: 'continental',
  defaultMode: 'light',
  customColor: null,
  version: 0,
};

/** Tema del restaurante del contexto (o el de por defecto si aún no tiene). */
export async function readTheme(tx: Tx, tenantId: string): Promise<ThemeView> {
  const [row] = await tx
    .select({
      preset: tenantThemes.preset,
      defaultMode: tenantThemes.defaultMode,
      tokens: tenantThemes.tokens,
      version: tenantThemes.version,
    })
    .from(tenantThemes)
    .where(eq(tenantThemes.tenantId, tenantId));
  return row
    ? {
        preset: row.preset as ThemePreset,
        defaultMode: row.defaultMode as ThemeMode,
        customColor: customColorOf(row.tokens),
        version: row.version,
      }
    : DEFAULT_THEME;
}

/** El color propio se guarda en tokens.customColor (jsonb) para no migrar la tabla. */
function customColorOf(tokens: unknown): string | null {
  const c = (tokens as { customColor?: unknown } | null)?.customColor;
  return typeof c === 'string' && /^#[0-9a-f]{6}$/.test(c) ? c : null;
}
