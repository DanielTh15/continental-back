import { DrizzleModule } from '@nestjs/drizzle';
import { Test } from '@nestjs/testing';
import { DbSafetyCheck } from '../src/core/db/db.module';
import {
  assertSafeDbRole,
  inspectDbRole,
  UnsafeDbRoleError,
} from '../src/core/db/role-check';
import { appDb, ownerDb } from './helpers';

/**
 * La API debe entrar con un rol al que RLS le aplique. Si DATABASE_URL apunta a un rol que salta RLS
 * (superusuario, BYPASSRLS, o dueño de las tablas), estas pruebas fallan y la API no arranca.
 */
describe('rol de conexión de la API', () => {
  it('el DATABASE_URL configurado NO salta RLS (no es super, ni BYPASSRLS, ni dueño)', async () => {
    const { pool } = appDb();
    try {
      const report = await inspectDbRole(pool);
      expect(report.problems).toEqual([]);
      expect(report.role).toBe('pos_app');
    } finally {
      await pool.end();
    }
  });

  it('detecta un rol que salta RLS: el dueño de las tablas (MIGRATIONS_URL)', async () => {
    const { pool } = ownerDb();
    try {
      const report = await inspectDbRole(pool);
      expect(report.problems.join(' ')).toMatch(/dueño/);
      await expect(assertSafeDbRole(pool)).rejects.toThrow(UnsafeDbRoleError);
    } finally {
      await pool.end();
    }
  });

  it('la API se niega a arrancar si se conecta con el dueño', async () => {
    const { db, pool } = ownerDb();
    const moduleRef = await Test.createTestingModule({
      imports: [DrizzleModule.forRoot({ db, autoCloseConnection: false })],
      providers: [DbSafetyCheck],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    try {
      await expect(app.init()).rejects.toThrow(/salta RLS/);
    } finally {
      await app.close().catch(() => undefined);
      await pool.end();
    }
  });

  it('la API arranca con el rol de la aplicación', async () => {
    const { db, pool } = appDb();
    const moduleRef = await Test.createTestingModule({
      imports: [DrizzleModule.forRoot({ db, autoCloseConnection: false })],
      providers: [DbSafetyCheck],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    try {
      await expect(app.init()).resolves.toBeDefined();
    } finally {
      await app.close();
      await pool.end();
    }
  });
});
