import { eq } from 'drizzle-orm';
import {
  tenantThemes,
  type ThemeMode,
  type ThemePreset,
} from '../../core/db/schema';
import type { Tx } from '../../core/db/tx';

export interface ThemeView {
  preset: ThemePreset;
  defaultMode: ThemeMode;
  version: number;
}

export const DEFAULT_THEME: ThemeView = {
  preset: 'indigo',
  defaultMode: 'system',
  version: 0,
};

/** Tema del restaurante del contexto (o el de por defecto si aún no tiene). */
export async function readTheme(tx: Tx, tenantId: string): Promise<ThemeView> {
  const [row] = await tx
    .select({
      preset: tenantThemes.preset,
      defaultMode: tenantThemes.defaultMode,
      version: tenantThemes.version,
    })
    .from(tenantThemes)
    .where(eq(tenantThemes.tenantId, tenantId));
  return row
    ? {
        preset: row.preset as ThemePreset,
        defaultMode: row.defaultMode as ThemeMode,
        version: row.version,
      }
    : DEFAULT_THEME;
}
