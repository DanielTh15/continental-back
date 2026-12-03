import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
  StandardSchemaValidationPipe,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { AccessModule } from './core/auth/access.module';
import { type Env, validateEnv } from './core/config/env';
import { RequestIdMiddleware } from './core/context/request-id.middleware';
import { DbModule } from './core/db/db.module';
import { AllExceptionsFilter } from './core/errors/all-exceptions.filter';
import { RateLimitModule } from './core/rate-limit/rate-limit.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { PlatformModule } from './modules/platform/platform.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { BootstrapModule } from './modules/bootstrap/bootstrap';
import { FloorModule } from './modules/floor/floor.module';
import { MenuModule } from './modules/menu/menu.module';
import { PaymentMethodsModule } from './modules/payment-methods/payment-methods';
import { PublicMenuModule } from './modules/public-menu/public-menu';
import { UsersModule } from './modules/users/users.module';
import { OrdersModule } from './modules/orders/orders.controller';
import { QrOrdersModule } from './modules/qr-orders/qr-orders.controller';
import { ReservationsModule } from './modules/reservations/reservations';
import { DiscountsModule } from './modules/discounts/discounts';
import { RealtimeModule } from './modules/realtime/realtime';
import { SettingsModule } from './modules/settings/settings';
import { CashModule } from './modules/cash/cash.controller';
import { InventoryModule } from './modules/inventory/inventory';
import { BackofficeModule } from './modules/backoffice/backoffice';
import { LoyaltyModule } from './modules/loyalty/loyalty.controller';
import { ContingencyModule } from './modules/contingency/contingency';

@Module({
  imports: [
    // Las variables llegan por `--env-file .env` (scripts de npm) o del entorno; aquí solo se validan.
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      validate: validateEnv,
    }),
    DbModule,
    RealtimeModule,
    // Orden de los guards globales: autenticación → permisos por rol → reglas de acceso → límites.
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        accessToken: {
          key: config.get('JWT_SECRET', { infer: true }),
          ttl: '15m',
        },
        // Una jornada larga (14 h) por inicio de sesión; cada renovación rota el token.
        refreshToken: { ttl: '14h', absoluteTtl: '14h' },
      }),
    }),
    AuthModule,
    AuthorizationModule.forRoot(),
    AccessModule,
    RateLimitModule,
    HealthModule,
    PlatformModule,
    UsersModule,
    TenantsModule,
    MenuModule,
    FloorModule,
    PaymentMethodsModule,
    BootstrapModule,
    PublicMenuModule,
    OrdersModule,
    QrOrdersModule,
    ReservationsModule,
    DiscountsModule,
    LoyaltyModule,
    ContingencyModule,
    SettingsModule,
    CashModule,
    InventoryModule,
    BackofficeModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    // Valida todo @Body({ schema }) / @Param(..., { schema }) con zod; 400 con el detalle en español.
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestIdMiddleware).forRoutes('*path');
  }
}
