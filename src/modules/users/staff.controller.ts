import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { AccessPolicy } from '../../core/auth/access.policy';
import { uuidParam } from '../platform/platform.schemas';
import {
  type CreateStaff,
  createStaffSchema,
  type UpdateStaff,
  updateStaffSchema,
} from './staff.schemas';
import { StaffService } from './staff.service';
import { Responde } from '../../core/api/responde';
import {
  createdStaffSchema,
  staffMemberSchema,
  temporaryPasswordSchema,
} from '../../core/api/contract';
import { z } from 'zod';

/** Personal del restaurante: lo gestiona su administrador (en modo soporte, solo lectura). */
@Controller('staff')
@Can(AccessPolicy, 'tenantAdmin')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  @Responde(z.array(staffMemberSchema))
  list() {
    return this.staff.list();
  }

  @Post()
  @Responde(createdStaffSchema, { status: 201 })
  create(@Body({ schema: createStaffSchema }) body: CreateStaff) {
    return this.staff.create(body);
  }

  @Patch(':id')
  @Responde(staffMemberSchema)
  update(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateStaffSchema }) body: UpdateStaff,
  ) {
    return this.staff.update(id, body);
  }

  @Post(':id/reset-password')
  @Responde(temporaryPasswordSchema)
  @HttpCode(200)
  resetPassword(@Param('id', { schema: uuidParam }) id: string) {
    return this.staff.resetPassword(id);
  }
}
