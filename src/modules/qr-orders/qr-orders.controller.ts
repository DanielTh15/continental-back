import {
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import {
  deliveryInfoSchema,
  deliveryRequestPublicSchema,
  deliveryRequestsSchema,
  deliverySettingsViewSchema,
  orderSchema,
  qrOrderingSchema,
  qrRequestPublicSchema,
  qrRequestsSchema,
  qrSettingsViewSchema,
  qrTableSchema,
  updatedSchema,
} from '../../core/api/contract';
import { Responde } from '../../core/api/responde';
import { AccessPolicy } from '../../core/auth/access.policy';
import { OrdersModule } from '../orders/orders.controller';
import { uuidParam } from '../platform/platform.schemas';
import { PublicMenuModule } from '../public-menu/public-menu';
import {
  type DeliveryOrderInput,
  deliveryOrderSchema,
  type DeliverySettings,
  deliverySettingsSchema,
  mesaNumeroSchema,
  type QrOrderInput,
  qrOrderSchema,
  type QrSettings,
  qrSettingsSchema,
  type RejectInput,
  rejectSchema,
} from './qr-orders.schemas';
import { Avisa } from '../realtime/realtime';
import { QrOrdersService } from './qr-orders.service';

const tokenParam = z
  .string()
  .regex(/^[a-f0-9]{6,32}$/, 'Código de mesa inválido');

/** Carta del cliente (sin sesión): su mesa, enviar el pedido y ver cómo va. */
@Public()
@Controller('public/carta/:code')
export class QrPublicController {
  constructor(private readonly qr: QrOrdersService) {}

  /** QR único: ¿se puede pedir desde la carta? (la mesa la escribe el cliente). */
  @Get('pedir')
  @Responde(qrOrderingSchema)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  ordering(@Param('code') code: string) {
    return this.qr.ordering(code);
  }

  /** El número de mesa que escribió el cliente: «4» → «Mesa 4» (o un aviso si no existe). */
  @Get('mesas/:numero')
  @Responde(qrTableSchema)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  tableByNumber(
    @Param('code') code: string,
    @Param('numero', { schema: mesaNumeroSchema }) numero: string,
  ) {
    return this.qr.tableByNumber(code, numero);
  }

  @Get('mesa/:token')
  @Responde(qrTableSchema)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  table(
    @Param('code') code: string,
    @Param('token', { schema: tokenParam }) token: string,
  ) {
    return this.qr.table(code, token);
  }

  /**
   * Enviar el pedido: queda por aprobar hasta que un mesero lo revise. Límite holgado por IP (todo
   * el salón suele salir por el mismo WiFi); el tope real es `qrMaxPending` por restaurante.
   */
  @Post('pedidos')
  @Responde(qrRequestPublicSchema, { status: 201 })
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  submit(
    @Param('code') code: string,
    @Body({ schema: qrOrderSchema }) body: QrOrderInput,
  ) {
    return this.qr.submit(code, body);
  }

  /** Domicilios por link (experimental): si está encendido, WhatsApp, costos y barrios. */
  @Get('domicilios')
  @Responde(deliveryInfoSchema)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  deliveryInfo(@Param('code') code: string) {
    return this.qr.deliveryInfo(code);
  }

  /** El cliente envía su domicilio: queda por confirmar en la caja y él lo manda por WhatsApp. */
  @Post('domicilios')
  @Responde(deliveryRequestPublicSchema, { status: 201 })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  submitDelivery(
    @Param('code') code: string,
    @Body({ schema: deliveryOrderSchema }) body: DeliveryOrderInput,
  ) {
    return this.qr.submitDelivery(code, body);
  }

  @Get('pedidos/:id')
  @Responde(qrRequestPublicSchema)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  status(
    @Param('code') code: string,
    @Param('id', { schema: uuidParam }) id: string,
  ) {
    return this.qr.status(code, id);
  }
}

/** Pedidos de la carta por aprobar: el mesero (y la caja o el administrador) los atiende. */
@Controller('qr-requests')
@Can(AccessPolicy, 'waiter')
export class QrRequestsController {
  constructor(private readonly qr: QrOrdersService) {}

  @Get()
  @Responde(qrRequestsSchema)
  pending() {
    return this.qr.pending();
  }

  /** Domicilios por link por confirmar (la caja los ve en «Domicilios»). */
  @Get('domicilios')
  @Responde(deliveryRequestsSchema)
  deliveries() {
    return this.qr.deliveryPending();
  }

  /** Aprobar: pasa a cocina como pedido (o se suma al pedido abierto de la mesa). */
  @Avisa('qr', 'pedidos')
  @Post(':id/approve')
  @HttpCode(200)
  @Responde(orderSchema)
  approve(@Param('id', { schema: uuidParam }) id: string) {
    return this.qr.approve(id);
  }

  @Avisa('qr')
  @Post(':id/reject')
  @HttpCode(200)
  @Responde(updatedSchema)
  reject(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: rejectSchema }) body: RejectInput,
  ) {
    return this.qr.reject(id, body);
  }
}

/** Administración → Pedidos desde la carta: encender, minutos para vencer y máximo por atender. */
@Controller('qr/settings')
@Can(AccessPolicy, 'tenantAdmin')
export class QrSettingsController {
  constructor(private readonly qr: QrOrdersService) {}

  @Get()
  @Responde(qrSettingsViewSchema)
  get() {
    return this.qr.getSettings();
  }

  @Put()
  @Responde(qrSettingsViewSchema)
  save(@Body({ schema: qrSettingsSchema }) body: QrSettings) {
    return this.qr.saveSettings(body);
  }
}

/** Administración → Domicilios por link (experimental). */
@Controller('delivery/settings')
@Can(AccessPolicy, 'tenantAdmin')
export class DeliverySettingsController {
  constructor(private readonly qr: QrOrdersService) {}

  @Get()
  @Responde(deliverySettingsViewSchema)
  get() {
    return this.qr.getDeliverySettings();
  }

  @Put()
  @Avisa('ajustes')
  @Responde(deliverySettingsViewSchema)
  save(@Body({ schema: deliverySettingsSchema }) body: DeliverySettings) {
    return this.qr.saveDeliverySettings(body);
  }
}

@Module({
  imports: [OrdersModule, PublicMenuModule],
  controllers: [
    QrPublicController,
    QrRequestsController,
    QrSettingsController,
    DeliverySettingsController,
  ],
  providers: [QrOrdersService],
})
export class QrOrdersModule {}
