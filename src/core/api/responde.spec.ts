import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { firstValueFrom, of } from 'rxjs';
import { z } from 'zod';
import { mapError } from '../errors/error-mapping';
import {
  ContractError,
  Responde,
  ResponseContractInterceptor,
} from './responde';

const schema = z.strictObject({ id: z.string(), price: z.number().int() });

class Ctrl {
  @Responde(schema)
  declared() {}

  @Responde(null, { status: 204 })
  empty() {}

  undeclared() {}
}

function run(handler: keyof Ctrl, body: unknown) {
  const context = {
    getHandler: () => Ctrl.prototype[handler],
    getClass: () => Ctrl,
  } as unknown as ExecutionContext;
  const next: CallHandler = { handle: () => of(body) };
  return firstValueFrom(
    new ResponseContractInterceptor(new Reflector()).intercept(context, next),
  );
}

describe('contrato de las respuestas', () => {
  it('deja pasar lo que coincide con lo declarado', async () => {
    await expect(run('declared', { id: 'a', price: 3700 })).resolves.toEqual({
      id: 'a',
      price: 3700,
    });
    await expect(run('empty', undefined)).resolves.toBeUndefined();
  });

  it('una clave de más, un tipo distinto o una ruta sin @Responde son un 500 que dice qué falló', async () => {
    await expect(
      run('declared', { id: 'a', price: 3700, costo: 1 }),
    ).rejects.toThrow(ContractError);
    await expect(run('declared', { id: 'a', price: '3700' })).rejects.toThrow(
      /price/,
    );
    await expect(run('undeclared', { id: 'a' })).rejects.toThrow(
      /no declara su respuesta/,
    );
    const mapped = mapError(new ContractError('La respuesta de X no coincide'));
    expect(mapped).toMatchObject({
      status: 500,
      body: { code: 'RESPUESTA_FUERA_DE_CONTRATO' },
      unexpected: true,
    });
  });
});
