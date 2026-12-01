import { PasswordHasher } from '@nestjs/authentication';
import { and, count, eq, isNull, type SQL, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import {
  DEMO_DESCRIPTIONS,
  DEMO_EXTRA_CATEGORIES,
  DEMO_PUBLIC_CODE,
} from '../db/seeds/demo-showcase';

/** Productos de Promociones y Para compartir que la demo agrega al Excel. */
const EXTRA_PRODUCTS = DEMO_EXTRA_CATEGORIES.reduce(
  (n, c) => n + c.products.length,
  0,
);
import {
  DEMO_TENANT_ID,
  DEMO_USERS,
  type SeedSummary,
  seedDemo,
} from '../db/seeds/seed';
import * as s from '../src/core/db/schema';
import { inTenant } from '../src/core/db/tx';
import { appDb, ownerDb } from './helpers';

const PASSWORD = 'Prueba1234!';
const cheapHasher = new PasswordHasher({ logN: 10 });

describe('semilla del restaurante DEMO', () => {
  const ownerUrl = () => process.env.MIGRATIONS_URL!;
  let first: SeedSummary;

  beforeAll(async () => {
    first = await seedDemo(ownerUrl(), {
      password: PASSWORD,
      hasher: cheapHasher,
    });
    expect(first.skipped).toBe(false);
  });

  it('deja lista la carta pública: código "demo", apariencia por defecto (carbón + naranja) y todas las descripciones de ejemplo', async () => {
    // Cada descripción encontró su producto (si el Excel cambia un nombre, esto avisa).
    expect(first.showcase).toEqual({
      codeSet: true,
      descriptions: DEMO_DESCRIPTIONS.length,
      extraCategories: DEMO_EXTRA_CATEGORIES.length,
    });
    const { db, pool } = ownerDb();
    try {
      const [tenant] = await db
        .select({
          code: s.tenants.publicCode,
          fondo: s.tenantThemes.cartaFondo,
          color: s.tenantThemes.cartaColor,
        })
        .from(s.tenants)
        .innerJoin(s.tenantThemes, eq(s.tenantThemes.tenantId, s.tenants.id))
        .where(eq(s.tenants.id, DEMO_TENANT_ID));
      expect(tenant).toEqual({
        code: DEMO_PUBLIC_CODE,
        fondo: 'carbon',
        color: 'naranja',
      });
    } finally {
      await pool.end();
    }
  });

  it('carga la carta real del Excel, el salón, la cocina, la caja y un usuario por rol', async () => {
    const { db, pool } = ownerDb();
    try {
      const n = async (table: PgTable, where?: SQL) =>
        (await db.select({ n: count() }).from(table).where(where))[0]?.n;
      expect(
        await n(
          s.menuCategories,
          eq(s.menuCategories.tenantId, DEMO_TENANT_ID),
        ),
      ).toBe(11 + DEMO_EXTRA_CATEGORIES.length);
      expect(await n(s.products, eq(s.products.tenantId, DEMO_TENANT_ID))).toBe(
        143 + EXTRA_PRODUCTS,
      );
      expect(
        await n(
          s.productVariants,
          eq(s.productVariants.tenantId, DEMO_TENANT_ID),
        ),
      ).toBe(150 + EXTRA_PRODUCTS);
      expect(
        await n(s.modifiers, eq(s.modifiers.tenantId, DEMO_TENANT_ID)),
      ).toBe(33);
      expect(
        await n(s.diningTables, eq(s.diningTables.tenantId, DEMO_TENANT_ID)),
      ).toBe(12);
      expect(await n(s.zones, eq(s.zones.tenantId, DEMO_TENANT_ID))).toBe(2);
      expect(
        await n(
          s.kitchenStations,
          eq(s.kitchenStations.tenantId, DEMO_TENANT_ID),
        ),
      ).toBe(3);
      expect(
        await n(
          s.paymentMethods,
          eq(s.paymentMethods.tenantId, DEMO_TENANT_ID),
        ),
      ).toBe(5);
      expect(
        await n(s.memberships, eq(s.memberships.tenantId, DEMO_TENANT_ID)),
      ).toBe(4);
      expect(
        await n(
          s.tenantSettings,
          eq(s.tenantSettings.tenantId, DEMO_TENANT_ID),
        ),
      ).toBe(1);

      // Toda categoría queda en una estación; bebidas y jugos sin adicionales.
      expect(
        await n(
          s.menuCategories,
          and(
            eq(s.menuCategories.tenantId, DEMO_TENANT_ID),
            isNull(s.menuCategories.stationId),
          ),
        ),
      ).toBe(0);
      const { rows } = await pool.query<{
        category: string;
        with_addons: number;
      }>(
        `select c.name as category, count(pmg.product_id)::int as with_addons
           from pos.menu_categories c join pos.products p on p.category_id = c.id
           left join pos.product_modifier_groups pmg on pmg.product_id = p.id
          where c.tenant_id = $1 and c.name in ('BEBIDAS', 'JUGOS NATURALES', 'PERROS') group by c.name order by 1`,
        [DEMO_TENANT_ID],
      );
      expect(rows.find((r) => r.category === 'BEBIDAS')?.with_addons).toBe(0);
      expect(
        rows.find((r) => r.category === 'JUGOS NATURALES')?.with_addons,
      ).toBe(0);
      expect(
        rows.find((r) => r.category === 'PERROS')?.with_addons,
      ).toBeGreaterThan(0);

      // Un efectivo y solo uno.
      expect(
        await n(
          s.paymentMethods,
          and(
            eq(s.paymentMethods.tenantId, DEMO_TENANT_ID),
            eq(s.paymentMethods.isCash, true),
          ),
        ),
      ).toBe(1);
    } finally {
      await pool.end();
    }
  });

  it('los usuarios de prueba existen con el rol correcto y la clave queda con hash (nunca en claro)', async () => {
    const { db, pool } = ownerDb();
    try {
      const rows = await db
        .select({
          username: s.users.username,
          hash: s.users.passwordHash,
          platform: s.users.isPlatformAdmin,
          role: s.memberships.role,
        })
        .from(s.users)
        .leftJoin(s.memberships, eq(s.memberships.userId, s.users.id));
      for (const u of DEMO_USERS) {
        const row = rows.find((r) => r.username === u.username);
        expect(row, u.username).toBeDefined();
        expect(row!.role).toBe(u.role);
        expect(row!.platform).toBe(u.platformAdmin);
        expect(row!.hash).toMatch(/^\$scrypt\$/);
        expect(row!.hash).not.toContain(PASSWORD);
      }
      const admin = rows.find((r) => r.username === 'admin')!;
      expect(await cheapHasher.verify(PASSWORD, admin.hash)).toBe(true);
      expect(await cheapHasher.verify('otra-clave', admin.hash)).toBe(false);
    } finally {
      await pool.end();
    }
  });

  it('volver a sembrar no duplica nada', async () => {
    const again = await seedDemo(ownerUrl(), {
      password: PASSWORD,
      hasher: cheapHasher,
    });
    expect(again.skipped).toBe(true);
    expect(again.showcase).toEqual({
      codeSet: false,
      descriptions: 0,
      extraCategories: 0,
    });
    const { db, pool } = ownerDb();
    try {
      const [r] = await db
        .select({ n: count() })
        .from(s.products)
        .where(eq(s.products.tenantId, DEMO_TENANT_ID));
      expect(r?.n).toBe(143 + EXTRA_PRODUCTS);
    } finally {
      await pool.end();
    }
  });

  it('en un DEMO que ya existía solo completa lo que falta, sin pisar lo que escribió el administrador', async () => {
    const { db, pool } = ownerDb();
    try {
      const [sencillo] = await db
        .select({ id: s.products.id })
        .from(s.products)
        .innerJoin(
          s.menuCategories,
          eq(s.menuCategories.id, s.products.categoryId),
        )
        .where(
          and(
            eq(s.products.tenantId, DEMO_TENANT_ID),
            eq(s.menuCategories.name, 'PERROS'),
            eq(s.products.name, 'SENCILLO'),
          ),
        );
      const [suizo] = await db
        .select({ id: s.products.id })
        .from(s.products)
        .innerJoin(
          s.menuCategories,
          eq(s.menuCategories.id, s.products.categoryId),
        )
        .where(
          and(
            eq(s.products.tenantId, DEMO_TENANT_ID),
            eq(s.menuCategories.name, 'PERROS'),
            eq(s.products.name, 'SUIZO'),
          ),
        );
      // Como una base sembrada antes de la carta pública: sin código y sin una descripción.
      await db
        .update(s.tenants)
        .set({ publicCode: null })
        .where(eq(s.tenants.id, DEMO_TENANT_ID));
      await db
        .update(s.products)
        .set({ description: null })
        .where(eq(s.products.id, sencillo!.id));
      await db
        .update(s.products)
        .set({ description: 'La del administrador' })
        .where(eq(s.products.id, suizo!.id));

      const again = await seedDemo(ownerUrl(), {
        password: PASSWORD,
        hasher: cheapHasher,
      });
      expect(again.showcase).toEqual({
        codeSet: true,
        descriptions: 1,
        extraCategories: 0,
      });
      const [kept] = await db
        .select({ d: s.products.description })
        .from(s.products)
        .where(eq(s.products.id, suizo!.id));
      expect(kept?.d).toBe('La del administrador');
    } finally {
      await pool.end();
    }
  });

  it('la API (pos_app) ve la carta del DEMO solo con su contexto', async () => {
    const { db, pool } = appDb();
    try {
      const [withCtx] = await inTenant(db, { tenantId: DEMO_TENANT_ID }, (tx) =>
        tx.select({ n: count() }).from(s.products),
      );
      expect(withCtx?.n).toBe(143 + EXTRA_PRODUCTS);
      const [noCtx] = await db.select({ n: count() }).from(s.products);
      expect(noCtx?.n).toBe(0);
      // El precio llega como número exacto (bigint → number).
      const [sencillo] = await inTenant(
        db,
        { tenantId: DEMO_TENANT_ID },
        (tx) =>
          tx
            .select({
              price: s.productVariants.priceCop,
              raw: sql<number>`${s.productVariants.priceCop} * 1`,
            })
            .from(s.productVariants)
            .innerJoin(
              s.products,
              eq(s.products.id, s.productVariants.productId),
            )
            .innerJoin(
              s.menuCategories,
              eq(s.menuCategories.id, s.products.categoryId),
            )
            .where(
              and(
                eq(s.products.name, 'SENCILLO'),
                eq(s.menuCategories.name, 'PERROS'),
              ),
            )
            .limit(1),
      );
      expect(sencillo).toEqual({ price: 3700, raw: 3700 });
    } finally {
      await pool.end();
    }
  });
});
