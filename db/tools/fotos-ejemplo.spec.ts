import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { TIPOS, fotoPara } from './fotos-ejemplo';

describe('fotos de ejemplo de la carta', () => {
  it('cada tipo tiene su foto en db/seeds/fotos', () => {
    for (const t of TIPOS)
      expect(existsSync(resolve(__dirname, `../seeds/fotos/${t}.webp`))).toBe(
        true,
      );
  });

  it('elige la foto por el nombre del plato y si no, por su categoría', () => {
    expect(fotoPara('SENCILLO', 'PERROS')).toBe('perros');
    expect(fotoPara('Perro Suizo', 'PERROS')).toBe('suizos');
    expect(fotoPara('HAWAIANO', 'HAMBURGUESAS')).toBe('hamburguesas');
    expect(fotoPara('MIXTO', 'PATACONES')).toBe('patacones');
    expect(fotoPara('MARACUYÁ', 'JUGOS NATURALES')).toBe('jugos');
    expect(fotoPara('COCA-COLA', 'BEBIDAS')).toBe('bebidas');
    expect(fotoPara('PUNTA DE ANCA', 'CARNES')).toBe('carnes');
    expect(fotoPara('ALGO', 'POSTRES')).toBeNull();
  });
});
