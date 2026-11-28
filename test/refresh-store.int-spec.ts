import { authenticationStoreContract } from '@nestjs/authentication/testing';
import { DrizzleRefreshTokenStore } from '../src/modules/auth/refresh-token.store';
import { appDb } from './helpers';

/** El almacén de refresh tokens en PostgreSQL cumple el contrato oficial de @nestjs/authentication. */
describe('almacén de refresh tokens (contrato de @nestjs/authentication)', () => {
  const { db, pool } = appDb();
  afterAll(() => pool.end());

  for (const c of authenticationStoreContract(
    () => ({ refreshTokens: new DrizzleRefreshTokenStore(db) }),
    { contracts: ['refreshTokens'], concurrent: true },
  )) {
    it(c.name, () => c.run());
  }
});
