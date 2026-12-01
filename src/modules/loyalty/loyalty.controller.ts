import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Module,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  customerMeSchema,
  customerSessionSchema,
  loyaltyCardSchema,
  loyaltyCodeViewSchema,
  loyaltyCustomersSchema,
  loyaltyMovementSchema,
  loyaltySettingsViewSchema,
  updatedSchema,
} from '../../core/api/contract';
import { Responde } from '../../core/api/responde';
import { AccessPolicy } from '../../core/auth/access.policy';
import { PublicMenuModule } from '../public-menu/public-menu';
import {
  type EarnInput,
  earnSchema,
  type LoginInput,
  loginSchema,
  loyaltyCodeSchema,
  type LoyaltySettingsInput,
  loyaltySettingsSchema,
  type RedeemInput,
  redeemSchema,
  type RegisterInput,
  registerSchema,
} from './loyalty.schemas';
import { LoyaltyService } from './loyalty.service';

const searchQuery = z.object({ q: z.string().max(60).optional() });

/** Puntos Continental desde la carta: registrarse, entrar, ver los puntos y mostrar el código. */
@Public()
@Controller('public/carta/:code/clientes')
export class CustomerController {
  constructor(private readonly loyalty: LoyaltyService) {}

  /** Si el restaurante tiene puntos y sus reglas (para mostrar el botón y explicar). */
  @Get('programa')
  @Responde(loyaltySettingsViewSchema)
  program(@Param('code') code: string) {
    return this.loyalty.program(code);
  }

  @Post('registro')
  @Responde(customerSessionSchema, { status: 201 })
  @Throttle({ default: { limit: 10, ttl: 15 * 60_000 } })
  register(
    @Param('code') code: string,
    @Body({ schema: registerSchema }) body: RegisterInput,
  ) {
    return this.loyalty.register(code, body);
  }

  /** Entrar con celular y PIN. Límite estricto por IP: un PIN de 4 dígitos no aguanta adivinanzas. */
  @Post('ingreso')
  @HttpCode(200)
  @Responde(customerSessionSchema)
  @Throttle({ default: { limit: 10, ttl: 15 * 60_000 } })
  login(
    @Param('code') code: string,
    @Body({ schema: loginSchema }) body: LoginInput,
  ) {
    return this.loyalty.login(code, body);
  }

  @Get('yo')
  @Responde(customerMeSchema)
  me(
    @Param('code') code: string,
    @Headers('x-cliente') token: string | undefined,
  ) {
    return this.loyalty.me(code, token);
  }

  @Post('yo/codigo')
  @HttpCode(200)
  @Responde(loyaltyCodeViewSchema)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  newCode(
    @Param('code') code: string,
    @Headers('x-cliente') token: string | undefined,
  ) {
    return this.loyalty.newCode(code, token);
  }

  @Post('salir')
  @HttpCode(200)
  @Responde(updatedSchema)
  logout(
    @Param('code') code: string,
    @Headers('x-cliente') token: string | undefined,
  ) {
    return this.loyalty.logout(code, token);
  }
}

/** La caja (o el administrador) lee el código del cliente para sumar o canjear puntos. */
@Controller('loyalty')
@Can(AccessPolicy, 'cashier')
export class LoyaltyController {
  constructor(private readonly loyalty: LoyaltyService) {}

  @Get('codes/:code')
  @Responde(loyaltyCardSchema)
  card(@Param('code', { schema: loyaltyCodeSchema }) code: string) {
    return this.loyalty.card(code);
  }

  @Post('earn')
  @HttpCode(200)
  @Responde(loyaltyMovementSchema)
  earn(@Body({ schema: earnSchema }) body: EarnInput) {
    return this.loyalty.earn(body);
  }

  @Post('redeem')
  @HttpCode(200)
  @Responde(loyaltyMovementSchema)
  redeem(@Body({ schema: redeemSchema }) body: RedeemInput) {
    return this.loyalty.redeem(body);
  }

  @Get('customers')
  @Responde(loyaltyCustomersSchema)
  customers(@Query({ schema: searchQuery }) q: z.infer<typeof searchQuery>) {
    return this.loyalty.customersList(q.q);
  }
}

/** Administración → Puntos Continental: encender y las reglas. */
@Controller('loyalty/settings')
@Can(AccessPolicy, 'tenantAdmin')
export class LoyaltySettingsController {
  constructor(private readonly loyalty: LoyaltyService) {}

  @Get()
  @Responde(loyaltySettingsViewSchema)
  get() {
    return this.loyalty.getSettings();
  }

  @Put()
  @Responde(loyaltySettingsViewSchema)
  save(@Body({ schema: loyaltySettingsSchema }) body: LoyaltySettingsInput) {
    return this.loyalty.saveSettings(body);
  }
}

@Module({
  imports: [PublicMenuModule],
  controllers: [
    CustomerController,
    LoyaltyController,
    LoyaltySettingsController,
  ],
  providers: [LoyaltyService],
})
export class LoyaltyModule {}
