import { z } from 'zod';
import { fullNameSchema } from '../../core/auth/passwords';

/** Celular colombiano: se aceptan espacios, guiones y +57; se guarda en 10 dígitos. */
export const phoneSchema = z
  .string({ message: 'Escribe tu celular' })
  .transform((v) => v.replace(/[\s().-]/g, '').replace(/^\+?57(?=3\d{9}$)/, ''))
  .pipe(
    z
      .string()
      .regex(/^3\d{9}$/, 'Escribe tu celular de 10 dígitos (empieza por 3)'),
  );

export const pinSchema = z
  .string({ message: 'Escribe tu PIN' })
  .regex(/^\d{4}$/, 'El PIN son 4 números');

export const registerSchema = z.strictObject({
  name: fullNameSchema,
  phone: phoneSchema,
  address: z
    .string()
    .trim()
    .max(160, 'La dirección admite hasta 160 letras')
    .transform((v) => v || null)
    .nullish(),
  pin: pinSchema,
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.strictObject({
  phone: phoneSchema,
  pin: pinSchema,
});
export type LoginInput = z.infer<typeof loginSchema>;

export const loyaltySettingsSchema = z.strictObject({
  enabled: z.boolean(),
  copPerPoint: z
    .number()
    .int('Usa pesos enteros')
    .min(1, 'Mínimo $1')
    .max(1_000_000, 'Máximo $1.000.000'),
  pointValueCop: z
    .number()
    .int('Usa pesos enteros')
    .min(1, 'Mínimo $1')
    .max(100_000, 'Máximo $100.000'),
  expiryMonths: z
    .number()
    .int()
    .min(0, 'Usa 0 para que no venzan')
    .max(120, 'Máximo 120 meses'),
  minRedeemPoints: z
    .number()
    .int()
    .min(1, 'Mínimo 1 punto')
    .max(1_000_000, 'Máximo 1.000.000 de puntos'),
});
export type LoyaltySettingsInput = z.infer<typeof loyaltySettingsSchema>;

/** Código que muestra el cliente (8 letras y números, sin 0/O ni 1/I para no confundirlos). */
export const loyaltyCodeSchema = z
  .string({ message: 'Escribe el código del cliente' })
  .transform((v) => v.replace(/[\s-]/g, '').toUpperCase())
  .pipe(
    z
      .string()
      .regex(
        /^[A-HJ-NP-Z2-9]{8}$/,
        'El código del cliente son 8 letras y números',
      ),
  );

export const earnSchema = z.strictObject({
  code: loyaltyCodeSchema,
  amountCop: z
    .number({ message: 'Escribe el valor de la compra' })
    .int('Usa pesos enteros')
    .min(1, 'Escribe el valor de la compra')
    .max(100_000_000, 'Valor demasiado alto'),
  note: z
    .string()
    .trim()
    .max(140)
    .transform((v) => v || null)
    .nullish(),
});
export type EarnInput = z.infer<typeof earnSchema>;

export const redeemSchema = z.strictObject({
  code: loyaltyCodeSchema,
  points: z
    .number({ message: 'Escribe cuántos puntos canjea' })
    .int('Los puntos van en números enteros')
    .min(1, 'Escribe cuántos puntos canjea'),
});
export type RedeemInput = z.infer<typeof redeemSchema>;
