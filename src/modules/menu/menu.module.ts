import { Module } from '@nestjs/common';
import { AuditModule } from '../../core/audit/audit.module';
import { MediaModule } from '../media/media';
import { MenuPhotoController } from './menu-photo.controller';
import { MenuController, MenuStockController } from './menu.controller';
import { MenuService } from './menu.service';

@Module({
  imports: [AuditModule, MediaModule],
  controllers: [MenuController, MenuStockController, MenuPhotoController],
  providers: [MenuService],
})
export class MenuModule {}
