import { Module } from '@nestjs/common';
import { AuditModule } from '../../core/audit/audit.module';
import {
  CartaThemeController,
  CartaThemeService,
} from './carta-theme.controller';
import { ThemeController, ThemeService } from './theme.controller';

@Module({
  imports: [AuditModule],
  controllers: [CartaThemeController, ThemeController],
  providers: [CartaThemeService, ThemeService],
})
export class TenantsModule {}
