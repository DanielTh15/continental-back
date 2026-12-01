import { z } from 'zod';
import { lineInputSchema } from '../orders/orders.schemas';

/** Lo que manda la carta del cliente. Sin precios: los pone el servidor. */
export const qrOrderSchema = z.strictObject({
  /** Clave del celular (uuid): reintentar el envío devuelve la misma solicitud. */
  key: z.string().uuid('Clave de envío inválida'),
  /** Código del QR de la mesa; sin él, el pedido es para llevar. */
  mesa: z
    .string()
    .regex(/^[a-f0-9]{6,32}$/, 'Código de mesa inválido')
    .nullish(),
  customerName: z
    .string()
    .trim()
    .max(80, 'El nombre admite hasta 80 letras')
    .transform((v) => v || null)
    .nullish(),
  lines: z
    .array(lineInputSchema, { message: 'Agrega al menos un plato' })
    .min(1, 'Agrega al menos un plato')
    .max(30, 'Un pedido desde la carta admite hasta 30 platos'),
});
export type QrOrderInput = z.infer<typeof qrOrderSchema>;

export const rejectSchema = z.strictObject({
  reason: z
    .string()
    .trim()
    .min(3, 'Escribe el motivo (mínimo 3 letras)')
    .max(140, 'El motivo admite hasta 140 letras'),
});
export type RejectInput = z.infer<typeof rejectSchema>;

export const qrSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  ttlMin: z
    .number()
    .int()
    .min(5, 'Mínimo 5 minutos')
    .max(120, 'Máximo 120 minutos'),
  maxPending: z.number().int().min(1, 'Mínimo 1').max(40, 'Máximo 40'),
});
export type QrSettings = z.infer<typeof qrSettingsSchema>;
