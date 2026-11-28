import fc from 'fast-check';
import {
  divRound,
  includedTax,
  MAX_COP,
  percentOf,
  splitEqual,
  sumCop,
} from './money';

const pesos = fc.integer({ min: 0, max: 50_000_000 });
const rate = fc.integer({ min: 0, max: 10_000 });

describe('dinero', () => {
  describe('divRound (mitad hacia arriba)', () => {
    it('redondea como se espera', () => {
      expect(divRound(5n, 2n)).toBe(3);
      expect(divRound(4n, 2n)).toBe(2);
      expect(divRound(7n, 3n)).toBe(2);
      expect(divRound(8n, 3n)).toBe(3);
      expect(divRound(0n, 7n)).toBe(0);
    });

    it('rechaza divisor cero o dividendo negativo', () => {
      expect(() => divRound(1n, 0n)).toThrow(RangeError);
      expect(() => divRound(-1n, 2n)).toThrow(RangeError);
    });

    it('nunca se aleja más de medio peso del valor exacto', () => {
      fc.assert(
        fc.property(
          fc.bigInt({ min: 0n, max: 10n ** 15n }),
          fc.bigInt({ min: 1n, max: 10n ** 6n }),
          (n, d) => {
            const r = BigInt(divRound(n, d));
            // |r - n/d| <= 1/2  ⇔  |2·r·d - 2·n| <= d
            const diff = 2n * r * d - 2n * n;
            return (diff < 0n ? -diff : diff) <= d;
          },
        ),
      );
    });
  });

  describe('impoconsumo incluido en el precio', () => {
    it('8 % sobre 10.800 es 800', () => {
      expect(includedTax(10_800, 800)).toBe(800);
    });

    it('apagado (0 %) no cobra impuesto', () => {
      expect(includedTax(25_000, 0)).toBe(0);
    });

    it('base + impuesto = bruto y el impuesto queda a menos de un peso de lo exacto', () => {
      fc.assert(
        fc.property(pesos, rate, (gross, r) => {
          const tax = includedTax(gross, r);
          const base = gross - tax;
          // El impuesto recalculado desde la base no se aleja más de 1 peso.
          return base >= 0 && Math.abs(percentOf(base, r) - tax) <= 1;
        }),
      );
    });
  });

  describe('porcentaje (comisión, propina)', () => {
    it('10 % de 34.500 es 3.450; 2,99 % de 50.000 es 1.495', () => {
      expect(percentOf(34_500, 1000)).toBe(3_450);
      expect(percentOf(50_000, 299)).toBe(1_495);
    });

    it('nunca supera el valor y es monótono', () => {
      fc.assert(
        fc.property(pesos, rate, rate, (amount, a, b) => {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          return (
            percentOf(amount, hi) <= amount &&
            percentOf(amount, lo) <= percentOf(amount, hi)
          );
        }),
      );
    });

    it('rechaza porcentajes fuera de rango o valores no enteros', () => {
      expect(() => percentOf(1000, 10_001)).toThrow(RangeError);
      expect(() => percentOf(10.5, 100)).toThrow(RangeError);
      expect(() => percentOf(-1, 100)).toThrow(RangeError);
    });
  });

  describe('dividir en partes iguales', () => {
    it('reparte los pesos sobrantes en las primeras cuotas', () => {
      expect(splitEqual(100, 3)).toEqual([34, 33, 33]);
      expect(splitEqual(86_000, 3)).toEqual([28_667, 28_667, 28_666]);
      expect(splitEqual(0, 2)).toEqual([0, 0]);
    });

    it('las cuotas suman EXACTO el total y difieren a lo sumo en 1 peso', () => {
      fc.assert(
        fc.property(pesos, fc.integer({ min: 1, max: 100 }), (total, parts) => {
          const q = splitEqual(total, parts);
          return (
            q.length === parts &&
            q.reduce((a, b) => a + b, 0) === total &&
            Math.max(...q) - Math.min(...q) <= 1
          );
        }),
      );
    });

    it('rechaza 0 partes o más de 100', () => {
      expect(() => splitEqual(1000, 0)).toThrow(RangeError);
      expect(() => splitEqual(1000, 101)).toThrow(RangeError);
    });
  });

  describe('sumCop', () => {
    it('suma y falla si se sale del rango', () => {
      expect(sumCop([1_000, 2_500, 0])).toBe(3_500);
      expect(() => sumCop([MAX_COP, 1])).toThrow(RangeError);
      expect(() => sumCop([1.5])).toThrow(RangeError);
    });
  });
});
