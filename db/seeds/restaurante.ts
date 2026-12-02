/**
 * Crea un restaurante completo dentro de una transacción del rol dueño: sede, ajustes, tema, personas,
 * estaciones de cocina, la carta del Excel con sus adicionales, salón y medios de pago.
 *
 * La usan la semilla del DEMO (local) y el arranque de producción (db/tools/produccion.ts), así los dos
 * quedan iguales salvo por los datos que cada uno elige.
 */
import * as s from '../../src/core/db/schema';
import type { Tx } from '../../src/core/db/tx';
import { newId } from '../../src/core/ids';
import type { CartaFile } from './carta/load-carta';

export interface PersonaInicial {
  username: string;
  fullName: string;
  role: s.Role | null;
  platformAdmin: boolean;
}

export interface ZonaInicial {
  name: string;
  /** Números de mesa de la zona («Mesa 1», «Mesa 2»…). */
  mesas: readonly number[];
}

export interface RestauranteInicial {
  tenantId: string;
  branchId: string;
  name: string;
  legalName: string;
  /** Código de la carta pública (/c/<código>). Sin él, el restaurante no tiene carta pública. */
  publicCode?: string;
  /** Logo de la carta (clave de la imagen ya guardada; ver modules/media). */
  logoKey?: string;
  personas: readonly PersonaInicial[];
  passwordHash: string;
  /** true: cada persona debe cambiar la clave al entrar por primera vez. */
  mustChangePassword: boolean;
  carta: CartaFile;
  zonas: readonly ZonaInicial[];
  /** Puestos de dos personas (el resto son de cuatro). */
  mesasDeDos?: readonly number[];
}

/** Reparto de categorías por estación: es un SUPUESTO para empezar (se ajusta en Administración). */
export const ESTACIONES = [
  { name: 'Plancha', categories: null },
  {
    name: 'Fritos',
    categories: ['SALCHIPAPAS', 'PICADAS', 'PATACONES', 'MAICITOS'],
  },
  { name: 'Bebidas', categories: ['BEBIDAS', 'JUGOS NATURALES'] },
] as const;

export const MEDIOS_DE_PAGO = [
  { name: 'Efectivo', isCash: true },
  { name: 'Nequi', isCash: false },
  { name: 'Daviplata', isCash: false },
  { name: 'Tarjeta', isCash: false },
  { name: 'Transferencia', isCash: false },
];

export interface RestauranteCreado {
  categories: number;
  products: number;
  variants: number;
  addons: number;
  tables: number;
  users: number;
}

export async function sembrarRestaurante(
  tx: Tx,
  r: RestauranteInicial,
): Promise<RestauranteCreado> {
  const t = r.tenantId;
  await tx.insert(s.tenants).values({
    id: t,
    name: r.name,
    legalName: r.legalName,
    ...(r.publicCode ? { publicCode: r.publicCode } : {}),
    ...(r.logoKey ? { logoKey: r.logoKey } : {}),
  });
  await tx.insert(s.branches).values({
    id: r.branchId,
    tenantId: t,
    code: 'PRINCIPAL',
    name: 'Sede principal',
  });
  await tx.insert(s.tenantSettings).values({ tenantId: t });
  await tx.insert(s.tenantThemes).values({
    tenantId: t,
    preset: 'continental',
    defaultMode: 'dark',
  });

  // Personas: el super administrador es de plataforma (sin restaurante); el resto, con su rol.
  for (const u of r.personas) {
    const userId = newId();
    await tx.insert(s.users).values({
      id: userId,
      username: u.username,
      fullName: u.fullName,
      passwordHash: r.passwordHash,
      isPlatformAdmin: u.platformAdmin,
      mustChangePassword: r.mustChangePassword,
    });
    if (u.role)
      await tx.insert(s.memberships).values({
        userId,
        tenantId: t,
        branchId: r.branchId,
        role: u.role,
      });
  }

  const stationIds = new Map<string, string>();
  await tx.insert(s.kitchenStations).values(
    ESTACIONES.map((st, sort) => {
      const id = newId();
      stationIds.set(st.name, id);
      return { id, tenantId: t, branchId: r.branchId, name: st.name, sort };
    }),
  );
  const stationFor = (category: string) =>
    stationIds.get(
      ESTACIONES.find((st) => st.categories?.some((c) => c === category))
        ?.name ?? 'Plancha',
    );

  // Carta
  const products: (typeof s.products.$inferInsert)[] = [];
  const variants: (typeof s.productVariants.$inferInsert)[] = [];
  const categories = r.carta.categories.map((c) => {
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
    r.carta.addons.map((a) => ({
      id: newId(),
      tenantId: t,
      groupId,
      name: a.name,
      priceDeltaCop: a.priceCop,
      sort: a.sort,
    })),
  );
  const noAddon = new Set(r.carta.noAddonCategories);
  const withAddons = products.filter(
    (p) =>
      !noAddon.has(categories.find((c) => c.id === p.categoryId)?.name ?? ''),
  );
  await tx
    .insert(s.productModifierGroups)
    .values(
      withAddons.map((p) => ({ tenantId: t, productId: p.id!, groupId })),
    );

  // Salón
  const deDos = new Set(r.mesasDeDos ?? []);
  const tables: (typeof s.diningTables.$inferInsert)[] = [];
  for (const [sort, zona] of r.zonas.entries()) {
    const zoneId = newId();
    await tx.insert(s.zones).values({
      id: zoneId,
      tenantId: t,
      branchId: r.branchId,
      name: zona.name,
      sort,
    });
    for (const n of zona.mesas)
      tables.push({
        id: newId(),
        tenantId: t,
        branchId: r.branchId,
        zoneId,
        label: `Mesa ${n}`,
        seats: deDos.has(n) ? 2 : 4,
        sort: n,
      });
  }
  if (tables.length > 0) await tx.insert(s.diningTables).values(tables);

  // Medios de pago: comisiones en 0 % hasta poner las reales en Configuración.
  await tx.insert(s.paymentMethods).values(
    MEDIOS_DE_PAGO.map((m, sort) => ({
      id: newId(),
      tenantId: t,
      name: m.name,
      isCash: m.isCash,
      sort,
    })),
  );

  return {
    categories: categories.length,
    products: products.length,
    variants: variants.length,
    addons: r.carta.addons.length,
    tables: tables.length,
    users: r.personas.length,
  };
}
