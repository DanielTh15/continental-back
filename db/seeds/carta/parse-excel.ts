import type { Worksheet } from 'exceljs';

/**
 * Lee la carta real del restaurante desde `carta-original.xlsx`.
 *
 * La hoja tiene la carta en rejilla: cada par de columnas (nombre, precio) contiene una o dos
 * categorías apiladas. Las coordenadas están fijadas aquí a propósito: si la hoja cambia, el
 * importador FALLA con un mensaje claro en vez de inventar.
 * (Porte de `pos-restaurante/scripts/excel_to_menu_seed.py`.)
 */

export interface CartaVariant {
  name: string;
  priceCop: number;
  sort: number;
}
export interface CartaProduct {
  name: string;
  sort: number;
  variants: CartaVariant[];
}
export interface CartaCategory {
  name: string;
  color: string;
  sort: number;
  products: CartaProduct[];
}
export interface CartaAddon {
  name: string;
  priceCop: number;
  sort: number;
  /** Insumo que descuenta (una porción). Solo los que el dueño ya definió. */
  inventoryIngredient: string | null;
}
export interface Carta {
  categories: CartaCategory[];
  addons: CartaAddon[];
  /** Categorías a las que NO se les ofrecen los adicionales. */
  noAddonCategories: string[];
  /** Bebidas de la columna ADICIONALES que se omiten porque ya están en la carta. */
  skippedAddonDrinks: string[];
}

// (categoría, color, columna nombre, columna precio, fila encabezado, primera fila, última fila)
const BLOCKS: ReadonlyArray<
  readonly [string, string, string, string, number, number, number]
> = [
  ['PERROS', '#ef4444', 'D', 'E', 2, 3, 22],
  ['BEBIDAS', '#0ea5e9', 'D', 'E', 23, 24, 34],
  ['MAICITOS', '#eab308', 'G', 'H', 1, 2, 12],
  ['CARNES', '#b91c1c', 'G', 'H', 14, 15, 31],
  ['HAMBURGUESAS', '#f97316', 'J', 'K', 1, 2, 9],
  ['SUIZOS', '#a855f7', 'J', 'K', 11, 12, 21],
  ['SALCHIPAPAS', '#f59e0b', 'J', 'K', 22, 23, 30],
  ['PATACONES', '#16a34a', 'M', 'N', 1, 2, 21],
  ['CHUZOS', '#78350f', 'M', 'N', 23, 24, 31],
  ['PICADAS', '#db2777', 'P', 'Q', 1, 2, 22],
];
// Jugos naturales: precio en agua (Q) y en leche (R); encabezado en la fila 24.
const JUGOS = {
  name: 'JUGOS NATURALES',
  color: '#22c55e',
  nameCol: 'P',
  header: 24,
  first: 26,
  last: 34,
  variants: [
    ['EN AGUA', 'Q'],
    ['EN LECHE', 'R'],
  ] as const,
};

// Columna ADICIONALES (A = nombre, B = precio de VENTA, confirmado por el dueño). Filas 2-34 son comida;
// las últimas (gaseosas, jugos, cerveza, agua) son bebidas que ya están en la carta y se omiten.
const ADDON_FIRST = 2;
const ADDON_LAST_FOOD = 34;
const ADDON_LAST = 45;
const ADDON_INVENTORY: Record<string, string> = {
  'porcion pollo': 'Pollo cocido',
}; // 1 porción = 200 g
const NO_ADDON_CATEGORIES = ['BEBIDAS', 'JUGOS NATURALES'];

const REPLACEMENT_CHAR = '�';
const FIXES: Record<string, string> = {
  [`ESCOC${REPLACEMENT_CHAR}S`]: 'ESCOCÉS',
  LOMITOTRIFASICO: 'LOMITO TRIFASICO',
};

export class CartaFormatError extends Error {
  constructor(message: string) {
    super(`El Excel de la carta no tiene el formato esperado: ${message}`);
    this.name = 'CartaFormatError';
  }
}

/** Valor "plano" de una celda de exceljs (fórmulas → resultado, texto enriquecido → texto). */
export function cellValue(
  ws: Worksheet,
  address: string,
): string | number | null {
  const v: unknown = ws.getCell(address).value;
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'string' || typeof v === 'number') return v;
  if (typeof v === 'object') {
    if ('result' in v)
      return (v as { result: string | number | null }).result ?? null;
    if ('richText' in v)
      return (v as { richText: { text: string }[] }).richText
        .map((r) => r.text)
        .join('');
    if ('text' in v) return String((v as { text: unknown }).text);
  }
  throw new CartaFormatError(
    `la celda ${address} tiene un tipo inesperado (${v instanceof Date ? 'fecha' : typeof v})`,
  );
}

const squash = (s: unknown) => String(s).split(/\s+/).filter(Boolean).join(' ');

export function cleanName(v: unknown): string {
  const s = squash(v).toUpperCase();
  return FIXES[s] ?? s;
}

