import { assertLocalDatabase } from './env';

describe('seguro de las herramientas que borran', () => {
  it('acepta pos_dev y pos_test locales', () => {
    expect(
      assertLocalDatabase('postgresql://pos_owner:x@localhost:5432/pos_dev', [
        'pos_dev',
        'pos_test',
      ]),
    ).toEqual({ database: 'pos_dev', user: 'pos_owner' });
    expect(
      assertLocalDatabase('postgresql://pos_owner:x@127.0.0.1/pos_test', [
        'pos_test',
      ]).database,
    ).toBe('pos_test');
  });

  it('rechaza una base remota', () => {
    expect(() =>
      assertLocalDatabase('postgresql://u:x@db.ejemplo.com:5432/pos_dev', [
        'pos_dev',
      ]),
    ).toThrow(/local/);
  });

  it('rechaza otra base local (por ejemplo postgres) o pos_dev cuando solo se permite pos_test', () => {
    expect(() =>
      assertLocalDatabase('postgresql://u:x@localhost/postgres', [
        'pos_dev',
        'pos_test',
      ]),
    ).toThrow(/pos_dev o pos_test/);
    expect(() =>
      assertLocalDatabase('postgresql://u:x@localhost/pos_dev', ['pos_test']),
    ).toThrow(/pos_test/);
  });
});
