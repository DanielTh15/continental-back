import { Public } from '@nestjs/authentication';
import { SkipThrottle } from '@nestjs/throttler';
import { Controller, Get, Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorService,
} from '@nestjs/terminus';
import { sql } from 'drizzle-orm';
import type { Database } from '../core/db/database';
import { Responde } from '../core/api/responde';
import { liveSchema, readySchema } from '../core/api/contract';

@Injectable()
export class DatabaseHealthIndicator {
  constructor(
    private readonly indicators: HealthIndicatorService,
    @InjectDrizzle() private readonly db: Database,
  ) {}

  isHealthy(key: string) {
    return this.indicators
      .check(key)
      .attempt(async () => {
        await this.db.execute(sql`select 1`);
      })
      .withTimeout('2s');
  }
}

/** Público y sin límite de peticiones: lo consultan los monitores y la página de estado. */
@Public()
@SkipThrottle()
@Controller()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly database: DatabaseHealthIndicator,
  ) {}

  /** Vida: el proceso responde. No toca la base. */
  @Get('health')
  @Responde(liveSchema)
  live() {
    return { status: 'ok' };
  }

  /** Listo para atender: la base responde (503 si no). */
  @Get('ready')
  @Responde(readySchema)
  @HealthCheck()
  ready() {
    return this.health.check([() => this.database.isHealthy('database')]);
  }
}
