import { describe, expect, it } from 'vitest';
import { cartaRank } from '../public-menu/public-menu';
import { tableKey } from './qr-orders.service';

describe('número de mesa que escribe el cliente', () => {
  it('«Mesa 4», «4», «04» y «mesa 4» son la misma mesa', () => {
    for (const v of ['Mesa 4', '4', '04', ' mesa  4 ', 'MESA #4', 'Mesa N° 4'])
      expect(tableKey(v)).toBe('4');
  });
  it('otros nombres se comparan sin tildes ni mayúsculas', () => {
    expect(tableKey('Terraza 2')).toBe(tableKey('terraza 2'));
    expect(tableKey('Balcón 1')).toBe(tableKey('balcon1'));
    expect(tableKey('Terraza 2')).not.toBe(tableKey('2'));
  });
});

describe('orden de la carta', () => {
  it('Promociones y Para compartir primero; Bebidas (y jugos) y Adiciones al final', () => {
    expect(cartaRank('PROMOCIONES')).toBe(-2);
    expect(cartaRank('Promo del día')).toBe(-2);
    expect(cartaRank('PARA COMPARTIR')).toBe(-1);
    expect(cartaRank('PERROS')).toBe(0);
    expect(cartaRank('BEBIDAS')).toBe(1);
    expect(cartaRank('JUGOS NATURALES')).toBe(1);
    expect(cartaRank('Adiciones')).toBe(2);
    expect(cartaRank('ADICIONALES')).toBe(2);
  });
});
