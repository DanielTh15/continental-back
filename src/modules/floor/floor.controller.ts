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
  type CreateTable,
  createTableSchema,
  type CreateTables,
  createTablesSchema,
  type CreateZone,
  createZoneSchema,
  type FloorReorder,
  floorLayoutSchema,
  type FloorLayout,
  floorReorderSchema,
  type UpdateTable,
  updateTableSchema,
  type UpdateZone,
  updateZoneSchema,
} from './floor.schemas';
import { FloorService } from './floor.service';
import { Responde } from '../../core/api/responde';
import {
  floorSchema,
  floorTableSchema,
  floorZoneSummarySchema,
  updatedSchema,
} from '../../core/api/contract';
import { z } from 'zod';

/** Salón (zonas y mesas): lo arma el administrador (en modo soporte, solo lectura). */
@Controller('floor')
@Can(AccessPolicy, 'tenantAdmin')
export class FloorController {
  constructor(private readonly floor: FloorService) {}

  @Get()
  @Responde(floorSchema)
  get() {
    return this.floor.get();
  }

  @Post('zones')
  @Responde(floorZoneSummarySchema, { status: 201 })
  createZone(@Body({ schema: createZoneSchema }) body: CreateZone) {
    return this.floor.createZone(body);
  }

  @Patch('zones/:id')
  @Responde(floorZoneSummarySchema)
  updateZone(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateZoneSchema }) body: UpdateZone,
  ) {
    return this.floor.updateZone(id, body);
  }

  @Post('tables')
  @Responde(floorTableSchema, { status: 201 })
  createTable(@Body({ schema: createTableSchema }) body: CreateTable) {
    return this.floor.createTable(body);
  }

  @Post('tables/bulk')
  @Responde(z.array(floorTableSchema), { status: 201 })
  createTables(@Body({ schema: createTablesSchema }) body: CreateTables) {
    return this.floor.createTables(body);
  }

  @Patch('tables/:id')
  @Responde(floorTableSchema)
  updateTable(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateTableSchema }) body: UpdateTable,
  ) {
    return this.floor.updateTable(id, body);
  }

  @Post('reorder')
  @Responde(updatedSchema)
  @HttpCode(200)
  reorder(@Body({ schema: floorReorderSchema }) body: FloorReorder) {
    return this.floor.reorder(body);
  }

  @Put('layout')
  @Responde(updatedSchema)
  layout(@Body({ schema: floorLayoutSchema }) body: FloorLayout) {
    return this.floor.layout(body);
  }

  /** Nuevo QR para la mesa: el anterior deja de funcionar. */
  @Post('tables/:id/rotate-qr')
  @HttpCode(200)
  @Responde(floorTableSchema)
  rotateQr(@Param('id', { schema: uuidParam }) id: string) {
    return this.floor.rotateQr(id);
  }
}
