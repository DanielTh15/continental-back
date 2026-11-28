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

/** Solo el super administrador. No ve cocina, inventario ni ventas: para eso, modo soporte. */
@Controller('platform')
@Can(AccessPolicy, 'platform')
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @Get('tenants')
  list() {
    return this.platform.listTenants();
  }

  @Post('tenants')
  create(@Body({ schema: createTenantSchema }) body: CreateTenant) {
    return this.platform.createTenant(body);
  }

  @Patch('tenants/:id')
  @HttpCode(204)
  setActive(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: setTenantActiveSchema }) body: SetTenantActive,
  ) {
    return this.platform.setTenantActive(id, body);
  }

  @Post('tenants/:id/admins')
  addAdmin(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: newAdminSchema }) body: NewAdmin,
  ) {
    return this.platform.addAdmin(id, body);
  }

  @Post('support')
  @HttpCode(200)
  enterSupport(@Body({ schema: enterSupportSchema }) body: EnterSupport) {
    return this.platform.enterSupport(body);
  }

  /** La única escritura permitida en modo soporte: salir de él. */
  @Post('support/leave')
  @HttpCode(204)
  @AllowWriteInSupport()
  leaveSupport() {
    return this.platform.leaveSupport();
  }
}
