import {
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DrizzleModule, InjectDrizzle } from '@nestjs/drizzle';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Env } from '../config/env';
import { createPool, type Database } from './database';
import { assertSafeDbRole } from './role-check';

/** Al arrancar, comprueba que el rol de la API no salte RLS; si lo salta, la API no arranca. */
@Injectable()
export class DbSafetyCheck implements OnApplicationBootstrap {
  private readonly logger = new Logger('Database');

  constructor(@InjectDrizzle() private readonly db: Database) {}

  async onApplicationBootstrap() {
    const report = await assertSafeDbRole(this.db.$client);
    this.logger.log(`Conectado como "${report.role}" (RLS aplica)`);
  }
}

@Module({
  imports: [
    DrizzleModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        db: drizzle({
          client: createPool(config.get('DATABASE_URL', { infer: true })),
        }),
      }),
    }),
  ],
  providers: [DbSafetyCheck],
})
export class DbModule {}
