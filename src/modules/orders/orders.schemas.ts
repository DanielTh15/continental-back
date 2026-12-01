import { z } from 'zod';

const id = z.string().uuid('Identificador inválido');

/**
 * Un plato que pide el mesero. Sin precios: los pone el servidor con la carta vigente.
 * `modifierIds` puede repetir una adición para pedir varias unidades.
 */
export const lineInputSchema = z.strictObject({
  variantId: id,
  qty: z
    .number({ message: 'Escribe la cantidad' })
    .int('La cantidad va en números enteros')
    .min(1, 'La cantidad mínima es 1')
    .max(99, 'La cantidad máxima es 99'),
  modifierIds: z
    .array(id)
    .max(20, 'Un plato admite hasta 20 adiciones')
    // Repetir una adición pide más unidades (2× salchicha); hasta 10 de la misma.
    .refine(
      (ids) => ids.every((x) => ids.filter((y) => y === x).length <= 10),
      {
        message: 'Una adición admite hasta 10 unidades por plato',
      },
    )
    .default([]),
  notes: z
    .string()
    .trim()
    .max(140, 'La nota del plato admite hasta 140 letras')
    .transform((v) => v || null)
    .nullish(),
});
export type LineInput = z.infer<typeof lineInputSchema>;

const lines = z
  .array(lineInputSchema, { message: 'Agrega al menos un plato' })
  .min(1, 'Agrega al menos un plato')
  .max(60, 'Un envío admite hasta 60 platos');

export const createOrderSchema = z
  .strictObject({
    type: z.enum(['MESA', 'LLEVAR', 'DOMICILIO'], {
      message: 'Elige si es para mesa, para llevar o domicilio',
    }),
    delivery: z
      .strictObject({
        phone: z
          .string({ message: 'Escribe el celular' })
          .trim()
          .transform((v) => v.replace(/[\s().-]/g, ''))
          .pipe(z.string().regex(/^\+?\d{7,13}$/, 'Escribe un celular válido')),
        address: z
          .string({ message: 'Escribe la dirección' })
          .trim()
          .min(5, 'Escribe la dirección completa')
          .max(120, 'La dirección admite hasta 120 letras'),
        reference: z
          .string()
          .trim()
          .max(120, 'La referencia admite hasta 120 letras')
          .transform((v) => v || null)
          .nullish(),
        feeCop: z
          .number()
          .int()
          .min(0, 'El domicilio no puede ser negativo')
          .max(200_000, 'El domicilio es demasiado alto')
          .nullish(),
      })
      .nullish(),
    tableId: id.nullish(),
    customerName: z
      .string()
      .trim()
      .max(60, 'El nombre admite hasta 60 letras')
      .transform((v) => v || null)
      .nullish(),
    notes: z
      .string()
      .trim()
      .max(200, 'La nota admite hasta 200 letras')
      .transform((v) => v || null)
      .nullish(),
    lines,
  })
  .refine((o) => o.type !== 'MESA' || !!o.tableId, {
    message: 'Elige la mesa',
    path: ['tableId'],
  })
  .refine((o) => o.type === 'MESA' || !o.tableId, {
    message: 'Un pedido para llevar o domicilio no lleva mesa',
    path: ['tableId'],
  })
  .refine((o) => (o.type === 'DOMICILIO') === !!o.delivery, {
    message: 'El domicilio necesita celular y dirección',
    path: ['delivery'],
  });
export type CreateOrder = z.infer<typeof createOrderSchema>;

export const addLinesSchema = z.strictObject({ lines });
export type AddLines = z.infer<typeof addLinesSchema>;

export const voidSchema = z.strictObject({
  reason: z
    .string({ message: 'Escribe el motivo' })
    .trim()
    .min(3, 'Escribe el motivo (al menos 3 letras)')
    .max(140, 'El motivo admite hasta 140 letras'),
});
export type VoidInput = z.infer<typeof voidSchema>;

/** Clave de idempotencia de un envío (cabecera Idempotency-Key): un uuid que genera el celular. */
export const idempotencyKeySchema = z
  .string({ message: 'Falta la cabecera Idempotency-Key' })
  .uuid('La cabecera Idempotency-Key debe ser un uuid');

export const kitchenStatusSchema = z.strictObject({
  status: z.enum(['PREPARANDO', 'LISTO'], {
    message: 'El estado debe ser PREPARANDO o LISTO',
  }),
});
export type KitchenStatus = z.infer<typeof kitchenStatusSchema>;

export const setTablesSchema = z.strictObject({
  tableIds: z
    .array(id, { message: 'Elige la mesa' })
    .min(1, 'Elige al menos una mesa')
    .max(8, 'Se unen hasta 8 mesas'),
});
export type SetTables = z.infer<typeof setTablesSchema>;

export const reassignSchema = z.strictObject({ waiterId: id });
export type Reassign = z.infer<typeof reassignSchema>;

/** Contingencia: una comanda escrita en papel cuando no había sistema (o luz). */
export const paperOrderSchema = z.strictObject({
  paperRef: z
    .string({ message: 'Escribe el número de la hoja' })
    .trim()
    .min(1, 'Escribe el número de la hoja')
    .max(20, 'El número de la hoja admite hasta 20 letras'),
  paperAt: z.iso.datetime({
    message: 'Escribe la hora de la hoja',
    offset: true,
  }),
  type: z.enum(['MESA', 'LLEVAR'], { message: 'Elige mesa o para llevar' }),
  tableId: z.string().uuid('Identificador inválido').nullish(),
  customerName: z.string().trim().max(60).nullish(),
  lines,
});
export type PaperOrder = z.infer<typeof paperOrderSchema>;
