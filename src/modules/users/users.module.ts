import { Module } from '@nestjs/common';
import { AuditModule } from '../../core/audit/audit.module';
import { StaffController } from './staff.controller';
import { StaffService } from './staff.service';

@Module({
  imports: [AuditModule],
  controllers: [StaffController],
  providers: [StaffService],
})
export class UsersModule {}
