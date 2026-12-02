/**
 * Semilla del restaurante DEMO (SOLO LOCAL): carta real del Excel, salón de 12 mesas, estaciones de
 * cocina, medios de pago, configuración y un usuario por rol.
 *
 *   npm run db:seed        (después de npm run db:reset)
 *
 * Corre con el rol dueño (MIGRATIONS_URL). Si el DEMO ya existe no vuelve a sembrarlo: solo le agrega
 * lo que falte de la carta pública (código y descripciones, ver demo-showcase.ts). Para empezar de
 * cero, `npm run db:reset` primero. Las recetas e inventario de ejemplo llegan con su fase (Fase 5).
 */
import { PasswordHasher } from '@nestjs/authentication';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../../src/core/db/database';
import * as s from '../../src/core/db/schema';
import { assertLocalDatabase, loadDotEnv, requireEnv } from '../tools/env';
import { type CartaFile, readCartaJson } from './carta/load-carta';
import { applyDemoShowcase } from './demo-showcase';
import { sembrarRestaurante } from './restaurante';

export const DEMO_TENANT_ID = '10000000-0000-4000-8000-000000000001';
export const DEMO_BRANCH_ID = '20000000-0000-4000-8000-000000000001';

export const DEMO_USERS = [
  {
    username: 'super',
    fullName: 'Super Admin',
    role: null,
    platformAdmin: true,
  },
  {
    username: 'admin',
    fullName: 'Ana Admin',
    role: 'ADMIN',
    platformAdmin: false,
  },
  {
    username: 'cajero',
    fullName: 'Carlos Cajero',
    role: 'CAJERO',
    platformAdmin: false,
  },
  {
    username: 'mesero',
    fullName: 'María Mesera',
    role: 'MESERO',
    platformAdmin: false,
  },
  {
    username: 'cocina',
    fullName: 'Pedro Cocina',
    role: 'COCINA',
    platformAdmin: false,
  },
] as const satisfies ReadonlyArray<{
  username: string;
  fullName: string;
  role: s.Role | null;
  platformAdmin: boolean;
}>;

export interface SeedSummary {
  skipped: boolean;
  categories: number;
  products: number;
  variants: number;
  addons: number;
  tables: number;
  users: number;
  /** Lo que se agregó para la carta pública (también cuando el DEMO ya existía). */
  showcase: { codeSet: boolean; descriptions: number };
}

export async function seedDemo(
  ownerUrl: string,
  options: { password: string; carta?: CartaFile; hasher?: PasswordHasher },
): Promise<SeedSummary> {
  const carta = options.carta ?? readCartaJson();
  const hasher = options.hasher ?? new PasswordHasher();
  const { db, pool } = createDatabase(ownerUrl, 'pos-seed');
  try {
    const existing = await db
      .select({ id: s.tenants.id })
      .from(s.tenants)
      .where(eq(s.tenants.id, DEMO_TENANT_ID));
    if (existing.length > 0) {
      const showcase = await db.transaction((tx) =>
        applyDemoShowcase(tx, DEMO_TENANT_ID),
      );
      return {
        showcase,
        skipped: true,
        categories: 0,
        products: 0,
        variants: 0,
        addons: 0,
        tables: 0,
        users: 0,
      };
    }
    const passwordHash = await hasher.hash(options.password);

    return await db.transaction(async (tx) => {
      const creado = await sembrarRestaurante(tx, {
        tenantId: DEMO_TENANT_ID,
        branchId: DEMO_BRANCH_ID,
        name: 'CONTINENTAL STREET FOOD',
        legalName: 'Continental Street Food (demo)',
        personas: DEMO_USERS,
        passwordHash,
        mustChangePassword: false,
        carta,
        // Salón ficticio: 12 mesas en 2 zonas (Salón 1-8, Terraza 9-12).
        zonas: [
          { name: 'Salón', mesas: [1, 2, 3, 4, 5, 6, 7, 8] },
          { name: 'Terraza', mesas: [9, 10, 11, 12] },
        ],
        mesasDeDos: [1, 2, 9],
      });
      const showcase = await applyDemoShowcase(tx, DEMO_TENANT_ID);
      return { showcase, skipped: false, ...creado };
    });
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  loadDotEnv();
  const url = requireEnv('MIGRATIONS_URL');
  const { database } = assertLocalDatabase(url, ['pos_dev', 'pos_test']);
  seedDemo(url, { password: requireEnv('SEED_PASSWORD') })
    .then((r) => {
      if (r.skipped) {
        const { codeSet, descriptions } = r.showcase;
        console.log(
          codeSet || descriptions > 0
            ? `El restaurante DEMO ya existía en ${database}: se le agregó lo de la carta pública (${codeSet ? 'código "demo", ' : ''}${descriptions} descripciones).`
            : `El restaurante DEMO ya existe en ${database}: no se cambió nada (usa npm run db:reset para empezar de cero).`,
        );
        return;
      }
      console.log(
        `DEMO sembrado en ${database}: ${r.categories} categorías, ${r.products} productos, ${r.variants} variantes, ` +
          `${r.addons} adicionales, ${r.tables} mesas, ${r.users} usuarios, ${r.showcase.descriptions} descripciones (${DEMO_USERS.map((u) => u.username).join(', ')}).`,
      );
    })
    .catch((error: unknown) => {
      console.error(
        'No se pudo sembrar:',
        error instanceof Error ? error.message : error,
      );
      process.exitCode = 1;
    });
}
