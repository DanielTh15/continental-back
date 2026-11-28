import { parseInt8 } from './database';

describe('bigint de Postgres → number', () => {
  it('convierte pesos y conteos exactos', () => {
    expect(parseInt8('0')).toBe(0);
    expect(parseInt8('86000')).toBe(86_000);
    expect(parseInt8('-2000')).toBe(-2_000);
    expect(parseInt8('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('falla en voz alta si el valor no cabe exacto (no redondea en silencio)', () => {
    expect(() => parseInt8('9007199254740993')).toThrow(RangeError);
  });
});
