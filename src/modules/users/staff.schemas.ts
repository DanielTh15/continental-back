import { z } from 'zod';
import { fullNameSchema, usernameSchema } from '../../core/auth/passwords';

/** Roles que crea el administrador del restaurante (los administradores los crea el super administrador). */
export const STAFF_ROLES = ['CAJERO', 'MESERO', 'COCINA'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

const staffRole = z.enum(STAFF_ROLES, {
  message: 'Elige un rol: cajero, mesero o cocina',
});

export const createStaffSchema = z.object({
  username: usernameSchema,
  fullName: fullNameSchema,
  role: staffRole,
});
export type CreateStaff = z.infer<typeof createStaffSchema>;

export const updateStaffSchema = z
  .object({
    fullName: fullNameSchema.optional(),
    role: staffRole.optional(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.fullName !== undefined ||
      v.role !== undefined ||
      v.isActive !== undefined,
    'No hay cambios para guardar',
  );
export type UpdateStaff = z.infer<typeof updateStaffSchema>;
