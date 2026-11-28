/**
 * Dinero en pesos colombianos ENTEROS (el COP no usa centavos en la práctica) y porcentajes en
 * puntos básicos (800 = 8,00 %). Toda división pasa por `divRound` (mitad hacia arriba), así el
 * mismo cálculo da siempre el mismo peso en la API, los informes y las pruebas.
 */

export type Cop = number;
export type BasisPoints = number;

/** Máximo que se acepta en un cálculo (10^12 pesos): muy por encima de cualquier cuenta real y lejos del límite de JS. */
export const MAX_COP = 1_000_000_000_000;

export function assertCop(value: number, what = 'valor'): asserts value is Cop {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_COP) {
    throw new RangeError(
      `${what} inválido: ${value} (debe ser un entero de pesos entre 0 y ${MAX_COP})`,
    );
  }
}

export function assertBp(
  value: number,
  max = 10_000,
  what = 'porcentaje',
): asserts value is BasisPoints {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new RangeError(
      `${what} inválido: ${value} (puntos básicos entre 0 y ${max})`,
    );
  }
}

/** round(numerator / denominator) con la mitad hacia arriba, para enteros no negativos. Exacto (BigInt). */
export function divRound(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) throw new RangeError('El divisor debe ser positivo');
  if (numerator < 0n)
    throw new RangeError('El dividendo no puede ser negativo');
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

/** Porción de un valor: comisión del medio de pago, propina sugerida. Ej.: percentOf(10_000, 1000) = 1_000. */
export function percentOf(amount: Cop, rate: BasisPoints): Cop {
  assertCop(amount, 'valor');
  assertBp(rate);
  return divRound(BigInt(amount) * BigInt(rate), 10_000n);
}

/**
 * Impuesto INCLUIDO en el precio (impoconsumo): de un bruto con impuesto, cuánto es impuesto.
 * tax = round(bruto × tasa / (10000 + tasa)). Ej.: 10.800 con 8 % → 800.
 */
export function includedTax(grossWithTax: Cop, rate: BasisPoints): Cop {
  assertCop(grossWithTax, 'valor con impuesto');
  assertBp(rate);
  if (rate === 0) return 0;
  return divRound(BigInt(grossWithTax) * BigInt(rate), 10_000n + BigInt(rate));
}

/**
 * Divide un total en `parts` cuotas enteras que SUMAN EXACTO el total.
 * Los pesos que sobran van a las primeras cuotas: 100 en 3 → [34, 33, 33].
 */
export function splitEqual(total: Cop, parts: number): Cop[] {
  assertCop(total, 'total');
  if (!Number.isInteger(parts) || parts < 1 || parts > 100) {
    throw new RangeError(`Número de partes inválido: ${parts} (entre 1 y 100)`);
  }
  const base = Math.floor(total / parts);
  const remainder = total - base * parts;
  return Array.from(
    { length: parts },
    (_, i) => base + (i < remainder ? 1 : 0),
  );
}

/** Suma de pesos que falla si se sale del rango seguro, en vez de perder precisión en silencio. */
export function sumCop(values: readonly Cop[]): Cop {
  let total = 0;
  for (const v of values) {
    assertCop(v, 'sumando');
    total += v;
  }
  assertCop(total, 'suma');
  return total;
}
