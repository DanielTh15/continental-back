import {
  cleanOverrides,
  effectivePermissions,
  overridesFor,
  PERMISSION_KEYS,
} from './permissions';

describe('permisos por persona', () => {
  it('sin cambios, cada rol trae los suyos', () => {
    const mesero = effectivePermissions('MESERO', {});
    expect(mesero.mesas).toBe(true);
    expect(mesero.caja).toBe(false);
    const admin = effectivePermissions('ADMIN', {});
    expect(PERMISSION_KEYS.every((k) => admin[k])).toBe(true);
  });

  it('las excepciones encienden o apagan sobre el rol', () => {
    const p = effectivePermissions('COCINA', {
      inventario: true,
      cocina: false,
    });
    expect(p.inventario).toBe(true);
    expect(p.cocina).toBe(false);
  });

  it('solo guarda lo que se aparta del rol', () => {
    expect(overridesFor('MESERO', { mesas: true, caja: true })).toEqual({
      caja: true,
    });
    // Volver a dejarlo como el rol borra la excepción.
    expect(overridesFor('MESERO', { caja: false }, { caja: true })).toEqual({});
    // Lo anterior que no se toca se conserva.
    expect(overridesFor('MESERO', { reservas: false }, { caja: true })).toEqual(
      {
        caja: true,
        reservas: false,
      },
    );
  });

  it('ignora claves desconocidas o valores raros de la base', () => {
    expect(cleanOverrides({ caja: true, usuarios: true, mesas: 'si' })).toEqual(
      {
        caja: true,
      },
    );
    expect(cleanOverrides(null)).toEqual({});
  });
});
