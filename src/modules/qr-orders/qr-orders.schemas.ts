import { z } from 'zod';
import { lineInputSchema } from '../orders/orders.schemas';

/** «4», «Mesa 4» o «T2»: lo que el cliente escribe como número de su mesa. */
export const mesaNumeroSchema = z
  .string()
  .trim()
  .min(1, 'Escribe el número de tu mesa')
  .max(20, 'El número de mesa admite hasta 20 letras');

const discountCodeField = z
  .string()
  .trim()
  .max(30, 'El código admite hasta 30 letras')
  .transform((v) => v || null)
  .nullish();

/** Lo que manda la carta del cliente. Sin precios: los pone el servidor. */
export const qrOrderSchema = z.strictObject({
  /** Clave del celular (uuid): reintentar el envío devuelve la misma solicitud. */
  key: z.string().uuid('Clave de envío inválida'),
  /** Código del QR de una mesa (QR viejos, uno por mesa). */
  mesa: z
    .string()
    .regex(/^[a-f0-9]{6,32}$/, 'Código de mesa inválido')
    .nullish(),
  /** Número de mesa que escribe el cliente (QR único). Sin mesa, el pedido es para llevar. */
  mesaNumero: mesaNumeroSchema.nullish(),
  customerName: z
    .string()
    .trim()
    .max(80, 'El nombre admite hasta 80 letras')
    .transform((v) => v || null)
    .nullish(),
  lines: z
    .array(lineInputSchema, { message: 'Agrega al menos un plato' })
    .min(1, 'Agrega al menos un plato')
    .max(
      30,
      'Un pedido desde la carta admite hasta 30 platos',
    ) /** Código de descuento que escribió el cliente (opcional). */,
  discountCode: discountCodeField,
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

// ---- Domicilios por link (experimental) -------------------------------------------------------

export const PAYMENT_KINDS = ['EFECTIVO', 'TRANSFERENCIA', 'TARJETA'] as const;

const texto = (max: number, label: string) =>
  z
    .string()
    .trim()
    .max(max, `${label} admite hasta ${max} letras`)
    .transform((v) => v || null)
    .nullish();

/** Lo que manda el cliente desde el link de domicilios. Sin precios: los pone el servidor. */
export const deliveryOrderSchema = z.strictObject({
  key: z.string().uuid('Clave de envío inválida'),
  customerName: z
    .string({ message: 'Escribe tu nombre' })
    .trim()
    .min(2, 'Escribe tu nombre')
    .max(80, 'El nombre admite hasta 80 letras'),
  phone: z
    .string({ message: 'Escribe tu celular' })
    .trim()
    .transform((v) => v.replace(/[\s().-]/g, ''))
    .pipe(z.string().regex(/^\+?\d{7,13}$/, 'Escribe un celular válido')),
  address: z
    .string({ message: 'Escribe la dirección' })
    .trim()
    .min(5, 'Escribe la dirección completa')
    .max(120, 'La dirección admite hasta 120 letras'),
  /** Barrio: de la lista del restaurante (si tiene) o escrito por el cliente. */
  zone: texto(60, 'El barrio'),
  reference: texto(120, 'Las indicaciones'),
  payment: z.enum(PAYMENT_KINDS, { message: 'Elige cómo vas a pagar' }),
  /** Efectivo: con cuánto paga, para llevar el cambio. */
  cashForCop: z
    .number()
    .int()
    .min(0)
    .max(5_000_000, 'El valor es demasiado alto')
    .nullish(),
  lines: z
    .array(lineInputSchema, { message: 'Agrega al menos un plato' })
    .min(1, 'Agrega al menos un plato')
    .max(30, 'Un domicilio admite hasta 30 platos'),
  discountCode: discountCodeField,
});
export type DeliveryOrderInput = z.infer<typeof deliveryOrderSchema>;

const zoneSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(2, 'Escribe el nombre del barrio')
    .max(60, 'El barrio admite hasta 60 letras'),
  feeCop: z
    .number({ message: 'Escribe el valor' })
    .int('Solo pesos enteros')
    .min(0, 'No puede ser negativo')
    .max(200_000, 'El valor es demasiado alto'),
});

/** Administración → Domicilios por link. */
export const deliverySettingsSchema = z
  .strictObject({
    enabled: z.boolean(),
    /** Con indicativo: «300 123 4567» se guarda como 573001234567. */
    whatsapp: z
      .string()
      .trim()
      .transform((v) => v.replace(/\D/g, ''))
      .transform((v) => (v.length === 10 && v.startsWith('3') ? `57${v}` : v))
      .pipe(
        z
          .string()
          .regex(/^(\d{10,15})?$/, 'Escribe el WhatsApp con indicativo (57…)'),
      )
      .transform((v) => v || null)
      .nullable(),
    feeCop: zoneSchema.shape.feeCop,
    minOrderCop: z
      .number({ message: 'Escribe el valor' })
      .int('Solo pesos enteros')
      .min(0, 'No puede ser negativo')
      .max(2_000_000, 'El valor es demasiado alto'),
    zones: z.array(zoneSchema).max(80, 'Máximo 80 barrios'),
  })
  .refine((s) => !s.enabled || !!s.whatsapp, {
    message: 'Para encender los domicilios escribe el WhatsApp del restaurante',
    path: ['whatsapp'],
  });
export type DeliverySettings = z.infer<typeof deliverySettingsSchema>;
