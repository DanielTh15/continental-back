/**
 * Lo que la carta pública del DEMO necesita para lucir en la demo visual: su código público y
 * descripciones cortas para algunos productos. SOLO para el restaurante DEMO (datos de ejemplo:
 * el Excel no trae descripciones y los ingredientes son supuestos; el dueño los ajusta en
 * Administración → Carta).
 *
 * Es idempotente y no pisa nada: pone el código solo si no tiene, y cada descripción solo si el
 * producto no tiene una. Así sirve tanto en una base nueva como en una que ya tenía el DEMO.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import * as s from '../../src/core/db/schema';
import type { Tx } from '../../src/core/db/tx';
import { newId } from '../../src/core/ids';

export const DEMO_PUBLIC_CODE = 'demo';

/** [categoría, producto] tal como vienen del Excel → descripción. */
export const DEMO_DESCRIPTIONS: readonly (readonly [string, string, string])[] =
  [
    [
      'PERROS',
      'SENCILLO',
      'El clásico de siempre: pan suavecito, salchicha, ripio de papa y las salsas de siempre.',
    ],
    [
      'PERROS',
      'SUIZO',
      'Salchicha suiza a la plancha, queso derretido y ripio crocante. Llena de verdad.',
    ],
    [
      'PERROS',
      'HAWAIANO',
      'Dulce y salado: salchicha, piña calada, jamón y queso fundido.',
    ],
    [
      'PERROS',
      'ESPECIAL FAST FOOD',
      'El de la casa, cargado de todo: salchicha, pollo, tocineta, queso gratinado y salsas. Para compartir… o no.',
    ],
    [
      'HAMBURGUESAS',
      'CARNE',
      'Carne a la parrilla, queso, lechuga, tomate y nuestras salsas en pan blandito.',
    ],
    [
      'HAMBURGUESAS',
      'ESPECIAL FAST FOOD',
      'Doble carne, tocineta, queso, huevo y papa ripio. Se come con las dos manos.',
    ],
    [
      'SALCHIPAPAS',
      'SENCILLA',
      'Papa a la francesa doradita con salchicha y la salsa que más te guste.',
    ],
    [
      'SALCHIPAPAS',
      'MIXTA',
      'Papas, salchicha, pollo y carne desmechada, bañados en salsas y queso rallado.',
    ],
    [
      'PATACONES',
      'POLLO',
      'Patacón grande y crocante con pollo desmechado, queso y salsa de la casa.',
    ],
    [
      'PATACONES',
      'CON TODO',
      'Patacón cargado con pollo, carne, cerdo, chorizo, queso gratinado y salsas.',
    ],
    [
      'PICADAS',
      'MIXTO',
      'Pollo, lomito y cerdo en trocitos con papa, patacón y salsas para picar entre todos.',
    ],
    [
      'MAICITOS',
      'CON TODO',
      'Maíz tierno desgranado con pollo, carne, tocineta y queso gratinado encima.',
    ],
    [
      'CHUZOS',
      'DE POLLO',
      'Pechuga en trozos asada a la brasa, con papa y arepa.',
    ],
    [
      'CARNES',
      'LOMITO DE RES ENCEBOLLADO',
      'Lomito jugoso a la plancha con cebolla caramelizada, papa y ensalada.',
    ],
    [
      'SUIZOS',
      'SUPER SUIZO',
      'Salchicha suiza entera a la plancha, abierta y gratinada con queso.',
    ],
    [
      'JUGOS NATURALES',
      'LULO',
      'Lulo recién licuado, en agua o en leche. Bien frío.',
    ],
    [
      'JUGOS NATURALES',
      'MARACUYA',
      'Maracuyá ácido y refrescante, en agua o en leche.',
    ],
  ];

/** Aplica el código y las descripciones que falten. Devuelve cuántas descripciones puso. */
/**
 * Categorías de ejemplo que el Excel no trae: Promociones (abre la carta) y Para compartir (le
 * sigue). Precios y contenidos son supuestos para la demo; el dueño los cambia en Administración.
 */
