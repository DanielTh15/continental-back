import { assertTimeZone, businessDate, businessDayRange } from './business-day';

describe('día de negocio (America/Bogota)', () => {
  it('las 11:30 p. m. de Bogotá siguen siendo ese día aunque en UTC ya sea el siguiente', () => {
    // 2026-11-27 23:30 en Bogotá = 2026-11-28 04:30 UTC
    expect(businessDate(new Date('2026-11-28T04:30:00Z'))).toBe('2026-11-27');
  });

  it('a medianoche de Bogotá empieza el día siguiente', () => {
    expect(businessDate(new Date('2026-11-28T05:00:00Z'))).toBe('2026-11-28');
    expect(businessDate(new Date('2026-11-28T04:59:59.999Z'))).toBe(
      '2026-11-27',
    );
  });

  it('el rango del día va de medianoche a medianoche en Bogotá (UTC-5), 24 horas', () => {
    const { from, to } = businessDayRange('2026-11-27');
    expect(from.toISOString()).toBe('2026-11-27T05:00:00.000Z');
    expect(to.toISOString()).toBe('2026-11-28T05:00:00.000Z');
  });

  it('respeta otra zona horaria cuando el restaurante la tiene', () => {
    expect(businessDate(new Date('2026-11-28T04:30:00Z'), 'UTC')).toBe(
      '2026-11-28',
    );
  });

  it('rechaza fechas y zonas inválidas', () => {
    expect(() => businessDayRange('2026-02-30')).toThrow();
    expect(() => assertTimeZone('Marte/Olympus')).toThrow(RangeError);
  });
});
