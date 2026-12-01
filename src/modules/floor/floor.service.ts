import { Injectable } from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, inArray, max, sql } from 'drizzle-orm';
import { tenantScopeOf } from '../../core/auth/principal';
import {
  explainDuplicate,
  mainBranch,
  reorderRows,
} from '../../core/db/catalog-helpers';
import type { Database } from '../../core/db/database';
import { diningTables, zones } from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import type {
  CreateTable,
  CreateTables,
  CreateZone,
  FloorLayout,
  FloorReorder,
  UpdateTable,
  UpdateZone,
} from './floor.schemas';
import { floorTableSchema, floorZoneSchema } from '../../core/api/contract';
import type { z } from 'zod';

/** Contrato: src/core/api/contract.ts. */
export type TableView = z.infer<typeof floorTableSchema>;
/** Contrato: src/core/api/contract.ts. */
export type ZoneView = z.infer<typeof floorZoneSchema>;

const DUPLICATE = {
  zones_name_uq: 'Ya hay una zona con ese nombre.',
  dining_tables_label_uq: 'Ya hay una mesa con ese nombre.',
};

const notFound = (what: string) =>
  new BusinessError('NO_ENCONTRADO', `No encontramos ${what}.`, 404);

/** Orden natural: "Mesa 2" antes que "Mesa 10". */
const natural = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
const bySort = <T extends { sort: number }>(
  a: T & { label?: string; name?: string },
  b: T & { label?: string; name?: string },
) =>
  a.sort - b.sort ||
  natural.compare(a.label ?? a.name ?? '', b.label ?? b.name ?? '');

/**
 * Salón: zonas y mesas de la sede principal. La ocupación de una mesa NO se guarda: sale de los
 * pedidos abiertos (Fase 3). Nada se borra: se desactiva.
 */