export const DEMO_EXTRA_CATEGORIES: readonly {
  name: string;
  color: string;
  products: readonly { name: string; description: string; priceCop: number }[];
}[] = [
  {
    name: 'PROMOCIONES',
    color: '#ff8a00',
    products: [
      {
        name: 'COMBO PAREJA',
        description:
          'Dos perros americanos y dos gaseosas de 350. Para disfrutar de a dos.',
        priceCop: 18900,
      },
      {
        name: 'HAMBURGUESA + PAPAS + GASEOSA',
        description:
          'Nuestra hamburguesa de carne con papas a la francesa y gaseosa de 350.',
        priceCop: 15900,
      },
      {
        name: '2X1 EN MAICITOS',
        description:
          'Dos maicitos sencillos por el precio de uno, todos los martes.',
        priceCop: 12000,
      },
    ],
  },
  {
    name: 'PARA COMPARTIR',
    color: '#b07ff6',
    products: [
      {
        name: 'PICADA FAMILIAR',
        description:
          'Pollo, lomito, cerdo, chorizo y butifarra con papa, patacón y salsas. Para 4.',
        priceCop: 52000,
      },
      {
        name: 'BANDEJA CONTINENTAL',
        description:
          'Dos perros, una salchipapa y un patacón con todo. Lo mejor de la casa en una bandeja.',
        priceCop: 45000,
      },
      {
        name: 'SALCHIPAPA GIGANTE',
        description:
          'Papas doradas, salchicha, pollo y carne con queso gratinado. Para 3 o 4.',
        priceCop: 38000,
      },
    ],
  },
];

export async function applyDemoShowcase(
  tx: Tx,
  tenantId: string,
): Promise<{
  codeSet: boolean;
  descriptions: number;
  extraCategories: number;
}> {
  const coded = await tx
    .update(s.tenants)
    .set({ publicCode: DEMO_PUBLIC_CODE })
    .where(and(eq(s.tenants.id, tenantId), isNull(s.tenants.publicCode)))
    .returning({ id: s.tenants.id });

  let descriptions = 0;
  for (const [category, product, text] of DEMO_DESCRIPTIONS) {
    const done = await tx
      .update(s.products)
      .set({ description: text })
      .where(
        and(
          eq(s.products.tenantId, tenantId),
          isNull(s.products.description),
          eq(s.products.name, product),
          sql`${s.products.categoryId} = (
            select c.id from pos.menu_categories c
             where c.tenant_id = ${tenantId} and c.name = ${category})`,
        ),
      )
      .returning({ id: s.products.id });
    descriptions += done.length;
  }
  let extraCategories = 0;
  for (const cat of DEMO_EXTRA_CATEGORIES) {
    const exists = await tx
      .select({ id: s.menuCategories.id })
      .from(s.menuCategories)
      .where(
        and(
          eq(s.menuCategories.tenantId, tenantId),
          eq(s.menuCategories.name, cat.name),
        ),
      );
    if (exists.length) continue;
    const [station] = await tx
      .select({ id: s.kitchenStations.id })
      .from(s.kitchenStations)
      .where(eq(s.kitchenStations.tenantId, tenantId))
      .limit(1);
    const categoryId = newId();
    await tx.insert(s.menuCategories).values({
      id: categoryId,
      tenantId,
      name: cat.name,
      color: cat.color,
      sort: 0,
      stationId: station?.id ?? null,
    });
    for (const [sort, prod] of cat.products.entries()) {
      const productId = newId();
      await tx.insert(s.products).values({
        id: productId,
        tenantId,
        categoryId,
        name: prod.name,
        description: prod.description,
        sort,
      });
      await tx.insert(s.productVariants).values({
        id: newId(),
        tenantId,
        productId,
        name: 'Único',
        priceCop: prod.priceCop,
        sort: 0,
      });
    }
    extraCategories++;
  }
  return { codeSet: coded.length > 0, descriptions, extraCategories };
}
