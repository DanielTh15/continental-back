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
import { Responde } from '../../core/api/responde';
import {
  featuredListSchema,
  menuAdminSchema,
  menuCategorySummarySchema,
  menuGroupSchema,
  menuProductSchema,
  menuStationSchema,
  updatedSchema,
} from '../../core/api/contract';

/** Carta del restaurante: la administra su administrador (en modo soporte, solo lectura). */
@Controller('menu')
@Can(AccessPolicy, 'tenantAdmin')
export class MenuController {
  constructor(private readonly menu: MenuService) {}

  @Get()
  @Responde(menuAdminSchema)
  get() {
    return this.menu.get();
  }

  @Post('stations')
  @Responde(menuStationSchema, { status: 201 })
  createStation(@Body({ schema: createStationSchema }) body: CreateStation) {
    return this.menu.createStation(body);
  }

  @Patch('stations/:id')
  @Responde(menuStationSchema)
  updateStation(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateStationSchema }) body: UpdateStation,
  ) {
    return this.menu.updateStation(id, body);
  }

  @Post('categories')
  @Responde(menuCategorySummarySchema, { status: 201 })
  createCategory(@Body({ schema: createCategorySchema }) body: CreateCategory) {
    return this.menu.createCategory(body);
  }

  @Patch('categories/:id')
  @Responde(menuCategorySummarySchema)
  updateCategory(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateCategorySchema }) body: UpdateCategory,
  ) {
    return this.menu.updateCategory(id, body);
  }

  @Post('products')
  @Responde(menuProductSchema, { status: 201 })
  createProduct(@Body({ schema: createProductSchema }) body: CreateProduct) {
    return this.menu.createProduct(body);
  }

  @Patch('products/:id')
  @Responde(menuProductSchema)
  updateProduct(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateProductSchema }) body: UpdateProduct,
  ) {
    return this.menu.updateProduct(id, body);
  }

  @Post('products/:id/variants')
  @Responde(menuProductSchema, { status: 201 })
  createVariant(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: createVariantSchema }) body: CreateVariant,
  ) {
    return this.menu.createVariant(id, body);
  }

  @Patch('variants/:id')
  @Responde(menuProductSchema)
  updateVariant(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateVariantSchema }) body: UpdateVariant,
  ) {
    return this.menu.updateVariant(id, body);
  }

  @Post('modifier-groups')
  @Responde(menuGroupSchema, { status: 201 })
  createGroup(@Body({ schema: createGroupSchema }) body: CreateGroup) {
    return this.menu.createGroup(body);
  }

  @Patch('modifier-groups/:id')
  @Responde(menuGroupSchema)
  updateGroup(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateGroupSchema }) body: UpdateGroup,
  ) {
    return this.menu.updateGroup(id, body);
  }

  @Post('modifier-groups/:id/modifiers')
  @Responde(menuGroupSchema, { status: 201 })
  createModifier(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: createModifierSchema }) body: CreateModifier,
  ) {
    return this.menu.createModifier(id, body);
  }

  @Patch('modifiers/:id')
  @Responde(menuGroupSchema)
  updateModifier(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: updateModifierSchema }) body: UpdateModifier,
  ) {
    return this.menu.updateModifier(id, body);
  }

  @Post('reorder')
  @Responde(updatedSchema)
  @HttpCode(200)
  reorder(@Body({ schema: reorderSchema }) body: Reorder) {
    return this.menu.reorder(body);
  }

  /** Platos destacados en la carta pública, en orden (hasta 5). Devuelve la lista guardada. */
  @Put('featured')
  @Responde(featuredListSchema)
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
  @Responde(menuProductSchema)
  setSoldOut(
    @Param('id', { schema: uuidParam }) id: string,
    @Body({ schema: soldOutSchema }) body: SoldOut,
  ) {
    return this.menu.setSoldOut(id, body.soldOut);
  }
}
