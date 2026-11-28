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

export const DEMO_PUBLIC_CODE = 'demo';

/** [categoría, producto] tal como vienen del Excel → descripción. */
export const DEMO_DESCRIPTIONS: readonly (readonly [string, string, string])[] =
  [
    [
      'PERROS',
      'SENCILLO',
      'El clásico de la calle: pan suavecito, salchicha, ripio de papa y las salsas de siempre.',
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
export async function applyDemoShowcase(
  tx: Tx,
  tenantId: string,
): Promise<{ codeSet: boolean; descriptions: number }> {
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
  return { codeSet: coded.length > 0, descriptions };
}
