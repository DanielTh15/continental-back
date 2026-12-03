import { leerUsuariosExtra } from './usuarios-extra';

describe('USUARIOS_EXTRA', () => {
  it('lee usuario:Nombre:ROL separados por coma', () => {
    expect(
      leerUsuariosExtra(
        ' Cristian.Doria:Cristian Doria:super , cajero:Cajera de prueba:CAJERO,',
      ),
    ).toEqual([
      { username: 'cristian.doria', fullName: 'Cristian Doria', rol: 'SUPER' },
      { username: 'cajero', fullName: 'Cajera de prueba', rol: 'CAJERO' },
    ]);
    expect(leerUsuariosExtra(undefined)).toEqual([]);
    expect(leerUsuariosExtra('  ')).toEqual([]);
  });

  it('detiene el arranque con un elemento mal escrito', () => {
    expect(() => leerUsuariosExtra('cajero:Cajera:ENFERMERA')).toThrow(/ROL/);
    expect(() => leerUsuariosExtra('Mal Usuario:Nombre:MESERO')).toThrow(
      /usuario:Nombre/,
    );
    expect(() => leerUsuariosExtra('mesero::MESERO')).toThrow(/usuario:Nombre/);
  });
});