@Injectable()
export class FloorService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
  ) {}

  private async run<T>(
    fn: (tx: Tx, tenantId: string) => Promise<T>,
  ): Promise<T> {
    const scope = tenantScopeOf(this.auth.requireUser());
    try {
      return await inTenant(this.db, scope, (tx) => fn(tx, scope.tenantId));
    } catch (error) {
      throw explainDuplicate(error, DUPLICATE);
    }
  }

  async get(): Promise<{ zones: ZoneView[] }> {
    return this.run(async (tx, tenantId) => {
      const zs = await tx
        .select({
          id: zones.id,
          name: zones.name,
          sort: zones.sort,
          isActive: zones.isActive,
        })
        .from(zones)
        .where(eq(zones.tenantId, tenantId));
      const ts = await tx
        .select({
          id: diningTables.id,
          zoneId: diningTables.zoneId,
          label: diningTables.label,
          seats: diningTables.seats,
          sort: diningTables.sort,
          isActive: diningTables.isActive,
          qrToken: diningTables.qrToken,
          posX: diningTables.posX,
          posY: diningTables.posY,
        })
        .from(diningTables)
        .where(eq(diningTables.tenantId, tenantId));
      return {
        zones: zs.sort(bySort).map((z) => ({
          ...z,
          tables: ts.filter((t) => t.zoneId === z.id).sort(bySort),
        })),
      };
    });
  }

  async createZone(input: CreateZone) {
    return this.run(async (tx, tenantId) => {
      const branchId = await mainBranch(tx, tenantId);
      const [{ top }] = (await tx
        .select({ top: max(zones.sort) })
        .from(zones)
        .where(eq(zones.tenantId, tenantId))) as [{ top: number | null }];
      const [row] = await tx
        .insert(zones)
        .values({
          id: newId(),
          tenantId,
          branchId,
          name: input.name,
          sort: top === null ? 0 : top + 1,
        })
        .returning();
      return pickZone(row!);
    });
  }

  async updateZone(id: string, input: UpdateZone) {
    return this.run(async (tx, tenantId) => {
      const [before] = await tx
        .select()
        .from(zones)
        .where(and(eq(zones.id, id), eq(zones.tenantId, tenantId)))
        .for('update');
      if (!before) throw notFound('esa zona');
      if (input.isActive === false && before.isActive) {
        const active = await tx
          .select({ label: diningTables.label })
          .from(diningTables)
          .where(
            and(eq(diningTables.zoneId, id), eq(diningTables.isActive, true)),
          );
        if (active.length > 0)
          throw new BusinessError(
            'ZONA_CON_MESAS',
            `La zona ${before.name} tiene ${active.length} ${active.length === 1 ? 'mesa activa' : 'mesas activas'}. ` +
              'Desactívalas o pásalas a otra zona primero.',
            422,
          );
      }
      const [row] = await tx
        .update(zones)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        })
        .where(eq(zones.id, id))
        .returning();
      return pickZone(row!);
    });
  }

  async createTable(input: CreateTable): Promise<TableView> {
    const [created] = await this.insertTables(input.zoneId, [
      { label: input.label, seats: input.seats },
    ]);
    return created!;
  }

  /** "Mesa 13" … "Mesa 16". Si alguna ya existe, no crea ninguna y dice cuáles. */
  async createTables(input: CreateTables): Promise<TableView[]> {
    const prefix = input.prefix ? `${input.prefix} ` : '';
    const rows = Array.from({ length: input.count }, (_, i) => ({
      label: `${prefix}${input.from + i}`,
      seats: input.seats,
    }));
    if (rows.some((r) => r.label.length > 20))
      throw new BusinessError(
        'NOMBRE_LARGO',
        'Los nombres de las mesas quedarían de más de 20 letras. Usa un prefijo más corto.',
        422,
      );
    return this.insertTables(input.zoneId, rows);
  }

  private insertTables(
    zoneId: string,
    rows: { label: string; seats: number }[],
  ): Promise<TableView[]> {
    return this.run(async (tx, tenantId) => {
      const zone = await activeZone(tx, tenantId, zoneId);
      const taken = await tx
        .select({ label: diningTables.label })
        .from(diningTables)
        .where(
          and(
            eq(diningTables.branchId, zone.branchId),
            inArray(
              sql`lower(${diningTables.label})`,
              rows.map((r) => r.label.toLowerCase()),
            ),
          ),
        );
      if (taken.length > 0)
        throw new BusinessError(
          'YA_EXISTE',
          taken.length === 1
            ? `Ya hay una mesa llamada ${taken[0]!.label}.`
            : `Ya existen: ${taken.map((t) => t.label).join(', ')}.`,
          409,
        );
      const [{ top }] = (await tx
        .select({ top: max(diningTables.sort) })
        .from(diningTables)
        .where(eq(diningTables.zoneId, zoneId))) as [{ top: number | null }];
      const start = top === null ? 0 : top + 1;
      const inserted = await tx
        .insert(diningTables)
        .values(
          rows.map((r, i) => ({
            id: newId(),
            tenantId,
            branchId: zone.branchId,
            zoneId,
            label: r.label,
            seats: r.seats,
            sort: start + i,
          })),
        )
        .returning();
      return inserted.map(pickTable);
    });
  }

  async updateTable(id: string, input: UpdateTable): Promise<TableView> {
    return this.run(async (tx, tenantId) => {
      const [before] = await tx
        .select()
        .from(diningTables)
        .where(
          and(eq(diningTables.id, id), eq(diningTables.tenantId, tenantId)),
        )
        .for('update');
      if (!before) throw notFound('esa mesa');
      if (input.zoneId && input.zoneId !== before.zoneId)
        await activeZone(tx, tenantId, input.zoneId);
      // (Fase 3) Desactivar o mover una mesa con un pedido abierto se bloqueará aquí.
      const [row] = await tx
        .update(diningTables)
        .set({
          ...(input.zoneId !== undefined ? { zoneId: input.zoneId } : {}),
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.seats !== undefined ? { seats: input.seats } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        })
        .where(eq(diningTables.id, id))
        .returning();
      return pickTable(row!);
    });
  }

  /**
   * Cambia el código del QR de la mesa: el impreso deja de servir (si alguien lo copió o se
   * dañó) y hay que imprimir el nuevo.
   */
  async rotateQr(id: string): Promise<TableView> {
    return this.run(async (tx, tenantId) => {
      const [row] = await tx
        .update(diningTables)
        .set({
          qrToken: sql`substr(md5(random()::text || clock_timestamp()::text), 1, 12)`,
        })
        .where(
          and(eq(diningTables.id, id), eq(diningTables.tenantId, tenantId)),
        )
        .returning();
      if (!row) throw notFound('esa mesa');
      return pickTable(row);
    });
  }

  /** Guarda el plano del salón: la posición de varias mesas a la vez (null las quita del plano). */
  async layout(input: FloorLayout) {
    return this.run(async (tx, tenantId) => {
      let updated = 0;
      for (const p of input.positions) {
        const rows = await tx
          .update(diningTables)
          .set({ posX: p.posX, posY: p.posY })
          .where(
            and(eq(diningTables.id, p.id), eq(diningTables.tenantId, tenantId)),
          )
          .returning({ id: diningTables.id });
        if (!rows.length) throw notFound('esa mesa');
        updated += rows.length;
      }
      return { updated };
    });
  }

  async reorder(input: FloorReorder) {
    return this.run((tx) =>
      reorderRows(
        tx,
        input.kind === 'zones' ? 'zones' : 'dining_tables',
        input.ids,
      ),
    );
  }
}

async function activeZone(tx: Tx, tenantId: string, id: string) {
  const [z] = await tx
    .select({
      name: zones.name,
      branchId: zones.branchId,
      isActive: zones.isActive,
    })
    .from(zones)
    .where(and(eq(zones.id, id), eq(zones.tenantId, tenantId)));
  if (!z) throw notFound('esa zona');
  if (!z.isActive)
    throw new BusinessError(
      'ZONA_INACTIVA',
      `La zona ${z.name} está desactivada. Actívala o elige otra.`,
      422,
    );
  return z;
}

const pickZone = (r: typeof zones.$inferSelect) => ({
  id: r.id,
  name: r.name,
  sort: r.sort,
  isActive: r.isActive,
});

const pickTable = (r: typeof diningTables.$inferSelect): TableView => ({
  id: r.id,
  zoneId: r.zoneId,
  label: r.label,
  seats: r.seats,
  sort: r.sort,
  isActive: r.isActive,
  qrToken: r.qrToken,
  posX: r.posX,
  posY: r.posY,
});
