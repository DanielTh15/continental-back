import { and, asc, eq, sql } from 'drizzle-orm';
import { BusinessError } from '../errors/business-error';
import { branches } from './schema';
import { pgConstraint, pgErrorCode, type Tx } from './tx';

/** Una sede por restaurante en la interfaz: la principal (la primera activa). */
export async function mainBranch(tx: Tx, tenantId: string): Promise<string> {
  const [b] = await tx
    .select({ id: branches.id })
    .from(branches)
    .where(and(eq(branches.tenantId, tenantId), eq(branches.isActive, true)))
    .orderBy(asc(branches.createdAt))
    .limit(1);
  if (!b)
    throw new BusinessError(
      'NO_ENCONTRADO',
      'No encontramos la sede del restaurante.',
      404,
    );
  return b.id;
}

/**
 * Si el error es un nombre repetido (23505) de una restricción conocida, lo cambia por un 409 con
 * un mensaje claro; si no, lo deja pasar tal cual.
 */
export function explainDuplicate(
  error: unknown,
  messages: Record<string, string>,
): unknown {
  const constraint = pgConstraint(error);
  if (pgErrorCode(error) === '23505' && constraint && messages[constraint])
    return new BusinessError('YA_EXISTE', messages[constraint], 409);
  return error;
}

/** Tablas de catálogo que tienen columna `sort`. El nombre se elige de esta lista, nunca del cliente. */
export type SortableTable =
  | 'kitchen_stations'
  | 'menu_categories'
  | 'products'
  | 'product_variants'
  | 'modifier_groups'
  | 'modifiers'
  | 'zones'
  | 'dining_tables'
  | 'payment_methods';

/**
 * Pone el orden de una lista tal como llega (0, 1, 2…) en una sola sentencia. RLS esconde lo de otro
 * restaurante: si falta alguno, 404 y la transacción no cambia nada.
 */
export async function reorderRows(
  tx: Tx,
  table: SortableTable,
  ids: readonly string[],
): Promise<{ updated: number }> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    update pos.${sql.identifier(table)} as x
       set sort = v.ord - 1
      from unnest(${`{${ids.join(',')}}`}::uuid[]) with ordinality as v(id, ord)
     where x.id = v.id
    returning x.id`);
  if (rows.length !== ids.length)
    throw new BusinessError(
      'NO_ENCONTRADO',
      'No encontramos uno de los elementos de la lista.',
      404,
    );
  return { updated: rows.length };
}
