import { z } from 'zod';

const obj = z.strictObject;
const hhmm = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Escribe la hora como 19:30');
export const fechaSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Escribe la fecha como 2026-12-24');
export const personasSchema = z.coerce
  .number({ message: 'Escribe cuántas personas' })
  .int()
  .min(1, 'Mínimo 1 persona')
  .max(50, 'Máximo 50 personas');
export const horaSchema = hhmm;

/** Administración → Reservas (experimental). */
export const reservationSettingsSchema = obj({
  enabled: z.boolean(),
  /** Anticipación mínima para reservar (minutos). */
  minAdvanceMin: z.number().int().min(0).max(10_080, 'Máximo 7 días'),
  /** Cuánto queda apartada la mesa (minutos). */
  durationMin: z
    .number()
    .int()
    .min(30, 'Mínimo 30 minutos')
    .max(480, 'Máximo 8 horas'),
  maxDays: z.number().int().min(1, 'Mínimo 1 día').max(180, 'Máximo 180 días'),
  openTime: hhmm,
  closeTime: hhmm,
  /** Días con reservas: dígitos 0 (domingo) a 6 (sábado), ej. «23456». */
  days: z.string().regex(/^[0-6]*$/, 'Días inválidos'),
  slotMin: z.number().int().min(10, 'Mínimo 10 minutos').max(120),
  maxParty: z.number().int().min(1).max(50),
  /** Minutos antes de la hora en que el cliente debe estar; si no, se libera. */
  arriveBeforeMin: z.number().int().min(0).max(120, 'Máximo 120 minutos'),
})
  .refine((s) => s.closeTime > s.openTime, {
    message: 'La última hora debe ser después de la primera',
    path: ['closeTime'],
  })
  .meta({ id: 'ReservationSettings' });
export type ReservationSettings = z.infer<typeof reservationSettingsSchema>;

/** Lo que manda el cliente al reservar. */
export const reservationInputSchema = obj({
  key: z.string().uuid('Clave de envío inválida'),
  date: fechaSchema,
  time: hhmm,
  people: z
    .number({ message: 'Escribe cuántas personas' })
    .int()
    .min(1, 'Mínimo 1 persona')
    .max(50, 'Máximo 50 personas'),
  /** Mesa elegida; sin mesa, se asigna la más pequeña que alcance. */
  tableId: z.string().uuid('Mesa inválida').nullish(),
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
  notes: z
    .string()
    .trim()
    .max(200, 'La nota admite hasta 200 letras')
    .transform((v) => v || null)
    .nullish(),
});
export type ReservationInput = z.infer<typeof reservationInputSchema>;

// ---- Respuestas ---------------------------------------------------------------------------------

export const reservationSlotsSchema = obj({
  date: z.string(),
  /** Si ese día no hay reservas (día cerrado, muy lejos o ya pasó), el motivo. */
  closedReason: z.string().nullable(),
  slots: z.array(obj({ time: z.string(), tables: z.number().int() })),
}).meta({ id: 'ReservationSlots' });

export const reservationTablesSchema = obj({
  tables: z.array(
    obj({
      id: z.string(),
      label: z.string(),
      seats: z.number().int(),
      zone: z.string(),
    }),
  ),
}).meta({ id: 'ReservationTables' });

const statusSchema = z.enum([
  'PENDIENTE',
  'CONFIRMADA',
  'LLEGO',
  'CANCELADA',
  'NO_VINO',
  'LIBERADA',
]);

export const reservationPublicSchema = obj({
  id: z.string(),
  number: z.number().int(),
  /** LIBERADA: no llegó a tiempo y la mesa quedó libre. */
  status: statusSchema,
  customerName: z.string(),
  people: z.number().int(),
  table: z.string(),
  date: z.string(),
  time: z.string(),
  startsAt: z.string(),
  endsAt: z.string(),
  /** Hasta esta hora espera la mesa (la hora menos los minutos para llegar antes). */
  arriveBy: z.string(),
}).meta({ id: 'ReservationPublic' });

export const reservationListSchema = obj({
  reservations: z.array(
    obj({
      ...reservationPublicSchema.shape,
      tableId: z.string(),
      phone: z.string(),
      notes: z.string().nullable(),
      createdAt: z.string(),
    }).meta({ id: 'Reservation' }),
  ),
}).meta({ id: 'Reservations' });

export const reservationSettingsViewSchema = obj({
  ...reservationSettingsSchema.shape,
}).meta({ id: 'ReservationSettingsView' });
