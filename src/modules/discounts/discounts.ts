import {
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { AuthenticationContext, Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Throttle } from '@nestjs/throttler';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { Responde } from '../../core/api/responde';
import { AccessPolicy } from '../../core/auth/access.policy';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import { discountCodes } from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import { uuidParam } from '../platform/platform.schemas';
import {
  PublicMenuModule,
  PublicMenuService,
} from '../public-menu/public-menu';

/*
 * Códigos de descuento (experimental). El administrador (o el superadministrador en modo
 * soporte) crea un código con porcentaje y cupos. El cliente lo escribe al pedir desde la carta;
 * cada pedido que lo usa gasta un cupo, y sin cupos el código ya no sirve.
 */

/** «christian 10» → «CHRISTIAN10»: mayúsculas, sin espacios ni tildes. */
export const codeSchema = z
  .string({ message: 'Escribe el código' })
  .trim()
  .transform((v) =>
    v.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '').toUpperCase(),
  )
  .pipe(
    z
      .string()
      .regex(
        /^[A-Z0-9][A-Z0-9_-]{2,23}$/,
        'El código lleva de 3 a 24 letras o números, sin espacios',
      ),
  );

export const discountCodeInputSchema = z.strictObject({
  code: codeSchema,
  percent: z
    .number({ message: 'Escribe el porcentaje' })
    .int('Solo números enteros')
    .min(1, 'Mínimo 1 %')
    .max(100, 'Máximo 100 %'),
  maxUses: z
    .number({ message: 'Escribe cuántos cupos tiene' })
    .int('Solo números enteros')
    .min(1, 'Mínimo 1 cupo')
    .max(100_000, 'Máximo 100.000 cupos'),
});
export type DiscountCodeInput = z.infer<typeof discountCodeInputSchema>;

export const discountCodeUpdateSchema = z.strictObject({
  isActive: z.boolean(),
  /** Para dar más cupos a un código que se agotó. */
  maxUses: discountCodeInputSchema.shape.maxUses.optional(),
});
export type DiscountCodeUpdate = z.infer<typeof discountCodeUpdateSchema>;

export const discountCodeViewSchema = z
  .strictObject({
    id: z.string(),
    code: z.string(),
    percent: z.number().int(),
    maxUses: z.number().int(),
    usedCount: z.number().int(),
    isActive: z.boolean(),
    /** ACTIVO, AGOTADO (sin cupos) o APAGADO (lo apagó el administrador). */
    state: z.enum(['ACTIVO', 'AGOTADO', 'APAGADO']),
    createdAt: z.string(),
  })
  .meta({ id: 'DiscountCode' });

export const discountCodeListSchema = z
  .strictObject({ codes: z.array(discountCodeViewSchema) })
  .meta({ id: 'DiscountCodes' });

/** Lo que ve el cliente al escribir un código que sirve. */
export const discountCheckSchema = z
  .strictObject({ code: z.string(), percent: z.number().int() })
  .meta({ id: 'DiscountCheck' });

type DiscountCodeView = z.infer<typeof discountCodeViewSchema>;

const NOT_VALID = 'Ese código no existe o ya se agotó.';

const notValid = () => new BusinessError('CODIGO_NO_VALIDO', NOT_VALID, 422);

/** Lo que gasta un pedido al usar un código. */
export interface TakenDiscount {
  id: string;
  code: string;
  percent: number;
  amountCop: number;
}

/** Descuento en pesos sobre los platos (redondeado al peso). */
export const discountAmount = (subtotalCop: number, percent: number) =>
  Math.min(subtotalCop, Math.round((subtotalCop * percent) / 100));

/**
 * Gasta un cupo del código en la misma transacción del pedido. La condición `used < max` va en el
 * mismo UPDATE: dos clientes con el último cupo no lo gastan los dos.
 */
export async function takeDiscount(
  tx: Tx,
  rawCode: string,
  subtotalCop: number,
): Promise<TakenDiscount> {
  const parsed = codeSchema.safeParse(rawCode);
  if (!parsed.success) throw notValid();
  const [row] = await tx
    .update(discountCodes)
    .set({ usedCount: sql`${discountCodes.usedCount} + 1` })
    .where(
      and(
        eq(discountCodes.code, parsed.data),
        eq(discountCodes.isActive, true),
        lt(discountCodes.usedCount, discountCodes.maxUses),
      ),
    )
    .returning({
      id: discountCodes.id,
      code: discountCodes.code,
      percent: discountCodes.percent,
    });
  if (!row) throw notValid();
  return { ...row, amountCop: discountAmount(subtotalCop, row.percent) };
}

/** Devuelve el cupo (pedido rechazado). */
export async function releaseDiscount(tx: Tx, id: string): Promise<void> {
  await tx
    .update(discountCodes)
    .set({
      usedCount: sql`greatest(${discountCodes.usedCount} - 1, 0)`,
    })
    .where(eq(discountCodes.id, id));
}

