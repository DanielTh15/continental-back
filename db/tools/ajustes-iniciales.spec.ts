import { leerAjustesIniciales } from './ajustes-iniciales';

describe('ajustes iniciales de domicilios', () => {
  it('sin número de WhatsApp no aplica nada', () => {
    expect(leerAjustesIniciales({})).toBeNull();
    expect(leerAjustesIniciales({ DOMICILIOS_WHATSAPP: ' ' })).toBeNull();
  });

  it('agrega el indicativo de Colombia y usa los valores de la demo por defecto', () => {
    expect(
      leerAjustesIniciales({ DOMICILIOS_WHATSAPP: '300 123 4567' }),
    ).toEqual({
      whatsapp: '573001234567',
      costoCop: 4000,
      minimoCop: 20000,
      reservas: true,
    });
    expect(
      leerAjustesIniciales({
        DOMICILIOS_WHATSAPP: '+57 300-123-4567',
        DOMICILIOS_COSTO: '5.000',
        DOMICILIOS_MINIMO: '$25.000',
        RESERVAS: '0',
      }),
    ).toEqual({
      whatsapp: '573001234567',
      costoCop: 5000,
      minimoCop: 25000,
      reservas: false,
    });
  });

  it('rechaza números o valores inválidos', () => {
    expect(() =>
      leerAjustesIniciales({ DOMICILIOS_WHATSAPP: '12345' }),
    ).toThrow(/WHATSAPP/);
    expect(() =>
      leerAjustesIniciales({
        DOMICILIOS_WHATSAPP: '3001234567',
        DOMICILIOS_COSTO: 'mucho',
      }),
    ).toThrow(/DOMICILIOS_COSTO/);
  });
});
