import { z } from 'zod';

const id = z.string().uuid('Identificador inválido');
const NO_CHANGES = 'No hay cambios para guardar';
const atLeastOne = (v: Record<string, unknown>) =>
  Object.values(v).some((x) => x !== undefined);

const zoneName = z
  .string({ message: 'Escribe el nombre de la zona' })
  .trim()
  .min(1, 'Escribe el nombre de la zona')
  .max(40, 'El nombre de la zona admite hasta 40 letras');

const label = z
  .string({ message: 'Escribe el nombre de la mesa' })
  .trim()
  .min(1, 'Escribe el nombre de la mesa')
  .max(20, 'El nombre de la mesa admite hasta 20 letras');

const seats = z
  .number({ message: 'Escribe cuántos puestos tiene' })
  .int('Los puestos van en números enteros')
  .min(1, 'La mesa debe tener al menos 1 puesto')
  .max(50, 'Una mesa admite hasta 50 puestos');

export const createZoneSchema = z.object({ name: zoneName });
export type CreateZone = z.infer<typeof createZoneSchema>;

export const updateZoneSchema = z
  .object({ name: zoneName.optional(), isActive: z.boolean().optional() })
  .refine(atLeastOne, NO_CHANGES);
export type UpdateZone = z.infer<typeof updateZoneSchema>;

export const createTableSchema = z.object({ zoneId: id, label, seats });
export type CreateTable = z.infer<typeof createTableSchema>;

/** Varias mesas de una vez: "Mesa 13" … "Mesa 16". */
export const createTablesSchema = z.object({
  zoneId: id,
  prefix: z
    .string()
    .trim()
    .max(14, 'El prefijo admite hasta 14 letras')
    .default('Mesa'),
  from: z
    .number({ message: 'Escribe desde qué número' })
    .int('El número debe ser entero')
    .min(1, 'El primer número debe ser al menos 1')
    .max(9999, 'El número no puede pasar de 9999'),
  count: z
    .number({ message: 'Escribe cuántas mesas' })
    .int('La cantidad debe ser un número entero')
    .min(1, 'Crea al menos 1 mesa')
    .max(50, 'Crea hasta 50 mesas de una vez'),
  seats,
});
export type CreateTables = z.infer<typeof createTablesSchema>;

export const updateTableSchema = z
  .object({
    zoneId: id.optional(),
    label: label.optional(),
    seats: seats.optional(),
    isActive: z.boolean().optional(),
  })
  .refine(atLeastOne, NO_CHANGES);
export type UpdateTable = z.infer<typeof updateTableSchema>;

export const floorReorderSchema = z.object({
  kind: z.enum(['zones', 'tables'], { message: 'Tipo de lista inválido' }),
  ids: z
    .array(id)
    .min(1, 'La lista está vacía')
    .max(500, 'La lista es demasiado larga')
    .refine(
      (ids) => new Set(ids).size === ids.length,
      'Hay elementos repetidos',
    ),
});
export type FloorReorder = z.infer<typeof floorReorderSchema>;

const pos = z
  .number({ message: 'La posición va en números' })
  .int('La posición va en números enteros')
  .min(0, 'La mesa quedó fuera del plano')
  .max(100, 'La mesa quedó fuera del plano')
  .nullable();

export const floorLayoutSchema = z.object({
  positions: z
    .array(z.object({ id, posX: pos, posY: pos }))
    .min(1, 'La lista está vacía')
    .max(500, 'La lista es demasiado larga')
    .refine(
      (ps) => new Set(ps.map((p) => p.id)).size === ps.length,
      'Hay mesas repetidas',
    )
    .refine(
      (ps) => ps.every((p) => (p.posX === null) === (p.posY === null)),
      'Cada mesa necesita las dos coordenadas o ninguna',
    ),
});
export type FloorLayout = z.infer<typeof floorLayoutSchema>;
