import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { Can } from '@nestjs/authorization';
import { AccessPolicy } from '../../core/auth/access.policy';
import { uuidParam } from '../platform/platform.schemas';
import {
  type CreateStaff,
  createStaffSchema,
  type SetPermissions,
  setPermissionsSchema,
  type UpdateStaff,
  updateStaffSchema,
} from './staff.schemas';
import { StaffService } from './staff.service';
import { Responde } from '../../core/api/responde';
import {
  createdStaffSchema,
  permissionCatalogSchema,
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

  /** Qué permisos existen y cuáles trae cada rol. */
  @Get('permissions')
  @Responde(permissionCatalogSchema)
  catalog() {
    return this.staff.catalog();
  }

  @Put(':id/permissions')
  @Responde(staffMemberSchema)
  setPermissions(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: setPermissionsSchema }) body: SetPermissions,
  ) {
    return this.staff.setPermissions(id, body);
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
