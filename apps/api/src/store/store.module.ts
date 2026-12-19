import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  StoreBannerCreateSchema,
  StoreBannerUpdateSchema,
  StoreCategorySchema,
  StoreCollectionUpsertSchema,
  StoreImageConfirmSchema,
  StoreImageUploadUrlSchema,
  StoreProductCreateSchema,
  StoreProductUpdateSchema,
  StoreReorderSchema,
  StoreTrabajoCreateSchema,
  StoreTrabajoUpdateSchema,
  type StoreTrabajoCreateDto,
  type StoreTrabajoUpdateDto,
  type StoreBannerCreateDto,
  type StoreBannerUpdateDto,
  type StoreCategoryDto,
  type StoreCollectionUpsertDto,
  type StoreCategoryUpdateDto,
  StoreCategoryUpdateSchema,
  StoreCategoryVisibilitySchema,
  type StoreCategoryVisibilityDto,
  type StoreImageConfirmDto,
  type StoreImageUploadUrlDto,
  type StoreProductCreateDto,
  type StoreProductUpdateDto,
  type StoreReorderDto,
} from '@calc3d/shared';
import { Entidad, Permiso } from '../permisos/decoradores';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RecostService } from './recost.service';
import { StoreBannersService } from './store-banners.service';
import { StoreColeccionesService } from './store-colecciones.service';
import { StoreService } from './store.service';
import { StoreTrabajosService } from './store-trabajos.service';

/**
 * Administración del catálogo de tienda. TODO acá exige sesión; lo que consume
 * la tienda pública vive aparte, en `StorePublicModule`, y solo lee.
 */
@Controller('store')
export class StoreController {
  constructor(
    private readonly service: StoreService,
    private readonly banners: StoreBannersService,
    private readonly colecciones: StoreColeccionesService,
    private readonly trabajos: StoreTrabajosService,
  ) {}

  // Las rutas literales van ANTES de ':id' para que no las capture como un id.

  @Get('status')
  status() {
    return { storageReady: this.service.storageReady };
  }

  @Get('categories')
  listCategories(@CurrentUser() user: AuthUser) {
    return this.service.listCategories(user.organizationId);
  }

