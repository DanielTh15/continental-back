import { randomInt } from 'node:crypto';
import { z } from 'zod';

/** Reglas de una clave nueva (no de una existente: al iniciar sesión se acepta cualquier clave guardada). */
export const newPasswordSchema = z
  .string({ message: 'Escribe la clave nueva' })
  .min(8, 'La clave debe tener al menos 8 caracteres')
  .max(128, 'La clave puede tener hasta 128 caracteres')
  .refine(
    (v) => /\p{L}/u.test(v) && /\d/.test(v),
    'La clave debe tener letras y números',
  );

export const usernameSchema = z
  .string({ message: 'Escribe el usuario' })
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9._-]{3,30}$/,
    'El usuario debe tener de 3 a 30 letras sin tildes, números, punto, guion o guion bajo',
  );

export const fullNameSchema = z
  .string({ message: 'Escribe el nombre' })
  .trim()
  .min(2, 'El nombre debe tener al menos 2 letras')
  .max(80, 'El nombre puede tener hasta 80 letras');

const WORDS = [
  'Mesa',
  'Sol',
  'Luna',
  'Pan',
  'Mango',
  'Coco',
  'Rio',
  'Arepa',
  'Cafe',
  'Lima',
  'Piña',
  'Menta',
];

/** Clave temporal fácil de dictar ("Mango-4821-Sol"); la persona la cambia al entrar. */
export function temporaryPassword(): string {
  const w = () => WORDS[randomInt(WORDS.length)]!;
  return `${w()}-${randomInt(1000, 10000)}-${w()}`;
}
