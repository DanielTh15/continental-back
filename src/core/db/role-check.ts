import type { Pool, PoolClient } from 'pg';

/**
 * La API debe conectarse con un rol al que RLS le aplique. Un rol salta RLS si es superusuario,
 * tiene BYPASSRLS, o es dueño (o miembro del dueño) de las tablas. Si alguna de esas cosas pasa,
 * la API no arranca: así un error de configuración no expone los datos de otro restaurante.
 */
export interface DbRoleReport {
  role: string;
  problems: string[];
}

const QUERY = `
  select
    current_user as role,
    r.rolsuper as is_super,
    r.rolbypassrls as bypass_rls,
    pg_has_role(current_user, d.datdba, 'USAGE') as owns_database,
    (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'pos' and c.relkind in ('r', 'p')
        and pg_has_role(current_user, c.relowner, 'USAGE')) as owned_tables,
    (select count(*)::int from pg_namespace n
      where n.nspname in ('pos', 'pos_meta', 'pos_auth') and pg_has_role(current_user, n.nspowner, 'USAGE')) as owned_schemas
  from pg_roles r, pg_database d
  where r.rolname = current_user and d.datname = current_database()`;

interface Row {
  role: string;
  is_super: boolean;
  bypass_rls: boolean;
  owns_database: boolean;
  owned_tables: number;
  owned_schemas: number;
}

export async function inspectDbRole(
  conn: Pool | PoolClient,
): Promise<DbRoleReport> {
  const { rows } = await conn.query<Row>(QUERY);
  const r = rows[0];
  if (!r) throw new Error('No se pudo leer el rol de la conexión');
  const problems: string[] = [];
  if (r.is_super) problems.push('es superusuario');
  if (r.bypass_rls) problems.push('tiene BYPASSRLS');
  if (r.owns_database)
    problems.push('es dueño de la base de datos (o miembro del dueño)');
  if (r.owned_schemas > 0)
    problems.push(
      'es dueño de los esquemas pos/pos_meta/pos_auth (o miembro del dueño)',
    );
  if (r.owned_tables > 0)
    problems.push(
      `es dueño de ${r.owned_tables} tablas del esquema pos (o miembro del dueño)`,
    );
  return { role: r.role, problems };
}

export class UnsafeDbRoleError extends Error {
  constructor(report: DbRoleReport) {
    super(
      `La API no puede usar el rol "${report.role}" porque salta RLS: ${report.problems.join('; ')}. ` +
        'Usa en DATABASE_URL un rol que no sea dueño de las tablas (pos_app).',
    );
    this.name = 'UnsafeDbRoleError';
  }
}

export async function assertSafeDbRole(
  conn: Pool | PoolClient,
): Promise<DbRoleReport> {
  const report = await inspectDbRole(conn);
  if (report.problems.length > 0) throw new UnsafeDbRoleError(report);
  return report;
}
