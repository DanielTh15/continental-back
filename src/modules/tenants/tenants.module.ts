import { Module } from '@nestjs/common';
import { AuditModule } from '../../core/audit/audit.module';
import { ThemeController, ThemeService } from './theme.controller';

@Module({
  imports: [AuditModule],
  controllers: [ThemeController],
  providers: [ThemeService],
})
export class TenantsModule {}
