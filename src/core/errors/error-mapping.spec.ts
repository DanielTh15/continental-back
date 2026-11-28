import { BadRequestException, NotFoundException } from '@nestjs/common';
import { BusinessError } from './business-error';
import { mapError } from './error-mapping';

describe('formato de errores', () => {
  it('un error de negocio conserva su código, mensaje y estado', () => {
    const r = mapError(
      new BusinessError(
        'CAJA_CERRADA',
        'La caja está cerrada. Pídele a la cajera que la abra.',
        409,
      ),
    );
    expect(r).toEqual({
      status: 409,
      body: {
        code: 'CAJA_CERRADA',
        message: 'La caja está cerrada. Pídele a la cajera que la abra.',
      },
      unexpected: false,
    });
  });

  it('un 404 de Nest sale en español con código estable', () => {
    expect(mapError(new NotFoundException()).body).toEqual({
      code: 'NO_ENCONTRADO',
      message: 'No encontramos lo que buscas.',
    });
  });

  it('la validación (400) conserva el detalle de los campos', () => {
    const r = mapError(new BadRequestException(['qty debe ser mayor que 0']));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('SOLICITUD_INVALIDA');
    expect(r.body.details).toEqual(['qty debe ser mayor que 0']);
  });

  it('una violación de unicidad de Postgres (envuelta por Drizzle) es 409 YA_EXISTE, sin detalles internos', () => {
    const drizzleError = Object.assign(new Error('Failed query: insert ...'), {
      cause: Object.assign(
        new Error(
          'duplicate key value violates unique constraint "users_username_uq"',
        ),
        { code: '23505' },
      ),
    });
    const r = mapError(drizzleError);
    expect(r).toEqual({
      status: 409,
      body: {
        code: 'YA_EXISTE',
        message: 'Ya existe un registro con esos datos.',
      },
      unexpected: false,
    });
    expect(JSON.stringify(r.body)).not.toContain('users_username_uq');
  });

  it('un CHECK violado es 422 y un conflicto de concurrencia pide reintentar', () => {
    expect(
      mapError(Object.assign(new Error('x'), { code: '23514' })).body.code,
    ).toBe('DATO_FUERA_DE_REGLA');
    expect(
      mapError(Object.assign(new Error('x'), { code: '40001' })).body.code,
    ).toBe('REINTENTAR');
  });

  it('cualquier otra cosa es 500 genérico y se marca como inesperado (sin la traza en la respuesta)', () => {
    const r = mapError(new TypeError('cannot read properties of undefined'));
    expect(r.status).toBe(500);
    expect(r.unexpected).toBe(true);
    expect(r.body.code).toBe('ERROR_INTERNO');
    expect(JSON.stringify(r.body)).not.toContain('undefined');
  });
});
