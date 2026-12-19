import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  STORE_IMAGE_MAX_BYTES,
  STORE_IMAGE_MIME_TYPES,
  type StoreImageUploadUrlDto,
  type StoreTrabajoCreateDto,
  type StoreTrabajoUpdateDto,
} from '@calc3d/shared';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from '../storage/object-storage.service';

/** Prefijo de las fotos de trabajos en R2: `{organizationId}/store/trabajos/…`. */
const TRABAJO_PREFIX = 'store/trabajos';

/** Lo que el panel necesita del producto asignado: nombrarlo y saber si está publicado. */
const CON_PRODUCTO = {
  product: { select: { id: true, slug: true, name: true, visible: true } },
} as const;

/**
 * Trabajos entregados: la vitrina de lo que el negocio ya hizo. La foto se sube con el
 * MISMO flujo de dos pasos que el banner (URL firmada → el navegador la manda directo a
 * R2 → acá se verifica y se guarda la clave). El producto asignado se valida contra la
 * organización: nunca apunta a algo ajeno.
 */
@Injectable()
export class StoreTrabajosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorageService,
  ) {}

  /** Paso 1 de la subida: URL firmada para mandar el archivo directo a R2. */
  createImageUploadUrl(organizationId: string, dto: StoreImageUploadUrlDto) {
    return this.storage.createUploadUrl({
      organizationId,
      prefix: TRABAJO_PREFIX,
      contentType: dto.contentType,
      contentLength: dto.contentLength,
    });
  }

  private withUrl = <T extends { imageKey: string }>(t: T) => ({
    ...t,
    imageUrl: this.storage.publicUrl(t.imageKey),
  });

  async list(organizationId: string) {
    const rows = await this.prisma.storeTrabajo.findMany({
      where: { organizationId },
      orderBy: { position: 'asc' },
      include: CON_PRODUCTO,
    });
    return rows.map(this.withUrl);
  }

  async get(organizationId: string, id: string) {
    const t = await this.prisma.storeTrabajo.findFirst({
      where: { id, organizationId },
      include: CON_PRODUCTO,
    });
    if (!t) throw new NotFoundException('Trabajo no encontrado');
    return this.withUrl(t);
  }

  /**
   * Verifica que la foto exista en R2, sea de ESTA organización y de ESTA carpeta, y
   * cumpla tipo y tamaño. En fallo de tipo o tamaño BORRA el objeto.
   */
  private async assertImage(organizationId: string, imageKey: string) {
    const prefix = `${organizationId}/${TRABAJO_PREFIX}/`;
    if (!imageKey.startsWith(prefix)) {
      throw new BadRequestException('La foto no pertenece a esta organización');
    }
    const obj = await this.storage.head(imageKey);
    if (!obj) throw new BadRequestException('La foto no llegó al almacenamiento');
    if (!obj.contentType || !(STORE_IMAGE_MIME_TYPES as readonly string[]).includes(obj.contentType)) {
      await this.storage.remove(imageKey);
      throw new BadRequestException('La foto debe ser PNG, JPEG o WebP');
    }
    if ((obj.contentLength ?? 0) > STORE_IMAGE_MAX_BYTES) {
      await this.storage.remove(imageKey);
      throw new BadRequestException('La foto no puede pesar más de 5 MB');
    }
  }

  /**
   * El producto se filtra por ORGANIZACIÓN (cierra el IDOR): con el id de otro negocio,
   * su slug saldría por el endpoint público de esta tienda.
   *
   * NO se exige que esté publicado: asignar un borrador es legítimo (se publica después)
   * y la tienda no lo enlaza mientras siga oculto.
   */
  private async assertProducto(organizationId: string, productId?: string | null) {
    if (!productId) return;
    const p = await this.prisma.storeProduct.findFirst({
      where: { id: productId, organizationId },
      select: { id: true },
    });
    if (!p) throw new BadRequestException('El producto asignado no existe');
  }

  private async nextPosition(organizationId: string) {
    const last = await this.prisma.storeTrabajo.findFirst({
      where: { organizationId },
      orderBy: { position: 'desc' },
      select: { position: true },
    });
    return (last?.position ?? -1) + 1;
  }

  /** Los campos que el panel puede escribir. La posición y la organización, nunca. */
  private datosDe(dto: StoreTrabajoCreateDto) {
    return {
      titulo: dto.titulo,
      paraQuien: dto.paraQuien || null,
      frase: dto.frase || null,
      imageKey: dto.imageKey,
      productId: dto.productId ?? null,
      visible: dto.visible,
    };
  }

  async create(organizationId: string, dto: StoreTrabajoCreateDto) {
    await this.assertProducto(organizationId, dto.productId);
    await this.assertImage(organizationId, dto.imageKey);
    const row = await this.prisma.storeTrabajo.create({
      data: {
        organizationId,
        ...this.datosDe(dto),
        position: await this.nextPosition(organizationId),
      },
      include: CON_PRODUCTO,
    });
    return this.withUrl(row);
  }

  async update(organizationId: string, id: string, dto: StoreTrabajoUpdateDto) {
    const current = await this.prisma.storeTrabajo.findFirst({ where: { id, organizationId } });
    if (!current) throw new NotFoundException('Trabajo no encontrado');
    await this.assertProducto(organizationId, dto.productId);
    if (dto.imageKey !== current.imageKey) await this.assertImage(organizationId, dto.imageKey);
    const row = await this.prisma.storeTrabajo.update({
      where: { id },
      data: this.datosDe(dto),
      include: CON_PRODUCTO,
    });
    // La foto vieja queda huérfana en R2 si cambió: se borra después de guardar, mejor
    // esfuerzo, como el resto de los borrados del bucket.
    if (dto.imageKey !== current.imageKey) await this.storage.remove(current.imageKey);
    return this.withUrl(row);
  }

  /** La posición es el índice en la lista; los ids ajenos se descartan en silencio. */
  async reorder(organizationId: string, ids: string[]) {
    const propios = await this.prisma.storeTrabajo.findMany({
      where: { organizationId, id: { in: ids } },
      select: { id: true },
    });
    const set = new Set(propios.map((t) => t.id));
    const ordenados = ids.filter((id) => set.has(id));
    await this.prisma.$transaction(
      ordenados.map((id, i) => this.prisma.storeTrabajo.update({ where: { id }, data: { position: i } })),
    );
    return this.list(organizationId);
  }

  async remove(organizationId: string, id: string) {
    const t = await this.prisma.storeTrabajo.findFirst({ where: { id, organizationId } });
    if (!t) throw new NotFoundException('Trabajo no encontrado');
    await this.prisma.storeTrabajo.delete({ where: { id } });
    await this.storage.remove(t.imageKey);
    return { ok: true };
  }
}
