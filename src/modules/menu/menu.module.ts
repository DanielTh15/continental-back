import { Module } from '@nestjs/common';
import { AuditModule } from '../../core/audit/audit.module';
import { MenuController, MenuStockController } from './menu.controller';
import { MenuService } from './menu.service';

@Module({
  imports: [AuditModule],
  controllers: [MenuController, MenuStockController],
  providers: [MenuService],
})
export class MenuModule {}
