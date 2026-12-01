import { Body, Controller, Get, Injectable, Module, Put } from '@nestjs/common';
import { AuthenticationContext } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { Responde } from '../../core/api/responde';
import { AccessPolicy } from '../../core/auth/access.policy';
import { tenantScopeOf } from '../../core/auth/principal';
import type { Database } from '../../core/db/database';
import { tenantSettings } from '../../core/db/schema';
import { inTenant, type Tx } from '../../core/db/tx';
import { BusinessError } from '../../core/errors/business-error';
import { Avisa } from '../realtime/realtime';

const minutes = (max: number) =>
  z
    .number({ message: 'Escribe los minutos' })
    .int('Solo minutos enteros')
    .min(1, 'Mínimo 1 minuto')
    .max(max, `Máximo ${max} minutos`);
const pesos = (max: number) =>
  z
    .number({ message: 'Escribe el valor' })
    .int('Solo pesos enteros')
    .min(0, 'No puede ser negativo')
    .max(max, 'El valor es demasiado alto');

/**
 * Ajustes del restaurante (Administración → Ajustes). Valores por defecto razonables mientras el
 * dueño decide (tolerancias de caja, propina, impoconsumo): todos se cambian aquí.
 */
export const settingsSchema = z
  .strictObject({
    // Cocina
    kdsDelayedMin: minutes(120),
    kdsLateMin: minutes(240),
    kdsBellEnabled: z.boolean(),
    kdsRecallMin: minutes(240),
    // Caja
    openingFloatMinCop: pesos(5_000_000),
    openingFloatMaxCop: pesos(5_000_000),
    cashWarnDiffCop: pesos(1_000_000),
    cashApprovalDiffCop: pesos(1_000_000),
    blockCloseWithOpenOrders: z.boolean(),
    // Propina voluntaria (máximo 10 %, Ley 1935 de 2018) e impoconsumo incluido en el precio
    tipEnabled: z.boolean(),
    tipSuggestedBp: z
      .number()
      .int()
      .min(0)
      .max(1000, 'La propina sugerida es máximo 10 %'),
    incEnabled: z.boolean(),
    incRateBp: z.number().int().min(0).max(10000),
    // Domicilios
    deliveryFeeDefaultCop: pesos(200_000),
    // Inventario: descontar al enviar a cocina o al pagar
    depleteOn: z.enum(['SEND_TO_KITCHEN', 'PAYMENT']),
  })
  .refine((s) => s.kdsLateMin > s.kdsDelayedMin, {
    message: '«Atrasada» debe ser después de «Se demora»',
    path: ['kdsLateMin'],
  })
  .refine((s) => s.openingFloatMaxCop >= s.openingFloatMinCop, {
    message: 'La base máxima debe ser mayor o igual a la mínima',
    path: ['openingFloatMaxCop'],
  })
  .refine((s) => s.cashApprovalDiffCop >= s.cashWarnDiffCop, {
    message:
      'La diferencia que pide aprobación debe ser mayor o igual al aviso',
    path: ['cashApprovalDiffCop'],
  })
  .meta({ id: 'Settings', description: 'Ajustes del restaurante.' });
export type Settings = z.infer<typeof settingsSchema>;

const columns = {
  kdsDelayedMin: tenantSettings.kdsDelayedMin,
  kdsLateMin: tenantSettings.kdsLateMin,
  kdsBellEnabled: tenantSettings.kdsBellEnabled,
  kdsRecallMin: tenantSettings.kdsRecallMin,
  openingFloatMinCop: tenantSettings.openingFloatMinCop,
  openingFloatMaxCop: tenantSettings.openingFloatMaxCop,
  cashWarnDiffCop: tenantSettings.cashWarnDiffCop,
  cashApprovalDiffCop: tenantSettings.cashApprovalDiffCop,
  blockCloseWithOpenOrders: tenantSettings.blockCloseWithOpenOrders,
  tipEnabled: tenantSettings.tipEnabled,
  tipSuggestedBp: tenantSettings.tipSuggestedBp,
  incEnabled: tenantSettings.incEnabled,
  incRateBp: tenantSettings.incRateBp,
  deliveryFeeDefaultCop: tenantSettings.deliveryFeeDefaultCop,
  depleteOn: tenantSettings.depleteOn,
};

/** Lee los ajustes dentro de una transacción ya abierta (la usan caja, cocina e inventario). */
export async function readSettings(
  tx: Tx,
  tenantId: string,
): Promise<Settings> {
  const [s] = await tx
    .select(columns)
    .from(tenantSettings)
    .where(eq(tenantSettings.tenantId, tenantId));
  if (!s)
    throw new BusinessError(
      'SIN_AJUSTES',
      'El restaurante no tiene ajustes. Pide ayuda al soporte.',
      409,
    );
  return s as Settings;
}

@Injectable()
export class SettingsService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly auth: AuthenticationContext,
  ) {}

  private run<T>(fn: (tx: Tx, tenantId: string) => Promise<T>) {
    const scope = tenantScopeOf(this.auth.requireUser());
    return inTenant(this.db, scope, (tx) => fn(tx, scope.tenantId));
  }

  get() {
    return this.run((tx, tenantId) => readSettings(tx, tenantId));
  }

  save(body: Settings) {
    return this.run(async (tx, tenantId) => {
      await tx
        .update(tenantSettings)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(tenantSettings.tenantId, tenantId));
      return readSettings(tx, tenantId);
    });
  }
}

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  /** Todo el personal los lee (la caja necesita la propina; la cocina, los colores). */
  @Get()
  @Can(AccessPolicy, 'tenantMember')
  @Responde(settingsSchema)
  get() {
    return this.settings.get();
  }

  @Put()
  @Can(AccessPolicy, 'tenantAdmin')
  @Avisa('ajustes')
  @Responde(settingsSchema)
  save(@Body({ schema: settingsSchema }) body: Settings) {
    return this.settings.save(body);
  }
}

@Module({
  controllers: [SettingsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
