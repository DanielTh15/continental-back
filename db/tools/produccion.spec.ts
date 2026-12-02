import { conUsuario, resolverConexiones } from './produccion';

describe('arranque de producción: conexiones', () => {
  const admin = 'postgresql://postgres:secreta@db.interna:5432/railway';
  const claves = {
    CLAVE_OWNER: 'clave-del-dueno-larga',
    CLAVE_APP: 'clave-de-la-app-larga',
  };

  it('cambia solo el usuario y la clave (codificados) de la conexión', () => {
    expect(conUsuario(admin, 'pos_app', 'a b/c@d')).toBe(
      'postgresql://pos_app:a%20b%2Fc%40d@db.interna:5432/railway',
    );
  });

  it('arma pos_owner y pos_app desde ADMIN_DATABASE_URL', () => {
    const cx = resolverConexiones({ ADMIN_DATABASE_URL: admin, ...claves });
    expect(cx.admin).toBe(admin);
    expect(cx.owner).toBe(
      'postgresql://pos_owner:clave-del-dueno-larga@db.interna:5432/railway',
    );
    expect(cx.app).toBe(
      'postgresql://pos_app:clave-de-la-app-larga@db.interna:5432/railway',
    );
  });

  it('respeta DATABASE_URL y MIGRATIONS_URL si vienen escritas', () => {
    const cx = resolverConexiones({
      DATABASE_URL: 'postgresql://pos_app:x@h/db',
      MIGRATIONS_URL: 'postgresql://pos_owner:y@h/db',
    });
    expect(cx).toEqual({
      admin: null,
      owner: 'postgresql://pos_owner:y@h/db',
      app: 'postgresql://pos_app:x@h/db',
    });
  });

  it('no arranca sin conexiones ni con claves cortas', () => {
    expect(() => resolverConexiones({})).toThrow(/Faltan las conexiones/);
    expect(() =>
      resolverConexiones({
        ADMIN_DATABASE_URL: admin,
        CLAVE_OWNER: 'corta',
        CLAVE_APP: 'x',
      }),
    ).toThrow(/CLAVE_OWNER/);
  });
});
