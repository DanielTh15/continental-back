import { pointsBalance } from './loyalty.balance';

const d = (s: string) => new Date(s);

describe('saldo de Puntos Continental', () => {
  it('suma lo ganado y resta lo canjeado', () => {
    const r = pointsBalance(
      [
        { points: 50, createdAt: d('2026-01-01'), expiresAt: null },
        { points: 30, createdAt: d('2026-02-01'), expiresAt: null },
        { points: -60, createdAt: d('2026-03-01'), expiresAt: null },
      ],
      d('2026-04-01'),
    );
    expect(r).toEqual({ balance: 20, nextExpiry: null });
  });

  it('los puntos vencidos no cuentan, y el canje gasta primero los más viejos', () => {
    const entries = [
      { points: 100, createdAt: d('2026-01-01'), expiresAt: d('2027-01-01') },
      { points: 100, createdAt: d('2026-06-01'), expiresAt: d('2027-06-01') },
      // Gasta 80 del primer lote: de él quedan 20, que vencen en enero.
      { points: -80, createdAt: d('2026-07-01'), expiresAt: null },
    ];
    expect(pointsBalance(entries, d('2026-12-01'))).toEqual({
      balance: 120,
      nextExpiry: { points: 20, at: d('2027-01-01') },
    });
    // En febrero de 2027 los 20 viejos ya vencieron.
    expect(pointsBalance(entries, d('2027-02-01')).balance).toBe(100);
    // Y en julio, todo.
    expect(pointsBalance(entries, d('2027-07-01')).balance).toBe(0);
  });

  it('un canje no usa puntos que ya estaban vencidos en ese momento', () => {
    const r = pointsBalance(
      [
        { points: 100, createdAt: d('2026-01-01'), expiresAt: d('2026-02-01') },
        { points: 50, createdAt: d('2026-03-01'), expiresAt: null },
        { points: -50, createdAt: d('2026-03-02'), expiresAt: null },
      ],
      d('2026-04-01'),
    );
    expect(r.balance).toBe(0);
  });
});
