import { fileKey, matchPhotos, type MatchProduct } from './fotos-match';

const p = (category: string, name: string): MatchProduct => ({
  id: `${category}/${name}`,
  name,
  category,
});

const PRODUCTS = [
  p('PERROS', 'SENCILLO'),
  p('PERROS', 'ESCOCÉS'),
  p('MAICITOS', 'SENCILLO'),
  p('PATACONES', 'CON TODO'),
  p('MAICITOS', 'CON TODO'),
  p('CARNES', 'LOMITO DE RES ENCEBOLLADO'),
  p('JUGOS NATURALES', 'MARACUYA'),
  p('BEBIDAS', 'GASEOSA PET 600'),
];

const statusOf = (file: string) => matchPhotos([file], PRODUCTS)[0]!;

describe('fotos: unir cada archivo con su producto por el nombre', () => {
  it('ignora tildes, mayúsculas, guiones, espacios y la extensión', () => {
    expect(fileKey('C:/marca/fotos/Lomito-de_Res  ENCEBOLLADO.JPG')).toBe(
      'lomito de res encebollado',
    );
    for (const f of [
      'lomito de res encebollado.jpg',
      'LOMITO-DE-RES-ENCEBOLLADO.webp',
      'escoces.png',
      'Escocés.jpeg',
      'maracuyá.jpg',
      'gaseosa pet 600.jpg',
    ])
      expect(statusOf(f).status, f).toBe('ok');
  });

  it('un nombre repetido en dos categorías pide la categoría, en singular o plural y en cualquier orden', () => {
    const amb = statusOf('sencillo.jpg');
    expect(amb.status).toBe('ambiguous');
    expect(amb.status === 'ambiguous' && amb.candidates).toHaveLength(2);
    for (const [file, id] of [
      ['perro-sencillo.jpg', 'PERROS/SENCILLO'],
      ['Perros sencillo.png', 'PERROS/SENCILLO'],
      ['sencillo maicitos.webp', 'MAICITOS/SENCILLO'],
      ['maicito sencillo.jpg', 'MAICITOS/SENCILLO'],
      ['patacon con todo.jpg', 'PATACONES/CON TODO'],
      ['patacones-con-todo.jpg', 'PATACONES/CON TODO'],
      ['jugo natural maracuya.jpg', 'JUGOS NATURALES/MARACUYA'],
    ] as const) {
      const r = statusOf(file);
      expect(r.status === 'ok' && r.product.id, file).toBe(id);
    }
  });

  it('lo que no coincide se reporta, no se adivina', () => {
    expect(statusOf('perro con queso.jpg').status).toBe('unmatched');
    expect(statusOf('IMG_2041.jpg').status).toBe('unmatched');
  });
});
