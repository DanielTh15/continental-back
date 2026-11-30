import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Module,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, max, ne } from 'drizzle-orm';
import { z } from 'zod';
import { AuditModule } from '../../core/audit/audit.module';
import { AuditService } from '../../core/audit/audit.service';
import { AccessPolicy } from '../../core/auth/access.policy';
import { tenantScopeOf } from '../../core/auth/principal';
import { explainDuplicate, reorderRows } from '../../core/db/catalog-helpers';
import type { Database } from '../../core/db/database';
import { paymentMethods } from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { newId } from '../../core/ids';
import { uuidParam } from '../platform/platform.schemas';
import { Responde } from '../../core/api/responde';
import { paymentMethodSchema, updatedSchema } from '../../core/api/contract';

// ---- Entradas -----------------------------------------------------------------------------------

const name = z
  .string({ message: 'Escribe el nombre del medio de pago' })
  .trim()
  .min(1, 'Escribe el nombre del medio de pago')
  .max(40, 'El nombre admite hasta 40 letras');

/** Comisión en puntos básicos: 299 = 2,99 %. Hasta 50 %. */
const feeBp = z
  .number({ message: 'Escribe la comisión' })
  .int('La comisión va en puntos básicos (299 = 2,99 %)')
  .min(0, 'La comisión no puede ser negativa')
  .max(5000, 'La comisión no puede pasar de 50 %');

export const createMethodSchema = z.object({
  name,
  isCash: z.boolean().default(false),
  feeBp: feeBp.default(0),
});
export type CreateMethod = z.infer<typeof createMethodSchema>;

export const updateMethodSchema = z
  .object({
    name: name.optional(),
    feeBp: feeBp.optional(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (v) => Object.values(v).some((x) => x !== undefined),
    'No hay cambios para guardar',
  );
export type UpdateMethod = z.infer<typeof updateMethodSchema>;

export const reorderMethodsSchema = z.object({
  ids: z
    .array(z.string().uuid('Identificador inválido'))
    .min(1, 'La lista está vacía')
    .max(100, 'La lista es demasiado larga'),
});

/** Contrato: src/core/api/contract.ts. */
export type PaymentMethodView = z.infer<typeof paymentMethodSchema>;

// ---- Servicio --------------------------------------------------------------------------------

const DUPLICATE = {
  payment_methods_name_uq: 'Ya hay un medio de pago con ese nombre.',
};

/**
 * Medios de pago con su comisión (datáfono, Nequi Negocios…). El efectivo es el que cuenta la caja
 * al cerrar, así que siempre queda al menos uno activo. Los cambios de comisión se auditan.
 */
@Injectable()
export class PaymentMethodsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
    private readonly audit: AuditService,
  ) {}

  private async run<T>(
    fn: (tx: Tx, tenantId: string) => Promise<T>,
  ): Promise<T> {
    const scope = tenantScopeOf(this.auth.requireUser());
    try {
      return await inTenant(this.db, scope, (tx) => fn(tx, scope.tenantId));
    } catch (error) {
      throw explainDuplicate(error, DUPLICATE);
    }
  }

  list(): Promise<PaymentMethodView[]> {
    return this.run(async (tx, tenantId) => {
      const rows = await tx
        .select()
        .from(paymentMethods)
        .where(eq(paymentMethods.tenantId, tenantId));
      return rows
        .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'es'))
        .map(pick);
    });
  }

  create(input: CreateMethod): Promise<PaymentMethodView> {
    return this.run(async (tx, tenantId) => {
      const [{ top }] = (await tx
        .select({ top: max(paymentMethods.sort) })
        .from(paymentMethods)
        .where(eq(paymentMethods.tenantId, tenantId))) as [
        { top: number | null },
      ];
      const [row] = await tx
        .insert(paymentMethods)
        .values({
          id: newId(),
          tenantId,
          name: input.name,
          isCash: input.isCash,
          feeBp: input.feeBp,
          sort: top === null ? 0 : top + 1,
        })
        .returning();
      return pick(row!);
    });
  }

  update(id: string, input: UpdateMethod): Promise<PaymentMethodView> {
    return this.run(async (tx, tenantId) => {
      const [before] = await tx
        .select()
        .from(paymentMethods)
        .where(
          and(eq(paymentMethods.id, id), eq(paymentMethods.tenantId, tenantId)),
        )
        .for('update');
      if (!before)
        throw new BusinessError(
          'NO_ENCONTRADO',
          'No encontramos ese medio de pago.',
          404,
        );
      if (input.isActive === false && before.isActive && before.isCash) {
        const others = await tx
          .select({ id: paymentMethods.id })
          .from(paymentMethods)
          .where(
            and(
              eq(paymentMethods.tenantId, tenantId),
              eq(paymentMethods.isCash, true),
              eq(paymentMethods.isActive, true),
              ne(paymentMethods.id, id),
            ),
          );
        if (others.length === 0)
          throw new BusinessError(
            'ULTIMO_EFECTIVO',
            `${before.name} es el único medio en efectivo activo: la caja lo necesita para contar al cerrar.`,
            422,
          );
      }
      const [row] = await tx
        .update(paymentMethods)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.feeBp !== undefined ? { feeBp: input.feeBp } : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        })
        .where(eq(paymentMethods.id, id))
        .returning();
      if (input.feeBp !== undefined && input.feeBp !== before.feeBp)
        await this.audit.record(tx, {
          tenantId,
          action: 'COMISION_CAMBIADA',
          entity: 'payment_methods',
          entityId: id,
          before: { name: before.name, feeBp: before.feeBp },
          after: { feeBp: input.feeBp },
        });
      return pick(row!);
    });
  }

  reorder(ids: string[]) {
    return this.run((tx) => reorderRows(tx, 'payment_methods', ids));
  }
}

const pick = (r: typeof paymentMethods.$inferSelect): PaymentMethodView => ({
  id: r.id,
  name: r.name,
  isCash: r.isCash,
  feeBp: r.feeBp,
  sort: r.sort,
  isActive: r.isActive,
});

// ---- Rutas ----------------------------------------------------------------------------------------

@Controller('payment-methods')
@Can(AccessPolicy, 'tenantAdmin')
export class PaymentMethodsController {
  constructor(private readonly methods: PaymentMethodsService) {}

  @Get()
  @Responde(z.array(paymentMethodSchema))
  list() {
    return this.methods.list();
  }

  @Post()
  @Responde(paymentMethodSchema, { status: 201 })
  create(@Body({ schema: createMethodSchema }) body: CreateMethod) {
    return this.methods.create(body);
  }

  @Patch(':id')
  @Responde(paymentMethodSchema)
  update(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateMethodSchema }) body: UpdateMethod,
  ) {
    return this.methods.update(id, body);
  }

  @Post('reorder')
  @Responde(updatedSchema)
  @HttpCode(200)
  reorder(
    @Body({ schema: reorderMethodsSchema })
    body: z.infer<typeof reorderMethodsSchema>,
  ) {
    return this.methods.reorder(body.ids);
  }
}

@Module({
  imports: [AuditModule],
  controllers: [PaymentMethodsController],
  providers: [PaymentMethodsService],
})
export class PaymentMethodsModule {}
