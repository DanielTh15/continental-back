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
import { newId } from '../../src/core/ids';
import { assertLocalDatabase, loadDotEnv, requireEnv } from '../tools/env';
import { type CartaFile, readCartaJson } from './carta/load-carta';
import { applyDemoShowcase } from './demo-showcase';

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

/** Reparto de categorías por estación: es un SUPUESTO para probar (se ajusta en Administración). */
const STATIONS = [
  { name: 'Plancha', categories: null },
  {
    name: 'Fritos',
    categories: ['SALCHIPAPAS', 'PICADAS', 'PATACONES', 'MAICITOS'],
  },
  { name: 'Bebidas', categories: ['BEBIDAS', 'JUGOS NATURALES'] },
] as const;

const PAYMENT_METHODS = [
  { name: 'Efectivo', isCash: true },
  { name: 'Nequi', isCash: false },
  { name: 'Daviplata', isCash: false },
  { name: 'Tarjeta', isCash: false },
  { name: 'Transferencia', isCash: false },
];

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
      const t = DEMO_TENANT_ID;
      await tx.insert(s.tenants).values({
        id: t,
        name: 'FAST FOOD DEMO',
        legalName: 'Fast Food Demo S.A.S.',
      });
      await tx.insert(s.branches).values({
        id: DEMO_BRANCH_ID,
        tenantId: t,
        code: 'PRINCIPAL',
        name: 'Sede principal',
      });
      await tx.insert(s.tenantSettings).values({ tenantId: t });
      await tx.insert(s.tenantThemes).values({
        tenantId: t,
        preset: 'indigo',
        defaultMode: 'system',
        cartaPreset: 'aji',
      });

      // Personas: el super administrador es de plataforma (sin restaurante); el resto, uno por rol.
      for (const u of DEMO_USERS) {
        const userId = newId();
        await tx.insert(s.users).values({
          id: userId,
          username: u.username,
          fullName: u.fullName,
          passwordHash,
          isPlatformAdmin: u.platformAdmin,
        });
        if (u.role)
          await tx.insert(s.memberships).values({
            userId,
            tenantId: t,
            branchId: DEMO_BRANCH_ID,
            role: u.role,
          });
      }

      const stationIds = new Map<string, string>();
      await tx.insert(s.kitchenStations).values(
        STATIONS.map((st, sort) => {
          const id = newId();
          stationIds.set(st.name, id);
          return {
            id,
            tenantId: t,
            branchId: DEMO_BRANCH_ID,
            name: st.name,
            sort,
          };
        }),
      );
      const stationFor = (category: string) =>
        stationIds.get(
          STATIONS.find((st) => st.categories?.some((c) => c === category))
            ?.name ?? 'Plancha',
        );

      // Carta
      const products: (typeof s.products.$inferInsert)[] = [];
      const variants: (typeof s.productVariants.$inferInsert)[] = [];
      const categories = carta.categories.map((c) => {
        const categoryId = newId();
        for (const p of c.products) {
          const productId = newId();
          products.push({
            id: productId,
            tenantId: t,
            categoryId,
            name: p.name,
            sort: p.sort,
          });
          for (const v of p.variants)
            variants.push({
              id: newId(),
              tenantId: t,
              productId,
              name: v.name,
              priceCop: v.priceCop,
              sort: v.sort,
            });
        }
        return {
          id: categoryId,
          tenantId: t,
          name: c.name,
          color: c.color,
          sort: c.sort,
          stationId: stationFor(c.name),
        };
      });
      await tx.insert(s.menuCategories).values(categories);
      await tx.insert(s.products).values(products);
      await tx.insert(s.productVariants).values(variants);

      // Adicionales: un grupo para todos los platos (no para bebidas ni jugos).
      const groupId = newId();
      await tx.insert(s.modifierGroups).values({
        id: groupId,
        tenantId: t,
        name: 'Adicionales',
        minSelect: 0,
        maxSelect: 10,
      });
      await tx.insert(s.modifiers).values(
        carta.addons.map((a) => ({
          id: newId(),
          tenantId: t,
          groupId,
          name: a.name,
          priceDeltaCop: a.priceCop,
          sort: a.sort,
        })),
      );
      const noAddon = new Set(carta.noAddonCategories);
      const withAddons = products.filter(
        (p) =>
          !noAddon.has(
            categories.find((c) => c.id === p.categoryId)?.name ?? '',
          ),
      );
      await tx
        .insert(s.productModifierGroups)
        .values(
          withAddons.map((p) => ({ tenantId: t, productId: p.id!, groupId })),
        );

      // Salón ficticio: 12 mesas en 2 zonas (Salón 1-8, Terraza 9-12).
      const salon = newId();
      const terraza = newId();
      await tx.insert(s.zones).values([
        {
          id: salon,
          tenantId: t,
          branchId: DEMO_BRANCH_ID,
          name: 'Salón',
          sort: 0,
        },
        {
          id: terraza,
          tenantId: t,
          branchId: DEMO_BRANCH_ID,
          name: 'Terraza',
          sort: 1,
        },
      ]);
      const tables = Array.from({ length: 12 }, (_, i) => i + 1).map((n) => ({
        id: newId(),
        tenantId: t,
        branchId: DEMO_BRANCH_ID,
        zoneId: n <= 8 ? salon : terraza,
        label: `Mesa ${n}`,
        seats: [1, 2, 9].includes(n) ? 2 : 4,
        sort: n,
      }));
      await tx.insert(s.diningTables).values(tables);

      // Medios de pago: comisiones en 0 % hasta poner las reales en Configuración.
      await tx.insert(s.paymentMethods).values(
        PAYMENT_METHODS.map((m, sort) => ({
          id: newId(),
          tenantId: t,
          name: m.name,
          isCash: m.isCash,
          sort,
        })),
      );

      const showcase = await applyDemoShowcase(tx, t);
      return {
        showcase,
        skipped: false,
        categories: categories.length,
        products: products.length,
        variants: variants.length,
        addons: carta.addons.length,
        tables: tables.length,
        users: DEMO_USERS.length,
      };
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
