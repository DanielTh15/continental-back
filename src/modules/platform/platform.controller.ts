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
import { AllowWriteInSupport } from '../../core/auth/access.decorators';
import { AccessPolicy } from '../../core/auth/access.policy';
import {
  type CreateTenant,
  createTenantSchema,
  type EnterSupport,
  enterSupportSchema,
  type NewAdmin,
  newAdminSchema,
  type SetTenantActive,
  setTenantActiveSchema,
  uuidParam,
} from './platform.schemas';
import { PlatformService } from './platform.service';
import { Responde } from '../../core/api/responde';
import {
  createdAdminSchema,
  createdTenantSchema,
  permissionCatalogSchema,
  staffMemberSchema,
  supportSessionSchema,
  tenantSummarySchema,
} from '../../core/api/contract';
import { z } from 'zod';
import {
  type SetPermissions,
  setPermissionsSchema,
} from '../users/staff.schemas';
import { permissionCatalog } from '../users/staff.service';

/** Solo el super administrador. No ve cocina, inventario ni ventas: para eso, modo soporte. */
@Controller('platform')
@Can(AccessPolicy, 'platform')
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @Get('tenants')
  @Responde(z.array(tenantSummarySchema))
  list() {
    return this.platform.listTenants();
  }

  @Post('tenants')
  @Responde(createdTenantSchema, { status: 201 })
  create(@Body({ schema: createTenantSchema }) body: CreateTenant) {
    return this.platform.createTenant(body);
  }

  @Patch('tenants/:id')
  @Responde(null, { status: 204 })
  @HttpCode(204)
  setActive(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: setTenantActiveSchema }) body: SetTenantActive,
  ) {
    return this.platform.setTenantActive(id, body);
  }

  @Post('tenants/:id/admins')
  @Responde(createdAdminSchema, { status: 201 })
  addAdmin(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: newAdminSchema }) body: NewAdmin,
  ) {
    return this.platform.addAdmin(id, body);
  }

  @Get('permissions')
  @Responde(permissionCatalogSchema)
  permissionCatalog() {
    return permissionCatalog();
  }

  @Get('tenants/:id/members')
  @Responde(z.array(staffMemberSchema))
  members(@Param('id', { schema: uuidParam }) id: string) {
    return this.platform.listMembers(id);
  }

  @Put('tenants/:id/members/:userId/permissions')
  @Responde(staffMemberSchema)
  setMemberPermissions(
    @Param('id', { schema: uuidParam }) id: string,
    @Param('userId', { schema: uuidParam }) userId: string,
    @Body({ schema: setPermissionsSchema }) body: SetPermissions,
  ) {
    return this.platform.setMemberPermissions(id, userId, body);
  }

  @Post('support')
  @Responde(supportSessionSchema)
  @HttpCode(200)
  enterSupport(@Body({ schema: enterSupportSchema }) body: EnterSupport) {
    return this.platform.enterSupport(body);
  }

  /** La única escritura permitida en modo soporte: salir de él. */
  @Post('support/leave')
  @Responde(null, { status: 204 })
  @HttpCode(204)
  @AllowWriteInSupport()
  leaveSupport() {
    return this.platform.leaveSupport();
  }
}
