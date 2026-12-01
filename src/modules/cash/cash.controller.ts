import {
  BadRequestException,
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
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { orderSchema } from '../../core/api/contract';
import { Responde } from '../../core/api/responde';
import { AuditModule } from '../../core/audit/audit.module';
import { AccessPolicy } from '../../core/auth/access.policy';
import { OrdersModule } from '../orders/orders.controller';
import {
  idempotencyKeySchema,
  type PaperOrder,
  paperOrderSchema,
} from '../orders/orders.schemas';
import { OrdersService } from '../orders/orders.service';
import { uuidParam } from '../platform/platform.schemas';
import { Avisa } from '../realtime/realtime';
import {
  type ApproveInput,
  approveSchema,
  cashMethodsSchema,
  type CloseShiftInput,
  closeResultSchema,
  closeShiftSchema,
  currentShiftSchema,
  deliveriesSchema,
  deliveryCustomerSchema,
  type DiscountInput,
  discountSchema,
  type DispatchInput,
  dispatchSchema,
  type MovementInput,
  movementSchema,
  movementsSchema,
  okSchema,
  type OpenShift,
  openShiftSchema,
  type PayInput,
  paymentsSchema,
  paySchema,
  phoneQuery,
  type PinInput,
  pinSchema,
  shiftListSchema,
  shiftReportSchema,
  type VoidPaymentInput,
  voidPaymentSchema,
} from './cash.schemas';
import { CashService } from './cash.service';

const payResultSchema = z
  .object({ changeCop: z.number().int(), order: orderSchema })
  .meta({
    id: 'PayResult',
    description: 'Pedido después de cobrar y la devuelta total.',
  });

/** Caja: turno, cobros, entradas y salidas, cierre a ciegas y domicilios (cajero o administrador). */
@Controller('cash')
@Can(AccessPolicy, 'cashier')
export class CashController {
  constructor(
    private readonly cash: CashService,
    private readonly orders: OrdersService,
  ) {}

  /** Contingencia: cargar una comanda escrita en papel (queda abierta para cobrarla). */
  @Post('paper-orders')
  @Avisa('pedidos', 'caja')
  @Responde(orderSchema, { status: 201 })
  paper(@Body({ schema: paperOrderSchema }) body: PaperOrder) {
    return this.orders.createPaper(body);
  }

  @Get('methods')
  @Responde(cashMethodsSchema)
  methods() {
    return this.cash.methods();
  }

  @Get('shift')
  @Responde(currentShiftSchema)
  current() {
    return this.cash.current();
  }

  @Post('shift/open')
  @Avisa('caja')
  @Responde(currentShiftSchema, { status: 201 })
  open(@Body({ schema: openShiftSchema }) body: OpenShift) {
    return this.cash.open(body);
  }

  @Post('shift/close')
  @HttpCode(200)
  @Avisa('caja')
  @Responde(closeResultSchema)
  close(@Body({ schema: closeShiftSchema }) body: CloseShiftInput) {
    return this.cash.close(body);
  }

  @Get('movements')
  @Responde(movementsSchema)
  movements() {
    return this.cash.movements();
  }

  @Post('movements')
  @Avisa('caja')
  @Responde(movementsSchema, { status: 201 })
  addMovement(@Body({ schema: movementSchema }) body: MovementInput) {
    return this.cash.addMovement(body);
  }

  @Post('orders/:id/discount')
  @HttpCode(200)
  @Avisa('pedidos', 'caja')
  @Responde(orderSchema)
  async discount(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: discountSchema }) body: DiscountInput,
  ) {
    await this.cash.discount(id, body);
    return this.orders.get(id);
  }

  /** Cobrar (uno o varios pagos). Cabecera Idempotency-Key: el mismo cobro no entra dos veces. */
  @Post('orders/:id/pay')
  @HttpCode(200)
  @Avisa('pedidos', 'caja')
  @Responde(payResultSchema)
  async pay(
    @Param('id', { schema: uuidParam }) id: string,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Body({ schema: paySchema }) body: PayInput,
  ) {
    const key = idempotencyKeySchema.safeParse(rawKey);
    if (!key.success)
      throw new BadRequestException({
        message: key.error.issues.map((i) => i.message),
      });
    const { changeCop } = await this.cash.pay(id, key.data, body);
    return { changeCop, order: await this.orders.get(id) };
  }

  @Get('orders/:id/payments')
  @Responde(paymentsSchema)
  payments(@Param('id', { schema: uuidParam }) id: string) {
    return this.cash.orderPayments(id);
  }

  /** Anular un pago: administrador, o el cajero con el PIN de un administrador. */
  @Post('payments/:id/void')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Avisa('pedidos', 'caja')
  @Responde(orderSchema)
  async voidPayment(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: voidPaymentSchema }) body: VoidPaymentInput,
  ) {
    const { orderId } = await this.cash.voidPayment(id, body);
    return this.orders.get(orderId);
  }

  // ---- Domicilios -------------------------------------------------------------------------------

  @Get('deliveries')
  @Responde(deliveriesSchema)
  deliveries() {
    return this.cash.deliveries();
  }

  @Get('deliveries/customer')
  @Responde(deliveryCustomerSchema)
  customer(@Query({ schema: phoneQuery }) q: z.infer<typeof phoneQuery>) {
    return this.cash.customerByPhone(q.phone);
  }

  @Post('deliveries/:id/dispatch')
  @HttpCode(200)
  @Avisa('pedidos', 'caja')
  @Responde(okSchema)
  dispatch(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: dispatchSchema }) body: DispatchInput,
  ) {
    return this.cash.dispatch(id, body);
  }

  @Post('deliveries/:id/delivered')
  @HttpCode(200)
  @Avisa('caja')
  @Responde(okSchema)
  delivered(@Param('id', { schema: uuidParam }) id: string) {
    return this.cash.delivered(id);
  }
}

/** Administración de la caja: turnos, aprobar descuadres, informes X/Z y el PIN. */
@Controller('cash-admin')
@Can(AccessPolicy, 'tenantAdmin')
export class CashAdminController {
  constructor(private readonly cash: CashService) {}

  @Get('shifts')
  @Responde(shiftListSchema)
  shifts() {
    return this.cash.shifts();
  }

  @Get('shifts/:id/report')
  @Responde(shiftReportSchema)
  report(@Param('id', { schema: uuidParam }) id: string) {
    return this.cash.report(id);
  }

  @Post('shifts/:id/approve')
  @HttpCode(200)
  @Avisa('caja')
  @Responde(okSchema)
  approve(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: approveSchema }) body: ApproveInput,
  ) {
    return this.cash.approve(id, body);
  }

  /** El administrador define su PIN de 4 a 6 números para autorizar en la caja. */
  @Put('pin')
  @Responde(okSchema)
  async pin(@Body({ schema: pinSchema }) body: PinInput) {
    await this.cash.setPin(body.pin);
    return { ok: true as const };
  }
}

@Module({
  imports: [OrdersModule, AuditModule],
  controllers: [CashController, CashAdminController],
  providers: [CashService],
  exports: [CashService],
})
export class CashModule {}