@Injectable()
export class DiscountsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly carta: PublicMenuService,
  ) {}

  /** El cliente revisa un código antes de enviar el pedido (no gasta cupo). */
  async check(
    code: string,
    raw: string,
  ): Promise<{ code: string; percent: number }> {
    const parsed = codeSchema.safeParse(raw);
    if (!parsed.success) throw notValid();
    const tenantId = await this.carta.tenantOf(code);
    return inTenant(this.db, { tenantId }, async (tx) => {
      const [row] = await tx
        .select({ code: discountCodes.code, percent: discountCodes.percent })
        .from(discountCodes)
        .where(
          and(
            eq(discountCodes.code, parsed.data),
            eq(discountCodes.isActive, true),
            lt(discountCodes.usedCount, discountCodes.maxUses),
          ),
        );
      if (!row) throw notValid();
      return row;
    });
  }

  list(): Promise<{ codes: DiscountCodeView[] }> {
    return this.run(async (tx) => {
      const rows = await tx
        .select()
        .from(discountCodes)
        .orderBy(desc(discountCodes.createdAt));
      return { codes: rows.map(toView) };
    });
  }

  create(body: DiscountCodeInput): Promise<DiscountCodeView> {
    return this.run(async (tx, userId, tenantId) => {
      const [dup] = await tx
        .select({ id: discountCodes.id })
        .from(discountCodes)
        .where(eq(discountCodes.code, body.code));
      if (dup)
        throw new BusinessError(
          'CODIGO_REPETIDO',
          `Ya existe el código ${body.code}. Usa otro nombre o dale más cupos al que ya existe.`,
          409,
          { fieldErrors: { code: 'Ese código ya existe' } },
        );
      const [row] = await tx
        .insert(discountCodes)
        .values({
          id: newId(),
          tenantId,
          code: body.code,
          percent: body.percent,
          maxUses: body.maxUses,
          createdBy: userId,
        })
        .returning();
      return toView(row!);
    });
  }

  update(id: string, body: DiscountCodeUpdate): Promise<DiscountCodeView> {
    return this.run(async (tx) => {
      const [cur] = await tx
        .select()
        .from(discountCodes)
        .where(eq(discountCodes.id, id));
      if (!cur)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese código.',
          404,
        );
      const maxUses = body.maxUses ?? cur.maxUses;
      if (maxUses < cur.usedCount)
        throw new BusinessError(
          'CUPOS_INSUFICIENTES',
          `Ya se usaron ${cur.usedCount} cupos: no puede tener menos.`,
          422,
          { fieldErrors: { maxUses: `Mínimo ${cur.usedCount}` } },
        );
      const [row] = await tx
        .update(discountCodes)
        .set({ isActive: body.isActive, maxUses })
        .where(eq(discountCodes.id, id))
        .returning();
      return toView(row!);
    });
  }

  private run<T>(
    fn: (tx: Tx, userId: string, tenantId: string) => Promise<T>,
  ): Promise<T> {
    const user = this.auth.requireUser();
    const scope = tenantScopeOf(user);
    return inTenant(this.db, scope, (tx) => fn(tx, user.id, scope.tenantId));
  }
}

function toView(r: typeof discountCodes.$inferSelect): DiscountCodeView {
  return {
    id: r.id,
    code: r.code,
    percent: r.percent,
    maxUses: r.maxUses,
    usedCount: r.usedCount,
    isActive: r.isActive,
    state: !r.isActive
      ? 'APAGADO'
      : r.usedCount >= r.maxUses
        ? 'AGOTADO'
        : 'ACTIVO',
    createdAt: r.createdAt.toISOString(),
  };
}

/** La carta revisa el código que escribe el cliente. */
@Public()
@Controller('public/carta/:code/descuentos')
export class DiscountsPublicController {
  constructor(private readonly svc: DiscountsService) {}

  @Get(':codigo')
  @Responde(discountCheckSchema)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  check(@Param('code') code: string, @Param('codigo') codigo: string) {
    return this.svc.check(code, codigo);
  }
}

/** Administración → Códigos de descuento (admin, o el superadministrador en modo soporte). */
@Controller('discount-codes')
@Can(AccessPolicy, 'tenantAdmin')
export class DiscountsController {
  constructor(private readonly svc: DiscountsService) {}

  @Get()
  @Responde(discountCodeListSchema)
  list() {
    return this.svc.list();
  }

  @Post()
  @Responde(discountCodeViewSchema, { status: 201 })
  create(@Body({ schema: discountCodeInputSchema }) body: DiscountCodeInput) {
    return this.svc.create(body);
  }

  @Put(':id')
  @Responde(discountCodeViewSchema)
  update(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: discountCodeUpdateSchema }) body: DiscountCodeUpdate,
  ) {
    return this.svc.update(id, body);
  }
}

@Module({
  imports: [PublicMenuModule],
  controllers: [DiscountsPublicController, DiscountsController],
  providers: [DiscountsService],
})
export class DiscountsModule {}