export function addonName(raw: unknown): string {
  let n = squash(raw).toLowerCase().replaceAll(REPLACEMENT_CHAR, '');
  if (n.startsWith('porcion de '))
    n = `porción de ${n.slice('porcion de '.length)}`;
  else if (n.startsWith('porcion '))
    n = `porción de ${n.slice('porcion '.length)}`;
  return n.charAt(0).toUpperCase() + n.slice(1);
}

function price(ws: Worksheet, address: string, what: string): number {
  const v = cellValue(ws, address);
  if (typeof v !== 'number' || v <= 0 || !Number.isInteger(v)) {
    throw new CartaFormatError(
      `precio inválido en ${address} (${what}): ${JSON.stringify(v)}`,
    );
  }
  return v;
}

function expectHeader(ws: Worksheet, address: string, expected: string) {
  const got = cellValue(ws, address);
  if (got === null || cleanName(got) !== expected) {
    throw new CartaFormatError(
      `encabezado inesperado en ${address}: ${JSON.stringify(got)} (esperaba ${expected})`,
    );
  }
}

export function parseCarta(ws: Worksheet): Carta {
  const categories: CartaCategory[] = [];

  BLOCKS.forEach(
    ([name, color, nameCol, priceCol, header, first, last], catSort) => {
      expectHeader(ws, `${nameCol}${header}`, name);
      const products: CartaProduct[] = [];
      for (let row = first, i = 0; row <= last; row++, i++) {
        const raw = cellValue(ws, `${nameCol}${row}`);
        if (raw === null) continue;
        const productName = cleanName(raw);
        products.push({
          name: productName,
          sort: i,
          variants: [
            {
              name: 'Único',
              priceCop: price(ws, `${priceCol}${row}`, productName),
              sort: 0,
            },
          ],
        });
      }
      categories.push({ name, color, sort: catSort, products });
    },
  );

  expectHeader(ws, `${JUGOS.nameCol}${JUGOS.header}`, JUGOS.name);
  const juices: CartaProduct[] = [];
  for (let row = JUGOS.first, i = 0; row <= JUGOS.last; row++, i++) {
    const raw = cellValue(ws, `${JUGOS.nameCol}${row}`);
    if (raw === null) continue;
    const productName = cleanName(raw);
    const variants: CartaVariant[] = [];
    for (const [variantName, col] of JUGOS.variants) {
      const v = cellValue(ws, `${col}${row}`);
      if (typeof v === 'number')
        variants.push({
          name: variantName,
          priceCop: price(ws, `${col}${row}`, `${productName} ${variantName}`),
          sort: variants.length,
        });
    }
    if (variants.length === 0)
      throw new CartaFormatError(`jugo sin precio en la fila ${row}`);
    juices.push({ name: productName, sort: i, variants });
  }
  categories.push({
    name: JUGOS.name,
    color: JUGOS.color,
    sort: categories.length,
    products: juices,
  });

  const addons: CartaAddon[] = [];
  const skippedAddonDrinks: string[] = [];
  for (let row = ADDON_FIRST; row <= ADDON_LAST; row++) {
    const raw = cellValue(ws, `A${row}`);
    if (raw === null) continue;
    if (row > ADDON_LAST_FOOD) {
      skippedAddonDrinks.push(squash(raw));
      continue;
    }
    const shown = addonName(raw);
    addons.push({
      name: shown,
      priceCop: price(ws, `B${row}`, shown),
      sort: addons.length,
      inventoryIngredient: ADDON_INVENTORY[squash(raw).toLowerCase()] ?? null,
    });
  }

  assertNoDuplicates(categories, addons);
  return {
    categories,
    addons,
    noAddonCategories: [...NO_ADDON_CATEGORIES],
    skippedAddonDrinks,
  };
}

/** La base exige nombres únicos por categoría y por grupo: mejor fallar aquí con un mensaje claro. */
function assertNoDuplicates(categories: CartaCategory[], addons: CartaAddon[]) {
  for (const c of categories) {
    const seen = new Set<string>();
    for (const p of c.products) {
      const k = p.name.toLowerCase();
      if (seen.has(k))
        throw new CartaFormatError(
          `el producto "${p.name}" está repetido en ${c.name}`,
        );
      seen.add(k);
    }
  }
  const seen = new Set<string>();
  for (const a of addons) {
    const k = a.name.toLowerCase();
    if (seen.has(k))
      throw new CartaFormatError(`el adicional "${a.name}" está repetido`);
    seen.add(k);
  }
}

export function countCarta(carta: Carta) {
  return {
    categories: carta.categories.length,
    products: carta.categories.reduce((n, c) => n + c.products.length, 0),
    variants: carta.categories.reduce(
      (n, c) => n + c.products.reduce((m, p) => m + p.variants.length, 0),
      0,
    ),
    addons: carta.addons.length,
  };
}
