import { z } from 'zod';

const id = z.string().uuid('Identificador inválido');
const isoDate = z.string();
const pesos = (what: string, max = 50_000_000) =>
  z
    .number({ message: `Escribe ${what}` })
    .int('Solo pesos enteros')
    .min(0, `${what} no puede ser negativo`)
    .max(max, `${what} es demasiado alto`);
const reason = z
  .string({ message: 'Escribe el motivo' })
  .trim()
  .min(3, 'Escribe el motivo (al menos 3 letras)')
  .max(140, 'El motivo admite hasta 140 letras');

// ---- Entradas ---------------------------------------------------------------------------------

export const openShiftSchema = z.strictObject({
  openingFloatCop: pesos('la base'),
});
export type OpenShift = z.infer<typeof openShiftSchema>;

export const movementSchema = z.strictObject({
  direction: z.enum(['IN', 'OUT'], { message: 'Elige entrada o salida' }),
  amountCop: pesos('el valor').refine(
    (v) => v > 0,
    'El valor debe ser mayor a 0',
  ),
  reason,
});
export type MovementInput = z.infer<typeof movementSchema>;

export const discountSchema = z.strictObject({
  /** 0 quita el descuento. */
  amountCop: pesos('el descuento'),
  reason: reason.nullish(),
});
export type DiscountInput = z.infer<typeof discountSchema>;

export const payPartSchema = z.strictObject({
  methodId: id,
  amountCop: pesos('el valor'),
  tipCop: pesos('la propina').default(0),
  /** Solo efectivo: con cuánto pagó el cliente (para calcular la devuelta). */
  tenderedCop: pesos('el efectivo recibido').nullish(),
  reference: z
    .string()
    .trim()
    .max(60, 'La referencia admite hasta 60 letras')
    .transform((v) => v || null)
    .nullish(),
});
export const paySchema = z.strictObject({
  payments: z
    .array(payPartSchema, { message: 'Agrega un pago' })
    .min(1, 'Agrega un pago')
    .max(10, 'Hasta 10 pagos a la vez'),
});
export type PayInput = z.infer<typeof paySchema>;

export const voidPaymentSchema = z.strictObject({
  reason,
  /** PIN de un administrador (si quien anula no es administrador). */
  pin: z
    .string()
    .regex(/^\d{4,6}$/, 'El PIN tiene de 4 a 6 números')
    .nullish(),
});
export type VoidPaymentInput = z.infer<typeof voidPaymentSchema>;

export const closeShiftSchema = z.strictObject({
  counts: z
    .array(
      z.strictObject({
        denominationCop: z.number().int().min(50).max(200_000),
        qty: z.number().int().min(0).max(100_000),
      }),
    )
    .max(20),
  notes: z
    .string()
    .trim()
    .max(300, 'La nota admite hasta 300 letras')
    .transform((v) => v || null)
    .nullish(),
});
export type CloseShiftInput = z.infer<typeof closeShiftSchema>;

export const approveSchema = z.strictObject({
  notes: z
    .string()
    .trim()
    .max(300, 'La nota admite hasta 300 letras')
    .transform((v) => v || null)
    .nullish(),
});
export type ApproveInput = z.infer<typeof approveSchema>;

export const pinSchema = z.strictObject({
  pin: z.string().regex(/^\d{4,6}$/, 'El PIN tiene de 4 a 6 números'),
});
export type PinInput = z.infer<typeof pinSchema>;

export const dispatchSchema = z.strictObject({
  riderName: z
    .string()
    .trim()
    .min(2, 'Escribe quién lo lleva')
    .max(40, 'El nombre admite hasta 40 letras'),
});
export type DispatchInput = z.infer<typeof dispatchSchema>;

export const phoneQuery = z.object({
  phone: z
    .string()
    .trim()
    .transform((v) => v.replace(/[\s().-]/g, ''))
    .pipe(z.string().regex(/^\+?\d{7,13}$/, 'Escribe un celular válido')),
});

// ---- Respuestas -------------------------------------------------------------------------------

export const shiftViewSchema = z
  .object({
    id,
    number: z.number().int(),
    status: z.enum(['OPEN', 'PENDIENTE_APROBACION', 'CLOSED']),
    openedAt: isoDate,
    openedBy: z.string(),
    openingFloatCop: z.number().int(),
    paymentsCount: z.number().int(),
  })
  .meta({
    id: 'CashShift',
    description: 'Turno de caja (sin lo esperado: cierre a ciegas).',
  });

export const currentShiftSchema = z
  .object({ shift: shiftViewSchema.nullable() })
  .meta({ id: 'CurrentShift' });

export const movementViewSchema = z
  .object({
    id,
    direction: z.enum(['IN', 'OUT']),
    amountCop: z.number().int(),
    reason: z.string(),
    source: z.string(),
    createdBy: z.string(),
    createdAt: isoDate,
  })
  .meta({ id: 'CashMovement' });
