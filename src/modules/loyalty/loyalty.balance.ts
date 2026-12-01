/** Un movimiento de puntos, en lo que importa para el saldo. */
export interface PointsEntry {
  points: number;
  createdAt: Date;
  /** Vencimiento de los puntos ganados (null: no vencen). */
  expiresAt: Date | null;
}

export interface PointsBalance {
  balance: number;
  /** Los próximos puntos que vencen (los más viejos que quedan). */
  nextExpiry: { points: number; at: Date } | null;
}

/**
 * Saldo con vencimiento por orden de llegada: cada canje gasta primero los puntos más viejos que
 * seguían vigentes en ese momento; lo que queda de un lote vencido ya no cuenta.
 */
export function pointsBalance(
  entries: readonly PointsEntry[],
  now: Date,
): PointsBalance {
  const lots: { left: number; expiresAt: Date | null }[] = [];
  let debt = 0;
  const sorted = [...entries].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
  );
  for (const e of sorted) {
    if (e.points > 0) {
      lots.push({ left: e.points, expiresAt: e.expiresAt });
      continue;
    }
    let need = -e.points;
    for (const lot of lots) {
      if (need === 0) break;
      if (lot.left === 0 || (lot.expiresAt && lot.expiresAt <= e.createdAt))
        continue;
      const take = Math.min(lot.left, need);
      lot.left -= take;
      need -= take;
    }
    // Un ajuste negativo mayor que lo disponible queda como deuda contra lo que se gane después.
    debt += need;
  }
  const live = lots.filter(
    (l) => l.left > 0 && (!l.expiresAt || l.expiresAt > now),
  );
  for (const lot of live) {
    if (debt === 0) break;
    const take = Math.min(lot.left, debt);
    lot.left -= take;
    debt -= take;
  }
  const balance = live.reduce((s, l) => s + l.left, 0);
  const expiring = live
    .filter((l) => l.left > 0 && l.expiresAt)
    .sort((a, b) => a.expiresAt!.getTime() - b.expiresAt!.getTime())[0];
  return {
    balance,
    nextExpiry: expiring
      ? { points: expiring.left, at: expiring.expiresAt! }
      : null,
  };
}
