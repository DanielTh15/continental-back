import { z } from 'zod';
import { newPasswordSchema } from '../../core/auth/passwords';

export const loginSchema = z.object({
  username: z
    .string({ message: 'Escribe tu usuario' })
    .trim()
    .min(1, 'Escribe tu usuario')
    .max(60),
  password: z
    .string({ message: 'Escribe tu clave' })
    .min(1, 'Escribe tu clave')
    .max(4096),
});
export type LoginBody = z.infer<typeof loginSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z
    .string({ message: 'Escribe tu clave actual' })
    .min(1, 'Escribe tu clave actual')
    .max(4096),
  newPassword: newPasswordSchema,
});
export type ChangePasswordBody = z.infer<typeof changePasswordSchema>;
