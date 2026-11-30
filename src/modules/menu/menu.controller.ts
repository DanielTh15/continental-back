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
  type CreateCategory,
  createCategorySchema,
  type CreateGroup,
  createGroupSchema,
  type CreateModifier,
  createModifierSchema,
  type CreateProduct,
  createProductSchema,
  type CreateStation,
  createStationSchema,
  type CreateVariant,
  createVariantSchema,
  type Featured,
  featuredSchema,
  type Reorder,
  reorderSchema,
  type SoldOut,
  soldOutSchema,
  type UpdateCategory,
  updateCategorySchema,
  type UpdateGroup,
  updateGroupSchema,
  type UpdateModifier,
  updateModifierSchema,
  type UpdateProduct,
  updateProductSchema,
  type UpdateStation,
  updateStationSchema,
  type UpdateVariant,
  updateVariantSchema,
} from './menu.schemas';
import { MenuService } from './menu.service';

/** Carta del restaurante: la administra su administrador (en modo soporte, solo lectura). */
@Controller('menu')
@Can(AccessPolicy, 'tenantAdmin')
export class MenuController {
  constructor(private readonly menu: MenuService) {}

  @Get()
  get() {
    return this.menu.get();
  }

  @Post('stations')
  createStation(@Body({ schema: createStationSchema }) body: CreateStation) {
    return this.menu.createStation(body);
  }

  @Patch('stations/:id')
  updateStation(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateStationSchema }) body: UpdateStation,
  ) {
    return this.menu.updateStation(id, body);
  }

  @Post('categories')
  createCategory(@Body({ schema: createCategorySchema }) body: CreateCategory) {
    return this.menu.createCategory(body);
  }

  @Patch('categories/:id')
  updateCategory(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateCategorySchema }) body: UpdateCategory,
  ) {
    return this.menu.updateCategory(id, body);
  }

  @Post('products')
  createProduct(@Body({ schema: createProductSchema }) body: CreateProduct) {
    return this.menu.createProduct(body);
  }

  @Patch('products/:id')
  updateProduct(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateProductSchema }) body: UpdateProduct,
  ) {
    return this.menu.updateProduct(id, body);
  }

  @Post('products/:id/variants')
  createVariant(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: createVariantSchema }) body: CreateVariant,
  ) {
    return this.menu.createVariant(id, body);
  }

  @Patch('variants/:id')
  updateVariant(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateVariantSchema }) body: UpdateVariant,
  ) {
    return this.menu.updateVariant(id, body);
  }

  @Post('modifier-groups')
  createGroup(@Body({ schema: createGroupSchema }) body: CreateGroup) {
    return this.menu.createGroup(body);
  }

  @Patch('modifier-groups/:id')
  updateGroup(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateGroupSchema }) body: UpdateGroup,
  ) {
    return this.menu.updateGroup(id, body);
  }

  @Post('modifier-groups/:id/modifiers')
  createModifier(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: createModifierSchema }) body: CreateModifier,
  ) {
    return this.menu.createModifier(id, body);
  }

  @Patch('modifiers/:id')
  updateModifier(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateModifierSchema }) body: UpdateModifier,
  ) {
    return this.menu.updateModifier(id, body);
  }

  @Post('reorder')
  @HttpCode(200)
  reorder(@Body({ schema: reorderSchema }) body: Reorder) {
    return this.menu.reorder(body);
  }

  /** Platos destacados en la carta pública, en orden (hasta 5). Devuelve la lista guardada. */
  @Put('featured')
  async setFeatured(@Body({ schema: featuredSchema }) body: Featured) {
    return { productIds: await this.menu.setFeatured(body) };
  }
}

/**
 * "Agotado" (86) lo marcan también la cocina y la caja. Va en su propio controlador porque los
 * @Can de clase y de método se suman (AND): aquí solo rige 'kitchen'.
 */
@Controller('menu')
@Can(AccessPolicy, 'kitchen')
export class MenuStockController {
  constructor(private readonly menu: MenuService) {}

  @Put('products/:id/sold-out')
  setSoldOut(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: soldOutSchema }) body: SoldOut,
  ) {
    return this.menu.setSoldOut(id, body.soldOut);
  }
}
