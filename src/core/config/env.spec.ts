import { validateEnv } from './env';

describe('configuración (.env)', () => {
  const base = {
    DATABASE_URL: 'postgresql://pos_app:x@localhost:5432/pos_dev',
  };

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
});
