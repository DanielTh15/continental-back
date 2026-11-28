import { eq, sql } from 'drizzle-orm';
import type { DatabaseHandle } from '../src/core/db/database';
import { branches, menuCategories, tenants } from '../src/core/db/schema';
import { inTenant, pgErrorCode } from '../src/core/db/tx';
import { newId } from '../src/core/ids';
import { appDb, ownerDb } from './helpers';

/** Dos restaurantes con una categoría cada uno, creados por el dueño (sin RLS). */
async function twoTenants(owner: DatabaseHandle) {
  const make = async (label: string) => {
    const tenantId = newId();
    const branchId = newId();
    const categoryId = newId();
    await owner.db
      .insert(tenants)
      .values({ id: tenantId, name: `Prueba RLS ${label}` });
    await owner.db
      .insert(branches)
      .values({ id: branchId, tenantId, code: 'PRINCIPAL', name: 'Sede' });
    await owner.db
      .insert(menuCategories)
      .values({ id: categoryId, tenantId, name: `CATEGORIA ${label}` });
    return { tenantId, branchId, categoryId };
  };
  return { a: await make('A'), b: await make('B') };
}

describe('RLS: un restaurante nunca ve ni toca los datos de otro', () => {
  let app: DatabaseHandle;
  let owner: DatabaseHandle;
  let t: Awaited<ReturnType<typeof twoTenants>>;

  beforeAll(async () => {
    app = appDb();
    owner = ownerDb();
    t = await twoTenants(owner);
  });

  afterAll(async () => {
    await app.pool.end();
    await owner.pool.end();
  });

  it('toda tabla del esquema pos tiene RLS activo y al menos una política', async () => {
    const { rows } = await owner.pool.query<{
      table: string;
      rls: boolean;
      policies: number;
      has_tenant: boolean;
    }>(`
      select c.relname as table, c.relrowsecurity as rls,
             (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies,
             exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped) as has_tenant
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'pos' and c.relkind in ('r', 'p')
       order by 1`);
    expect(rows.length).toBeGreaterThanOrEqual(15);
    const unprotected = rows
      .filter((r) => !r.rls || r.policies === 0)
      .map((r) => r.table);
    expect(unprotected).toEqual([]);
    // Las tablas operativas llevan tenant_id (las de plataforma: tenants, users).
    const withoutTenant = rows.filter((r) => !r.has_tenant).map((r) => r.table);
    expect(withoutTenant.sort()).toEqual(['tenants', 'users']);
  });

  it('sin contexto de restaurante, la API no ve ningún dato', async () => {
    const cats = await app.db.select().from(menuCategories);
    const ts = await app.db.select().from(tenants);
    expect(cats).toEqual([]);
    expect(ts).toEqual([]);
  });

  it('con el contexto de A ve solo lo de A', async () => {
    const seen = await inTenant(
      app.db,
      { tenantId: t.a.tenantId },
      async (tx) => ({
        categories: await tx
          .select({ id: menuCategories.id, tenantId: menuCategories.tenantId })
          .from(menuCategories),
        tenants: await tx.select({ id: tenants.id }).from(tenants),
      }),
    );
    expect(seen.categories).toEqual([
      { id: t.a.categoryId, tenantId: t.a.tenantId },
    ]);
    expect(seen.tenants).toEqual([{ id: t.a.tenantId }]);
  });

  it('con el contexto de A no puede crear datos a nombre de B', async () => {
    const error = await inTenant(app.db, { tenantId: t.a.tenantId }, (tx) =>
      tx
        .insert(menuCategories)
        .values({ id: newId(), tenantId: t.b.tenantId, name: 'INTRUSA' }),
    ).catch((e: unknown) => e);
    expect(pgErrorCode(error)).toBe('42501'); // new row violates row-level security policy
  });

  it('con el contexto de A no puede cambiar los datos de B (0 filas afectadas)', async () => {
    const updated = await inTenant(app.db, { tenantId: t.a.tenantId }, (tx) =>
      tx
        .update(menuCategories)
        .set({ name: 'HACKEADA' })
        .where(eq(menuCategories.id, t.b.categoryId))
        .returning({ id: menuCategories.id }),
    );
    expect(updated).toEqual([]);
    const [stillB] = await owner.db
      .select({ name: menuCategories.name })
      .from(menuCategories)
      .where(eq(menuCategories.id, t.b.categoryId));
    expect(stillB?.name).toBe('CATEGORIA B');
  });

  it('el contexto vale solo dentro de su transacción', async () => {
    await inTenant(app.db, { tenantId: t.a.tenantId }, async () => undefined);
    // La misma conexión del pool, ya sin contexto: no ve nada.
    const after = await app.db.select().from(menuCategories);
    expect(after).toEqual([]);
  });

  it('la API nunca puede borrar (nada se borra: se anula o desactiva)', async () => {
    const error = await inTenant(app.db, { tenantId: t.a.tenantId }, (tx) =>
      tx.delete(menuCategories).where(eq(menuCategories.id, t.a.categoryId)),
    ).catch((e: unknown) => e);
    expect(pgErrorCode(error)).toBe('42501'); // permission denied

    const { rows } = await owner.pool.query<{ n: number }>(
      `select count(*)::int as n from information_schema.role_table_grants
        where grantee = 'pos_app' and table_schema = 'pos' and privilege_type in ('DELETE', 'TRUNCATE')`,
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('la API no puede leer las tablas internas de migraciones', async () => {
    const error = await app.db
      .execute(sql`select * from pos_meta.migrations`)
      .catch((e: unknown) => e);
    expect(pgErrorCode(error)).toBe('42501');
  });
});
