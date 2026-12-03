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
  Query,
} from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { z } from 'zod';
import { AccessPolicy } from '../../core/auth/access.policy';
import { Responde } from '../../core/api/responde';
import {
  kitchenBoardSchema,
  openOrdersSchema,
  orderSchema,
  updatedSchema,
} from '../../core/api/contract';
import { uuidParam } from '../platform/platform.schemas';
import {
  type AddLines,
  addLinesSchema,
  type CreateOrder,
  createOrderSchema,
  idempotencyKeySchema,
  type KitchenStatus,
  kitchenStatusSchema,
  type Reassign,
  reassignSchema,
  type SetTables,
  setTablesSchema,
  type VoidInput,
  voidSchema,
} from './orders.schemas';
import { OrdersService } from './orders.service';
import { Avisa } from '../realtime/realtime';

const stationQuery = z.object({ station: uuidParam.optional() });

/** La cabecera Idempotency-Key validada (400 con el mensaje en español si falta o no es un uuid). */
function idempotencyKey(raw: string | undefined): string {
  const r = idempotencyKeySchema.safeParse(raw);
  if (!r.success)
    throw new BadRequestException({
      message: r.error.issues.map((i) => i.message),
    });
  return r.data;
}

/** Pedidos: el mesero los toma; la caja y el administrador también. */
/** Ver pedidos: mesero y caja. Tomar y cambiar pedidos: permiso «Mesas y pedidos». */
@Controller('orders')
@Can(AccessPolicy, 'ordersView')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get('open')
  @Responde(openOrdersSchema)
  open() {
    return this.orders.listOpen();
  }

  /** Crear un pedido. Cabecera Idempotency-Key (uuid): repetir el envío devuelve el mismo pedido. */
  @Avisa('pedidos')
  @Can(AccessPolicy, 'waiter')
  @Post()
  @Responde(orderSchema, { status: 201 })
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body({ schema: createOrderSchema }) body: CreateOrder,
  ) {
    return this.orders.create(idempotencyKey(key), body);
  }

  @Get(':id')
  @Responde(orderSchema)
  get(@Param('id', { schema: uuidParam }) id: string) {
    return this.orders.get(id);
  }

  /** Agregar platos (un envío nuevo a cocina), también con Idempotency-Key. */
  @Avisa('pedidos')
  @Can(AccessPolicy, 'waiter')
  @Post(':id/lines')
  @Responde(orderSchema, { status: 201 })
  addLines(
    @Param('id', { schema: uuidParam }) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body({ schema: addLinesSchema }) body: AddLines,
  ) {
    return this.orders.addLines(id, idempotencyKey(key), body);
  }

  @Avisa('pedidos')
  @Can(AccessPolicy, 'waiter')
  @Post(':id/request-bill')
  @HttpCode(200)
  @Responde(orderSchema)
  requestBill(@Param('id', { schema: uuidParam }) id: string) {
    return this.orders.requestBill(id);
  }

  @Avisa('pedidos')
  @Can(AccessPolicy, 'waiter')
  @Post(':id/lines/:lineId/void')
  @HttpCode(200)
  @Responde(orderSchema)
  voidLine(
    @Param('id', { schema: uuidParam }) id: string,
    @Param('lineId', { schema: uuidParam }) lineId: string,
    @Body({ schema: voidSchema }) body: VoidInput,
  ) {
    return this.orders.voidLine(id, lineId, body);
  }

  /** "Salió": el plato llegó a la mesa. */
  @Avisa('pedidos')
  @Can(AccessPolicy, 'waiter')
  @Post(':id/lines/:lineId/deliver')
  @HttpCode(200)
  @Responde(orderSchema)
  deliver(
    @Param('id', { schema: uuidParam }) id: string,
    @Param('lineId', { schema: uuidParam }) lineId: string,
  ) {
    return this.orders.deliver(id, lineId);
  }

  /** Mover el pedido a otra mesa (una) o unir mesas (varias). */
  @Avisa('pedidos')
  @Can(AccessPolicy, 'waiter')
  @Post(':id/tables')
  @HttpCode(200)
  @Responde(orderSchema)
  setTables(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: setTablesSchema }) body: SetTables,
  ) {
    return this.orders.setTables(id, body);
  }

  /** Pasar el pedido a otro mesero: caja o administración. */
  @Avisa('pedidos')
  @Post(':id/waiter')
  @HttpCode(200)
  @Can(AccessPolicy, 'cashier')
  @Responde(orderSchema)
  reassign(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: reassignSchema }) body: Reassign,
  ) {
    return this.orders.reassign(id, body);
  }

  /** Anular el pedido completo: solo caja o administración. */
  @Avisa('pedidos')
  @Post(':id/void')
  @HttpCode(200)
  @Can(AccessPolicy, 'cashier')
  @Responde(orderSchema)
  voidOrder(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: voidSchema }) body: VoidInput,
  ) {
    return this.orders.voidOrder(id, body);
  }
}

/** Pantalla de cocina: comandas abiertas por estación, sin precios. */
@Controller('kitchen')
@Can(AccessPolicy, 'kitchen')
export class KitchenController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @Responde(kitchenBoardSchema)
  board(@Query({ schema: stationQuery }) q: z.infer<typeof stationQuery>) {
    return this.orders.kitchenBoard(q.station);
  }

  @Avisa('pedidos')
  @Post('lines/:lineId/status')
  @HttpCode(200)
  @Responde(updatedSchema)
  status(
    @Param('lineId', { schema: uuidParam }) lineId: string,
    @Body({ schema: kitchenStatusSchema }) body: KitchenStatus,
  ) {
    return this.orders.setKitchenStatus(lineId, body);
  }
}

@Module({
  controllers: [OrdersController, KitchenController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
