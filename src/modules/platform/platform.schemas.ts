import { z } from 'zod';
import { fullNameSchema, usernameSchema } from '../../core/auth/passwords';

export const uuidParam = z.string().uuid('Identificador inválido');

export const newAdminSchema = z.object({
  username: usernameSchema,
  fullName: fullNameSchema,
});
export type NewAdmin = z.infer<typeof newAdminSchema>;

export const createTenantSchema = z.object({
  name: z
    .string({ message: 'Escribe el nombre del restaurante' })
    .trim()
    .min(2, 'El nombre debe tener al menos 2 letras')
    .max(120),
  legalName: z.string().trim().max(160).optional(),
  nit: z
    .string()
    .trim()
    .regex(
      /^[0-9]{5,12}(-[0-9])?$/,
      'El NIT debe tener solo números (y el dígito de verificación con guion, si lo tiene)',
    )
    .optional(),
  admin: newAdminSchema,
});
export type CreateTenant = z.infer<typeof createTenantSchema>;

export const setTenantActiveSchema = z.object({
  isActive: z.boolean({ message: 'Indica si el restaurante queda activo' }),
  reason: z
    .string()
    .trim()
    .min(5, 'Escribe el motivo (mínimo 5 letras)')
    .max(200),
});
export type SetTenantActive = z.infer<typeof setTenantActiveSchema>;

export const enterSupportSchema = z.object({
  tenantId: uuidParam,
  reason: z
    .string({ message: 'Escribe el motivo de la revisión' })
    .trim()
    .min(5, 'Escribe el motivo (mínimo 5 letras)')
    .max(200),
});
export type EnterSupport = z.infer<typeof enterSupportSchema>;