export const movementsSchema = z
  .object({ movements: z.array(movementViewSchema) })
  .meta({ id: 'CashMovements' });

export const paymentViewSchema = z
  .object({
    id,
    method: z.string(),
    isCash: z.boolean(),
    amountCop: z.number().int(),
    tipCop: z.number().int(),
    feeCop: z.number().int(),
    tenderedCop: z.number().int().nullable(),
    changeCop: z.number().int().nullable(),
    reference: z.string().nullable(),
    createdAt: isoDate,
    createdBy: z.string(),
    voidedAt: isoDate.nullable(),
    voidReason: z.string().nullable(),
  })
  .meta({ id: 'Payment' });
export const paymentsSchema = z
  .object({ payments: z.array(paymentViewSchema) })
  .meta({ id: 'Payments' });

export const closeResultSchema = z
  .object({
    status: z.enum(['PENDIENTE_APROBACION', 'CLOSED']),
    message: z.string(),
  })
  .meta({
    id: 'CloseResult',
    description: 'Cierre a ciegas: el cajero no ve lo esperado.',
  });

const byMethodSchema = z.object({
  method: z.string(),
  isCash: z.boolean(),
  count: z.number().int(),
  amountCop: z.number().int(),
  tipCop: z.number().int(),
  feeCop: z.number().int(),
});

export const shiftReportSchema = z
  .object({
    kind: z.enum(['X', 'Z']),
    shift: z.object({
      id,
      number: z.number().int(),
      status: z.enum(['OPEN', 'PENDIENTE_APROBACION', 'CLOSED']),
      openedAt: isoDate,
      openedBy: z.string(),
      closedAt: isoDate.nullable(),
      closedBy: z.string().nullable(),
      approvedBy: z.string().nullable(),
      closeNotes: z.string().nullable(),
      approvalNotes: z.string().nullable(),
    }),
    byMethod: z.array(byMethodSchema),
    ordersClosed: z.number().int(),
    salesCop: z.number().int(),
    discountsCop: z.number().int(),
    deliveryFeesCop: z.number().int(),
    tipsCop: z.number().int(),
    feesCop: z.number().int(),
    /** Impoconsumo incluido en las ventas (si está activo en Ajustes). */
    incCop: z.number().int(),
    voidedPayments: z.number().int(),
    movementsInCop: z.number().int(),
    movementsOutCop: z.number().int(),
    openingFloatCop: z.number().int(),
    expectedCashCop: z.number().int(),
    countedCashCop: z.number().int().nullable(),
    differenceCop: z.number().int().nullable(),
  })
  .meta({
    id: 'ShiftReport',
    description: 'Informe X (turno abierto) o Z (cerrado).',
  });

export const shiftListSchema = z
  .object({
    shifts: z.array(
      z.object({
        id,
        number: z.number().int(),
        status: z.enum(['OPEN', 'PENDIENTE_APROBACION', 'CLOSED']),
        openedAt: isoDate,
        openedBy: z.string(),
        closedAt: isoDate.nullable(),
        expectedCashCop: z.number().int().nullable(),
        countedCashCop: z.number().int().nullable(),
        differenceCop: z.number().int().nullable(),
      }),
    ),
  })
  .meta({ id: 'ShiftList' });

export const deliveryCustomerSchema = z
  .object({
    found: z.boolean(),
    name: z.string().nullable(),
    address: z.string().nullable(),
    reference: z.string().nullable(),
  })
  .meta({
    id: 'DeliveryCustomer',
    description: 'Autocompletar el domicilio por celular.',
  });

export const deliveriesSchema = z
  .object({
    deliveries: z.array(
      z.object({
        orderId: id,
        number: z.number().int(),
        status: z.enum(['OPEN', 'CLOSED', 'VOIDED']),
        customerName: z.string().nullable(),
        phone: z.string(),
        address: z.string(),
        reference: z.string().nullable(),
        deliveryStatus: z.enum(['PENDIENTE', 'EN_CAMINO', 'ENTREGADO']),
        riderName: z.string().nullable(),
        totalCop: z.number().int(),
        dueCop: z.number().int(),
        readyCount: z.number().int(),
        lineCount: z.number().int(),
        openedAt: isoDate,
        dispatchedAt: isoDate.nullable(),
        deliveredAt: isoDate.nullable(),
      }),
    ),
  })
  .meta({ id: 'Deliveries' });

export const okSchema = z.object({ ok: z.literal(true) }).meta({ id: 'Ok' });

export const cashMethodsSchema = z
  .object({
    methods: z.array(
      z.object({
        id,
        name: z.string(),
        isCash: z.boolean(),
        feeBp: z.number().int(),
      }),
    ),
  })
  .meta({
    id: 'CashMethods',
    description: 'Medios de pago activos para cobrar.',
  });
