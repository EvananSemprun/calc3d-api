import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  STORE_IMAGE_MAX_BYTES,
  calculateQuote,
  categoriaConSusHijas,
  STORE_IMAGE_MAX_COUNT,
  STORE_IMAGE_MIME_TYPES,
  puede,
  camposConOpcionPerdida,
  camposPublicables,
  slugify,
  type Rol,
  type StoreCategoryDto,
  type StoreCategoryUpdateDto,
  type StoreCategoryVisibilityResult,
  type StoreImageConfirmDto,
  type StoreImageUploadUrlDto,
  type StoreProductCreateDto,
  type StoreProductUpdateDto,
} from '@calc3d/shared';
import { Prisma } from '@prisma/client';
import { exigirReglasDeProducto } from '../permisos/reglas-de-producto';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { RecostService } from './recost.service';

/** Sufijos numéricos que se prueban antes de caer a uno aleatorio. */
const SLUG_MAX_TRIES = 50;

/** Lo que se trae siempre de una ficha para el panel. */
const FULL_INCLUDE = {
  category: { select: { id: true, name: true, slug: true } },
  images: { orderBy: { position: 'asc' } },
  optionGroups: {
    orderBy: { position: 'asc' },
    include: {
      options: {
        orderBy: { position: 'asc' },
        // Las fotos por color viajan dentro de su opción para que el panel
        // muestre la miniatura; la galería base (optionId null) se filtra en el panel.
        include: { images: { orderBy: { position: 'asc' } } },
      },
    },
  },
} satisfies Prisma.StoreProductInclude;