  @Permiso('store.catalog.manage')
  @Post('categories')
  createCategory(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(StoreCategorySchema)) dto: StoreCategoryDto,
  ) {
    return this.service.createCategory(user.organizationId, dto);
  }

  @Permiso('store.catalog.manage')
  @Patch('categories/:id')
  updateCategory(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(StoreCategoryUpdateSchema)) dto: StoreCategoryUpdateDto,
  ) {
    return this.service.updateCategory(user.organizationId, id, dto);
  }

  /** Publica o despublica todos los productos de la categoría y sus hijas. */
  @Permiso('store.product.publish')
  @Post('categories/:id/visibility')
  setCategoryVisibility(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(StoreCategoryVisibilitySchema)) dto: StoreCategoryVisibilityDto,
  ) {
    return this.service.setCategoryVisibility(user.organizationId, id, dto.visible);
  }

  @Permiso('store.catalog.manage')
  @Delete('categories/:id')
  removeCategory(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.removeCategory(user.organizationId, id);
  }

  @Get('products')
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user.organizationId);
  }

  @Entidad('storeProduct')
  @Permiso('store.product.create')
  @Post('products')
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(StoreProductCreateSchema)) dto: StoreProductCreateDto,
  ) {
    return this.service.create(user.organizationId, dto, user.role);
  }



  @Permiso('store.catalog.manage')
  @Patch('products/reorder')
  reorder(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(StoreReorderSchema)) dto: StoreReorderDto,
  ) {
    return this.service.reorder(user.organizationId, dto.ids);
  }

  @Get('products/:id')
  get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.get(user.organizationId, id);
  }

  @Entidad('storeProduct')
  @Permiso('store.product.update')
  @Patch('products/:id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(StoreProductUpdateSchema)) dto: StoreProductUpdateDto,
  ) {
    return this.service.update(user.organizationId, id, dto, user.role);
  }

  @Entidad('storeProduct')
  @Permiso('store.product.delete')
  @Delete('products/:id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.remove(user.organizationId, id);
  }

  /** Paso 1 de la subida: URL firmada para mandar el archivo directo a R2. */
  @Entidad('storeProduct')
  @Permiso('store.product.update')
  @Post('products/:id/images/upload-url')
  uploadUrl(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(StoreImageUploadUrlSchema)) dto: StoreImageUploadUrlDto,
  ) {
    return this.service.createImageUploadUrl(user.organizationId, id, dto);
  }

  /** Paso 2: registrar la foto ya subida (verificada contra el almacenamiento). */
  @Entidad('storeProduct')
  @Permiso('store.product.update')
  @Post('products/:id/images')
  confirmImage(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(StoreImageConfirmSchema)) dto: StoreImageConfirmDto,
  ) {
    return this.service.confirmImage(user.organizationId, id, dto);
  }

  @Entidad('storeProduct')
  @Permiso('store.product.update')
  @Patch('products/:id/images/reorder')
  reorderImages(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(StoreReorderSchema)) dto: StoreReorderDto,
  ) {
    return this.service.reorderImages(user.organizationId, id, dto.ids);
  }

  @Entidad('storeProduct')
  @Permiso('store.product.update')
  @Delete('products/:id/images/:imageId')
  removeImage(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('imageId') imageId: string,
  ) {
    return this.service.removeImage(user.organizationId, id, imageId);
  }

  // ----- Banners del carrusel (rutas literales ANTES de ':id') -----

  /** Paso 1 de la subida: URL firmada para la imagen del banner. */
  @Permiso('store.catalog.manage')
  @Post('banners/image/upload-url')
  bannerImageUploadUrl(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(StoreImageUploadUrlSchema)) dto: StoreImageUploadUrlDto,
  ) {
    return this.banners.createImageUploadUrl(user.organizationId, dto);
  }

  @Permiso('store.catalog.manage')
  @Patch('banners/reorder')
  reorderBanners(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(StoreReorderSchema)) dto: StoreReorderDto,
  ) {
    return this.banners.reorder(user.organizationId, dto.ids);
  }

  @Get('banners')
  listBanners(@CurrentUser() user: AuthUser) {
    return this.banners.list(user.organizationId);
  }

  @Permiso('store.catalog.manage')
  @Post('banners')
  createBanner(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(StoreBannerCreateSchema)) dto: StoreBannerCreateDto,
  ) {
    return this.banners.create(user.organizationId, dto);
  }

  @Get('banners/:id')
  getBanner(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.banners.get(user.organizationId, id);
  }

  @Permiso('store.catalog.manage')
  @Patch('banners/:id')
  updateBanner(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(StoreBannerUpdateSchema)) dto: StoreBannerUpdateDto,
  ) {
    return this.banners.update(user.organizationId, id, dto);
  }

  @Permiso('store.catalog.manage')
  @Delete('banners/:id')
  removeBanner(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.banners.remove(user.organizationId, id);
  }

  // ----- Trabajos entregados (rutas literales ANTES de ':id') -----

  /** Paso 1 de la subida: URL firmada para la foto del trabajo. */
  @Permiso('store.catalog.manage')
  @Post('trabajos/image/upload-url')
  trabajoImageUploadUrl(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(StoreImageUploadUrlSchema)) dto: StoreImageUploadUrlDto,
  ) {
    return this.trabajos.createImageUploadUrl(user.organizationId, dto);
  }

  @Permiso('store.catalog.manage')
  @Patch('trabajos/reorder')
  reorderTrabajos(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(StoreReorderSchema)) dto: StoreReorderDto,
  ) {
    return this.trabajos.reorder(user.organizationId, dto.ids);
  }

  @Get('trabajos')
  listTrabajos(@CurrentUser() user: AuthUser) {
    return this.trabajos.list(user.organizationId);
  }

  @Permiso('store.catalog.manage')
  @Post('trabajos')
  createTrabajo(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(StoreTrabajoCreateSchema)) dto: StoreTrabajoCreateDto,
  ) {
    return this.trabajos.create(user.organizationId, dto);
  }

  @Get('trabajos/:id')
  getTrabajo(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.trabajos.get(user.organizationId, id);
  }

  @Permiso('store.catalog.manage')
  @Patch('trabajos/:id')
  updateTrabajo(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(StoreTrabajoUpdateSchema)) dto: StoreTrabajoUpdateDto,
  ) {
    return this.trabajos.update(user.organizationId, id, dto);
  }

  @Permiso('store.catalog.manage')
  @Delete('trabajos/:id')
  removeTrabajo(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.trabajos.remove(user.organizationId, id);
  }

  // ----- Colecciones de la portada -----

  @Get('colecciones')
  listColecciones(@CurrentUser() user: AuthUser) {
    return this.colecciones.list(user.organizationId);
  }

  @Permiso('store.catalog.manage')
  @Post('colecciones')
  createColeccion(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(StoreCollectionUpsertSchema)) dto: StoreCollectionUpsertDto,
  ) {
    return this.colecciones.create(user.organizationId, dto);
  }

  @Get('colecciones/:id')
  getColeccion(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.colecciones.get(user.organizationId, id);
  }

  @Permiso('store.catalog.manage')
  @Patch('colecciones/:id')
  updateColeccion(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(StoreCollectionUpsertSchema)) dto: StoreCollectionUpsertDto,
  ) {
    return this.colecciones.update(user.organizationId, id, dto);
  }

  /** La lista que se publicaría, resuelta por el servidor (ver `preview`). */
  @Get('colecciones/:id/preview')
  previewColeccion(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.colecciones.preview(user.organizationId, id);
  }

  /** Marca la principal (desmarca la anterior en una transacción). */
  @Permiso('store.catalog.manage')
  @Post('colecciones/:id/principal')
  setPrincipalColeccion(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.colecciones.setPrincipal(user.organizationId, id);
  }

  @Permiso('store.catalog.manage')
  @Delete('colecciones/:id')
  removeColeccion(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.colecciones.remove(user.organizationId, id);
  }
}

@Module({
  controllers: [StoreController],
  providers: [StoreService, RecostService, StoreBannersService, StoreColeccionesService, StoreTrabajosService],
  exports: [StoreService, RecostService],
})
export class StoreModule {}
