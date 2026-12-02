import { validateEnv } from './env';

describe('configuración (.env)', () => {
  const base = {
    DATABASE_URL: 'postgresql://pos_app:x@localhost:5432/pos_dev',
    JWT_SECRET: 'un-secreto-de-prueba-con-32-bytes-o-mas-xx',
  };

  it('exige un JWT_SECRET de 32 bytes o más que no sea el de ejemplo', () => {
    expect(() => validateEnv({ ...base, JWT_SECRET: 'corto' })).toThrow(
      /JWT_SECRET/,
    );
    expect(() =>
      validateEnv({
        ...base,
        JWT_SECRET: 'CAMBIAR_POR_UN_SECRETO_ALEATORIO_DE_32_BYTES_O_MAS',
      }),
    ).toThrow(/JWT_SECRET/);
    const { JWT_SECRET: _omit, ...withoutSecret } = base;
    expect(() => validateEnv(withoutSecret)).toThrow(/JWT_SECRET/);
  });

  it('aplica los valores por defecto y convierte tipos', () => {
    const env = validateEnv({
      ...base,
      PORT: '3100',
      CORS_ORIGINS: 'http://localhost:4200, http://127.0.0.1:4200',
    });
    expect(env.PORT).toBe(3100);
    expect(env.NODE_ENV).toBe('development');
    expect(env.CORS_ORIGINS).toEqual([
      'http://localhost:4200',
      'http://127.0.0.1:4200',
    ]);
  });

  it('no arranca sin DATABASE_URL o con una que no es postgresql://', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
    expect(() =>
      validateEnv({ DATABASE_URL: 'mysql://x@localhost/db' }),
    ).toThrow(/postgresql/);
  });
  it('TRUST_PROXY: solo localhost por defecto; acepta saltos o una lista de Express', () => {
    expect(validateEnv(base).TRUST_PROXY).toBe('loopback');
    expect(validateEnv({ ...base, TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2);
    expect(
      validateEnv({ ...base, TRUST_PROXY: 'loopback,linklocal,uniquelocal' })
        .TRUST_PROXY,
    ).toBe('loopback,linklocal,uniquelocal');
  });
});