@Injectable()
export class StoreService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorageService,
    private readonly recostService: RecostService,
  ) {}

  /** true si el servidor puede recibir fotos (el panel avisa en vez de fallar). */
  get storageReady(): boolean {
    return this.storage.configured;
  }

  // ----- Fichas -----

  /**
   * Las fichas con su RECOSTEO: cuánto costaría hoy cada una y si el margen se
   * cayó desde que se publicó. El catálogo se carga UNA vez para todas.
   *
   * `recost` es null en las fichas sin costeo (un servicio, algo cargado a
   * mano). No es un error: es la mitad del catálogo.
   */
  async list(organizationId: string) {
    const products = await this.prisma.storeProduct.findMany({
      where: { organizationId },
      orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
      include: FULL_INCLUDE,
    });
    const conCosteo = products.some((p) => p.input);
    const ctx = conCosteo ? await this.recostService.loadCatalog(organizationId) : undefined;
    return Promise.all(
      products.map(async (p) => ({
        ...this.withImageUrls(p),
        recost: await this.recostService.recost(organizationId, p, ctx),
      })),
    );
  }

  async get(organizationId: string, id: string) {
    const product = await this.prisma.storeProduct.findFirst({
      where: { id, organizationId },
      include: FULL_INCLUDE,
    });
    if (!product) throw new NotFoundException('Producto de tienda no encontrado');
    return {
      ...this.withImageUrls(product),
      recost: await this.recostService.recost(organizationId, product),
    };
  }

  async create(organizationId: string, dto: StoreProductCreateDto, rol: Rol) {
    // Quien no puede publicar crea un borrador, sin error: es lo que vino a hacer.
    const visible = dto.visible && puede(rol, 'store.product.publish');
    this.assertUnDrivesPhoto(dto.optionGroups);
    this.assertCamposConOpcion(dto);
    const slug = await this.uniqueSlug(organizationId, dto.slug ?? slugify(dto.name));
    if (!slug) throw new BadRequestException('El nombre no genera un enlace válido');

    await this.assertCategory(organizationId, dto.categoryId);
    // El COSTO no se acepta del cliente: se lee del origen enlazado, si lo hay.
    // El costo lo pone el SERVIDOR: se corre el motor sobre el costeo que manda
    // la calculadora. Sin costeo no hay costo, y eso es válido (un servicio).
    const costAtPublish = dto.input ? calculateQuote(dto.input).costPerUnit : null;
    const position = await this.nextPosition(organizationId);

    const created = await this.prisma.storeProduct.create({
      data: {
        organizationId,
        slug,
        name: dto.name,
        kind: dto.kind,
        summary: dto.summary ?? null,
        description: dto.description ?? null,
        priceUsd: dto.priceUsd,
        compareAtUsd: dto.compareAtUsd ?? null,
        leadTimeDays: dto.leadTimeDays ?? null,
        material: dto.material ?? null,
        badge: dto.badge ?? null,
        promoText: dto.promoText ?? null,
        custom: dto.custom,
        customRequired: dto.customRequired ?? false,
        customHint: dto.customHint || null,
        customFields: (dto.customFields ?? []) as unknown as Prisma.InputJsonValue,
        customPhoto: dto.customPhoto ?? true,
        specs: dto.specs as unknown as Prisma.InputJsonValue,
        priceTiers: (dto.priceTiers ?? []) as unknown as Prisma.InputJsonValue,
        minQty: dto.minQty,
        visible,
        // Se publica AHORA si nace visible. De esta fecha sale la insignia «Nuevo».
        publishedAt: visible ? new Date() : null,
        position,
        categoryId: dto.categoryId ?? null,
        input: (dto.input as unknown as Prisma.InputJsonValue) ?? Prisma.DbNull,
        costAtPublish,
        optionGroups: { create: this.optionGroupsData(dto.optionGroups) },
      },
      include: FULL_INCLUDE,
    });
    return this.withImageUrls(created);
  }

  /**
   * La fecha de la PRIMERA publicación, o `undefined` para no tocarla.
   *
   * ⚠️ Solo se escribe una vez: ocultar y volver a publicar NO renueva la insignia. Si
   * se renovara, cualquiera podría volver «Nuevo» un producto viejo con dos clics, y la
   * insignia dejaría de querer decir algo.
   */
  private primeraPublicacion(current: { visible: boolean; publishedAt: Date | null }, visible?: boolean) {
    if (visible !== true || current.publishedAt) return undefined;
    return new Date();
  }

  async update(organizationId: string, id: string, dto: StoreProductUpdateDto, rol: Rol) {
    const current = await this.get(organizationId, id);
    exigirReglasDeProducto(rol, current, dto);
    await this.assertCategory(organizationId, dto.categoryId);

    const slug =
      dto.slug !== undefined || dto.name !== undefined
        ? await this.uniqueSlug(organizationId, dto.slug ?? slugify(dto.name ?? current.name), id)
        : undefined;

    // Recostear al editar: si viene un costeo nuevo, el servidor recalcula.
    const costAtPublish = dto.input ? calculateQuote(dto.input).costPerUnit : undefined;

    // A lo sumo un grupo define la foto (lo valida ANTES de escribir nada).
    if (dto.optionGroups !== undefined) this.assertUnDrivesPhoto(dto.optionGroups);
    // Sobre el RESULTADO: se puede romper tocando los campos o borrando la opción.
    if (dto.customFields !== undefined || dto.optionGroups !== undefined || dto.custom !== undefined) {
      this.assertCamposConOpcion({
        custom: dto.custom ?? current.custom,
        customFields: dto.customFields ?? current.customFields,
        optionGroups: dto.optionGroups ?? current.optionGroups,
      });
    }

    // Claves de R2 de las fotos que el diff borra en cascada: se eliminan del
    // bucket DESPUÉS del commit (si la transacción falla, no se tocó R2).
    let keysABorrar: string[] = [];
    await this.prisma.$transaction(async (tx) => {
      await tx.storeProduct.update({
        where: { id },
        data: {
          ...(slug !== undefined && { slug }),
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.kind !== undefined && { kind: dto.kind }),
          ...(dto.summary !== undefined && { summary: dto.summary ?? null }),
          ...(dto.description !== undefined && { description: dto.description ?? null }),
          ...(dto.priceUsd !== undefined && { priceUsd: dto.priceUsd }),
          ...(dto.compareAtUsd !== undefined && { compareAtUsd: dto.compareAtUsd ?? null }),
          ...(dto.leadTimeDays !== undefined && { leadTimeDays: dto.leadTimeDays ?? null }),
          ...(dto.material !== undefined && { material: dto.material ?? null }),
          ...(dto.badge !== undefined && { badge: dto.badge ?? null }),
          ...(dto.promoText !== undefined && { promoText: dto.promoText ?? null }),
          ...(dto.custom !== undefined && { custom: dto.custom }),
          ...(dto.customRequired !== undefined && { customRequired: dto.customRequired }),
          ...(dto.customHint !== undefined && { customHint: dto.customHint || null }),
          ...(dto.customFields !== undefined && {
            customFields: dto.customFields as unknown as Prisma.InputJsonValue,
          }),
          ...(dto.customPhoto !== undefined && { customPhoto: dto.customPhoto }),
          ...(dto.specs !== undefined && { specs: dto.specs as unknown as Prisma.InputJsonValue }),
          ...(dto.priceTiers !== undefined && { priceTiers: dto.priceTiers as unknown as Prisma.InputJsonValue }),
          ...(dto.minQty !== undefined && { minQty: dto.minQty }),
          ...(dto.visible !== undefined && { visible: dto.visible }),
          // La PRIMERA publicacion marca la fecha; volver a publicar no la renueva.
          ...(() => {
            const pub = this.primeraPublicacion(current, dto.visible);
            return pub ? { publishedAt: pub } : {};
          })(),
          ...(dto.categoryId !== undefined && { categoryId: dto.categoryId ?? null }),
          ...(costAtPublish !== undefined && { costAtPublish }),
        },
      });
      // Los grupos/opciones se guardan con DIFF por id, no borrar-recrear: así una
      // foto enlazada a una opción (Fase B) sobrevive a editar el producto.
      if (dto.optionGroups !== undefined) {
        keysABorrar = await this.syncOptionGroups(tx, id, dto.optionGroups);
      }
    });

    // Fuera de la transacción: borrar un color/grupo se lleva sus StoreImage en
    // cascada en la base, pero el objeto de R2 hay que borrarlo a mano, como en
    // removeImage. Es mejor esfuerzo: si R2 falla, el guardado ya quedó firme.
    for (const key of keysABorrar) {
      try {
        await this.storage.remove(key);
      } catch {
        // El guardado ya está hecho; un archivo huérfano no justifica fallar el PATCH.
      }
    }

    return this.get(organizationId, id);
  }

  async remove(organizationId: string, id: string) {
    const product = await this.get(organizationId, id);
    await this.prisma.storeProduct.delete({ where: { id } });
    // Las filas se van en cascada; los archivos hay que borrarlos a mano.
    await Promise.all(product.images.map((img) => this.storage.remove(img.key)));
    return { ok: true };
  }

  /** Reordena la vitrina. Solo mueve las fichas de ESTA organización. */
  async reorder(organizationId: string, ids: string[]) {
    const owned = await this.prisma.storeProduct.findMany({
      where: { organizationId, id: { in: ids } },
      select: { id: true },
    });
    const ownedIds = new Set(owned.map((p) => p.id));
    await this.prisma.$transaction(
      ids
        .filter((id) => ownedIds.has(id))
        .map((id, position) =>
          this.prisma.storeProduct.update({ where: { id }, data: { position } }),
        ),
    );
    return this.list(organizationId);
  }



  // ----- Fotos -----

  /** Paso 1: URL firmada para subir directo al almacenamiento. */
  async createImageUploadUrl(organizationId: string, id: string, dto: StoreImageUploadUrlDto) {
    const product = await this.get(organizationId, id);
    if (product.images.length >= STORE_IMAGE_MAX_COUNT) {
      throw new BadRequestException(`No se pueden cargar más de ${STORE_IMAGE_MAX_COUNT} fotos`);
    }
    return this.storage.createUploadUrl({
      organizationId,
      prefix: `store/${id}`,
      contentType: dto.contentType,
      contentLength: dto.contentLength,
    });
  }

  /**
   * Paso 2: registrar la foto ya subida. Verifica contra el almacenamiento que
   * el objeto exista y sea lo que dice ser — la firma acota la subida, pero es
   * ESTA comprobación la que decide qué queda publicado.
   */
  async confirmImage(organizationId: string, id: string, dto: StoreImageConfirmDto) {
    const product = await this.get(organizationId, id);
    if (product.images.length >= STORE_IMAGE_MAX_COUNT) {
      throw new BadRequestException(`No se pueden cargar más de ${STORE_IMAGE_MAX_COUNT} fotos`);
    }
    // La clave la genera el servidor bajo el prefijo de la organización; exigirlo
    // impide registrar un objeto ajeno pasando su clave a mano.
    const expectedPrefix = `${organizationId}/store/${id}/`;
    if (!dto.key.startsWith(expectedPrefix)) {
      throw new BadRequestException('La foto no pertenece a este producto');
    }

    // Foto de un color: la opción tiene que existir, ser de este producto y de un
    // grupo que define la foto. Si no, una foto quedaría colgada de una opción
    // ajena (o de un grupo que no manda la galería y nunca se mostraría).
    if (dto.optionId) {
      const ok = product.optionGroups.some(
        (g) => g.drivesPhoto && g.options.some((o) => o.id === dto.optionId),
      );
      if (!ok) {
        throw new BadRequestException(
          'La opción no existe o no pertenece al grupo que define la foto',
        );
      }
    }

    const object = await this.storage.head(dto.key);
    if (!object) throw new BadRequestException('La foto no llegó al almacenamiento');
    if (
      !object.contentType ||
      !(STORE_IMAGE_MIME_TYPES as readonly string[]).includes(object.contentType)
    ) {
      await this.storage.remove(dto.key);
      throw new BadRequestException('La foto debe ser PNG, JPEG o WebP');
    }
    if ((object.contentLength ?? 0) > STORE_IMAGE_MAX_BYTES) {
      await this.storage.remove(dto.key);
      throw new BadRequestException('La foto no puede pesar más de 5 MB');
    }

    await this.prisma.storeImage.create({
      data: {
        storeProductId: id,
        key: dto.key,
        alt: dto.alt ?? null,
        width: dto.width ?? null,
        height: dto.height ?? null,
        position: product.images.length,
        optionId: dto.optionId ?? null,
      },
    });
    return this.get(organizationId, id);
  }

  async removeImage(organizationId: string, id: string, imageId: string) {
    const product = await this.get(organizationId, id);
    const image = product.images.find((i) => i.id === imageId);
    if (!image) throw new NotFoundException('Foto no encontrada');
    await this.prisma.storeImage.delete({ where: { id: imageId } });
    await this.storage.remove(image.key);
    return this.get(organizationId, id);
  }

  async reorderImages(organizationId: string, id: string, imageIds: string[]) {
    const product = await this.get(organizationId, id);
    const owned = new Set(product.images.map((i) => i.id));
    await this.prisma.$transaction(
      imageIds
        .filter((imageId) => owned.has(imageId))
        .map((imageId, position) =>
          this.prisma.storeImage.update({ where: { id: imageId }, data: { position } }),
        ),
    );
    return this.get(organizationId, id);
  }

  // ----- Categorías -----

  listCategories(organizationId: string) {
    return this.prisma.storeCategory.findMany({
      where: { organizationId },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
    });
  }

  async createCategory(organizationId: string, dto: StoreCategoryDto) {
    const slug = await this.uniqueCategorySlug(organizationId, dto.slug ?? slugify(dto.name));
    if (!slug) throw new BadRequestException('El nombre no genera un enlace válido');
    await this.assertMadreValida(organizationId, null, dto.parentId);
    const count = await this.prisma.storeCategory.count({ where: { organizationId } });
    return this.prisma.storeCategory.create({
      data: { organizationId, name: dto.name, slug, position: count, parentId: dto.parentId ?? null },
    });
  }

  async updateCategory(organizationId: string, id: string, dto: StoreCategoryUpdateDto) {
    await this.assertCategory(organizationId, id);
    await this.assertMadreValida(organizationId, id, dto.parentId);
    // PATCH parcial: sin `name` (ni `slug` explícito) no se recalcula el enlace: mover no
    // debe cambiar la URL pública.
    const baseSlug = dto.slug ?? (dto.name !== undefined ? slugify(dto.name) : undefined);
    const slug =
      baseSlug !== undefined
        ? await this.uniqueCategorySlug(organizationId, baseSlug, id)
        : undefined;
    return this.prisma.storeCategory.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(slug !== undefined && { slug }),
        // Solo si vino: un PATCH que no manda la madre no debe borrarla.
        ...(dto.parentId !== undefined && { parentId: dto.parentId }),
      },
    });
  }

  /**
   * PRENDER O APAGAR UNA CATEGORÍA (2026-12-01, decisión del dueño): publica o despublica
   * TODOS los productos de ella y de sus hijas. No se guarda nada en la categoría, así
   * que prender publica también los que estaban ocultos (el panel lo avisa antes).
   *
   * - Una sola transacción: una categoría no queda a medias si algo falla.
   * - Prender fija `publishedAt` SOLO a los que nunca se publicaron, igual que
   *   `primeraPublicacion`: la insignia «Nuevo» sale de esa fecha.
   * - Apagar NO borra `publishedAt` (tampoco lo hace despublicar uno por uno).
   * - Todo filtra por `organizationId`, también la lista de categorías: con el id de
   *   otro negocio es 404 (`assertCategory`), y un producto ajeno nunca entra.
   */
  async setCategoryVisibility(
    organizationId: string,
    id: string,
    visible: boolean,
  ): Promise<StoreCategoryVisibilityResult> {
    await this.assertCategory(organizationId, id);
    const categorias = await this.prisma.storeCategory.findMany({
      where: { organizationId },
      select: { id: true, name: true, slug: true, position: true, parentId: true },
    });
    const enLaCategoria = { organizationId, categoryId: { in: categoriaConSusHijas(categorias, id) } };
    return this.prisma.$transaction(async (tx) => {
      if (visible) {
        await tx.storeProduct.updateMany({
          where: { ...enLaCategoria, visible: false, publishedAt: null },
          data: { publishedAt: new Date() },
        });
      }
      const { count } = await tx.storeProduct.updateMany({
        where: { ...enLaCategoria, visible: !visible },
        data: { visible },
      });
      return { cambiados: count };
    });
  }

  async removeCategory(organizationId: string, id: string) {
    await this.assertCategory(organizationId, id);
    // La FK es RESTRICT: se corta acá para dar un mensaje claro y no un error crudo de Postgres.
    const hijas = await this.prisma.storeCategory.count({
      where: { organizationId, parentId: id },
    });
    if (hijas > 0) {
      throw new BadRequestException(
        `La categoría tiene ${hijas} ${hijas === 1 ? 'subcategoría' : 'subcategorías'}: muévelas o bórralas antes`,
      );
    }
    // Las fichas quedan sin categoría (SetNull), no se borran con ella.
    await this.prisma.storeCategory.delete({ where: { id } });
    return { ok: true };
  }

  // ----- Auxiliares -----

  /** Agrega la URL pública de cada foto (la clave sola no sirve al panel), tanto
   *  en la galería base como en las fotos por opción. */
  private withImageUrls<
    T extends {
      images: { key: string }[];
      optionGroups: { options: { images: { key: string }[] }[] }[];
    },
  >(product: T) {
    const conUrl = <I extends { key: string }>(img: I) => ({
      ...img,
      url: this.storage.publicUrl(img.key),
    });
    return {
      ...product,
      images: product.images.map(conUrl),
      optionGroups: product.optionGroups.map((g) => ({
        ...g,
        options: g.options.map((o) => ({ ...o, images: o.images.map(conUrl) })),
      })),
    };
  }

  private optionGroupsData(groups: StoreProductCreateDto['optionGroups'] = []) {
    return groups.map((g, position) => ({
      name: g.name,
      required: g.required,
      drivesPhoto: g.drivesPhoto,
      position,
      options: {
        create: g.options.map((o, i) => ({
          value: o.value,
          priceDeltaUsd: o.priceDeltaUsd,
          swatchHex: o.swatchHex ?? null,
          leadTimeDays: o.leadTimeDays ?? null,
          position: i,
        })),
      },
    }));
  }

  /** Un campo «solo para esta opción» sin su opción no se pediría nunca, y nadie lo notaría. */
  private assertCamposConOpcion(p: {
    custom: boolean;
    customFields?: unknown;
    optionGroups?: { name: string; options: { value: string }[] }[];
  }) {
    const perdidos = camposConOpcionPerdida(camposPublicables(p), p.optionGroups ?? []);
    if (perdidos.length) {
      throw new BadRequestException(
        `La opción de la que depende «${perdidos[0]}» ya no existe. Corrige «Solo para esta opción».`,
      );
    }
  }

  /** A lo sumo un grupo puede definir la foto de la ficha: dos sería ambiguo. */
  private assertUnDrivesPhoto(groups: StoreProductCreateDto['optionGroups'] = []) {
    if (groups.filter((g) => g.drivesPhoto).length > 1) {
      throw new BadRequestException('Solo un grupo de opciones puede definir la foto');
    }
  }

  /**
   * Guarda los grupos/opciones con DIFF por id, no borrar-y-recrear: un grupo o
   * una opción que ya existía conserva su id, y por lo tanto las fotos que
   * alguien enlazó a esa opción (Fase B) sobreviven a editar el producto. Lo del
   * DTO con id conocido se actualiza; sin id, se crea; lo que ya no está, se
   * borra (y la cascada se lleva sus opciones e imágenes). Todo sobre `tx`.
   */
  private async syncOptionGroups(
    tx: Prisma.TransactionClient,
    productId: string,
    groups: NonNullable<StoreProductUpdateDto['optionGroups']>,
  ): Promise<string[]> {
    const actuales = await tx.storeOptionGroup.findMany({
      where: { storeProductId: productId },
      // Traemos las fotos de cada opción para juntar sus claves de R2 antes de
      // que el borrado en cascada las lleve: el objeto del bucket hay que
      // borrarlo a mano (la cascada solo borra la fila).
      include: { options: { include: { images: true } } },
    });

    // Claves de R2 a borrar (las de las opciones/grupos que el diff elimina).
    const keysABorrar: string[] = [];

    const idsDelDto = new Set(groups.filter((g) => g.id).map((g) => g.id as string));
    const gruposABorrar = actuales.filter((a) => !idsDelDto.has(a.id));
    for (const grupo of gruposABorrar) {
      for (const o of grupo.options) for (const img of o.images ?? []) keysABorrar.push(img.key);
    }
    if (gruposABorrar.length) {
      await tx.storeOptionGroup.deleteMany({ where: { id: { in: gruposABorrar.map((a) => a.id) } } });
    }

    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const actual = g.id ? actuales.find((a) => a.id === g.id) : undefined;

      if (!actual) {
        await tx.storeOptionGroup.create({
          data: {
            storeProductId: productId,
            name: g.name,
            required: g.required,
            drivesPhoto: g.drivesPhoto,
            position: i,
            options: {
              create: g.options.map((o, j) => ({
                value: o.value,
                priceDeltaUsd: o.priceDeltaUsd,
                swatchHex: o.swatchHex ?? null,
                leadTimeDays: o.leadTimeDays ?? null,
                position: j,
              })),
            },
          },
        });
        continue;
      }

      await tx.storeOptionGroup.update({
        where: { id: actual.id },
        data: { name: g.name, required: g.required, drivesPhoto: g.drivesPhoto, position: i },
      });

      const idsOpcionDto = new Set(g.options.filter((o) => o.id).map((o) => o.id as string));
      const opcionesABorrar = actual.options.filter((o) => !idsOpcionDto.has(o.id));
      for (const o of opcionesABorrar) for (const img of o.images ?? []) keysABorrar.push(img.key);
      if (opcionesABorrar.length) {
        await tx.storeOption.deleteMany({ where: { id: { in: opcionesABorrar.map((o) => o.id) } } });
      }

      for (let j = 0; j < g.options.length; j++) {
        const o = g.options[j];
        const opcionActual = o.id ? actual.options.find((a) => a.id === o.id) : undefined;
        const datos = {
          value: o.value,
          priceDeltaUsd: o.priceDeltaUsd,
          swatchHex: o.swatchHex ?? null,
          leadTimeDays: o.leadTimeDays ?? null,
          position: j,
        };
        if (opcionActual) {
          await tx.storeOption.update({ where: { id: opcionActual.id }, data: datos });
        } else {
          await tx.storeOption.create({ data: { groupId: actual.id, ...datos } });
        }
      }
    }

    return keysABorrar;
  }

  /**
   * Reglas de la madre de una categoría: no ella misma, de esta organización,
   * que no tenga madre (solo dos niveles) y, si la categoría ya tiene hijas,
   * que no pase a ser hija. `id` es null al crear.
   */
  private async assertMadreValida(
    organizationId: string,
    id: string | null,
    parentId: string | null | undefined,
  ): Promise<void> {
    if (!parentId) return;
    if (parentId === id) {
      throw new BadRequestException('Una categoría no puede ser su propia madre');
    }
    await this.assertCategory(organizationId, parentId);
    const madre = await this.prisma.storeCategory.findFirst({
      where: { id: parentId, organizationId },
      select: { parentId: true },
    });
    if (madre?.parentId) {
      throw new BadRequestException(
        'Esa categoría ya es una subcategoría: solo se admiten dos niveles',
      );
    }
    if (id) {
      const hijas = await this.prisma.storeCategory.count({
        where: { organizationId, parentId: id },
      });
      if (hijas > 0) {
        throw new BadRequestException(
          'Esta categoría ya tiene subcategorías: no puede pasar a ser una subcategoría',
        );
      }
    }
  }

  /** Verifica que la categoría, si viene, sea de esta organización. */
  private async assertCategory(organizationId: string, categoryId?: string | null) {
    if (!categoryId) return;
    const found = await this.prisma.storeCategory.findFirst({
      where: { id: categoryId, organizationId },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Categoría no encontrada');
  }

  /**
   * Costo unitario del origen enlazado. Devuelve null si no hay origen: una
   * ficha cargada a mano simplemente no tiene alerta de rentabilidad.
   */


  private async nextPosition(organizationId: string): Promise<number> {
    const last = await this.prisma.storeProduct.findFirst({
      where: { organizationId },
      orderBy: { position: 'desc' },
      select: { position: true },
    });
    return (last?.position ?? -1) + 1;
  }

  /**
   * Primer slug libre: si choca, prueba -2, -3… La búsqueda está ACOTADA a
   * propósito; un bucle abierto dejaría el proceso girando para siempre si la
   * consulta devolviera siempre un choque, y termina en sufijo aleatorio.
   */
  private async firstFreeSlug(
    base: string,
    taken: (candidate: string) => Promise<boolean>,
  ): Promise<string> {
    const clean = slugify(base);
    if (!clean) return '';
    for (let i = 1; i <= SLUG_MAX_TRIES; i += 1) {
      const candidate = i === 1 ? clean : `${clean}-${i}`;
      if (!(await taken(candidate))) return candidate;
    }
    return `${clean}-${randomUUID().slice(0, 8)}`;
  }

  private uniqueSlug(organizationId: string, base: string, excludeId?: string) {
    return this.firstFreeSlug(base, async (slug) =>
      !!(await this.prisma.storeProduct.findFirst({
        where: { organizationId, slug, ...(excludeId && { id: { not: excludeId } }) },
        select: { id: true },
      })),
    );
  }

  private uniqueCategorySlug(organizationId: string, base: string, excludeId?: string) {
    return this.firstFreeSlug(base, async (slug) =>
      !!(await this.prisma.storeCategory.findFirst({
        where: { organizationId, slug, ...(excludeId && { id: { not: excludeId } }) },
        select: { id: true },
      })),
    );
  }
}
