import { readFileSync } from 'node:fs';
import { Workbook, type Worksheet } from 'exceljs';
import { CARTA_XLSX, readCartaFromExcel, readCartaJson } from './load-carta';
import {
  addonName,
  CartaFormatError,
  cleanName,
  countCarta,
  parseCarta,
} from './parse-excel';

async function sheet(): Promise<Worksheet> {
  const wb = new Workbook();
  await wb.xlsx.load(readFileSync(CARTA_XLSX) as unknown as ArrayBuffer);
  return wb.worksheets[0]!;
}

describe('importador de la carta del Excel', () => {
  it('lee la carta real completa: 11 categorías, 143 productos, 150 variantes y 33 adicionales', async () => {
    const carta = await readCartaFromExcel();
    expect(countCarta(carta)).toEqual({
      categories: 11,
      products: 143,
      variants: 150,
      addons: 33,
    });
    expect(carta.categories.map((c) => c.name)).toEqual([
      'PERROS',
      'BEBIDAS',
      'MAICITOS',
      'CARNES',
      'HAMBURGUESAS',
      'SUIZOS',
      'SALCHIPAPAS',
      'PATACONES',
      'CHUZOS',
      'PICADAS',
      'JUGOS NATURALES',
    ]);
  });

  it('trae precios y nombres concretos de la carta', async () => {
    const carta = await readCartaFromExcel();
    const perros = carta.categories.find((c) => c.name === 'PERROS')!;
    expect(perros.products[0]).toEqual({
      name: 'SENCILLO',
      sort: 0,
      variants: [{ name: 'Único', priceCop: 3700, sort: 0 }],
    });
    const jugos = carta.categories.find((c) => c.name === 'JUGOS NATURALES')!;
    expect(jugos.products.every((p) => p.variants.length >= 1)).toBe(true);
    expect(
      jugos.products.some(
        (p) => p.variants.map((v) => v.name).join('/') === 'EN AGUA/EN LECHE',
      ),
    ).toBe(true);
    // "MIXTO" existe en varias categorías: por eso la categoría viaja con el producto.
    expect(
      carta.categories.filter((c) => c.products.some((p) => p.name === 'MIXTO'))
        .length,
    ).toBeGreaterThan(1);
    expect(carta.addons.find((a) => a.inventoryIngredient)).toMatchObject({
      name: 'Porción de pollo',
      inventoryIngredient: 'Pollo cocido',
    });
    expect(carta.skippedAddonDrinks).toHaveLength(11);
  });

  it('todos los precios son pesos enteros positivos', async () => {
    const carta = await readCartaFromExcel();
    const prices = [
      ...carta.categories.flatMap((c) =>
        c.products.flatMap((p) => p.variants.map((v) => v.priceCop)),
      ),
      ...carta.addons.map((a) => a.priceCop),
    ];
    expect(prices.every((p) => Number.isInteger(p) && p > 0)).toBe(true);
  });

  it('carta.json (la que carga la semilla) está al día con el Excel', async () => {
    expect(readCartaJson()).toEqual(await readCartaFromExcel());
  });

  it('falla con un mensaje claro si cambia un encabezado', async () => {
    const ws = await sheet();
    ws.getCell('D2').value = 'SALCHICHAS';
    expect(() => parseCarta(ws)).toThrow(CartaFormatError);
    expect(() => parseCarta(ws)).toThrow(/D2.*PERROS/);
  });

  it('falla si un precio no es un entero positivo', async () => {
    const ws = await sheet();
    ws.getCell('E3').value = 'tres mil';
    expect(() => parseCarta(ws)).toThrow(/precio inválido en E3/);
  });

  it('limpia nombres como el importador original', () => {
    expect(cleanName('  perro   especial ')).toBe('PERRO ESPECIAL');
    expect(cleanName('LOMITOTRIFASICO')).toBe('LOMITO TRIFASICO');
    expect(cleanName('escoc�s')).toBe('ESCOCÉS');
    expect(addonName('PORCION POLLO')).toBe('Porción de pollo');
    expect(addonName('porcion de papa')).toBe('Porción de papa');
  });
});
