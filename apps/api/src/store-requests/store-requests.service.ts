import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import {
  camposPublicables,
  exigePersonalizacion,
  normalizePhone,
  precioConTramos,
  revisarCampos,
  type DatoDePersonalizacion,
  type StoreCustomUploadUrlDto,
  type StorePriceTier,
  STORE_IMAGE_MAX_BYTES,
  STORE_IMAGE_MIME_TYPES,
  type StoreCustomRequestDto,
  type StoreOrderRequestDto,
  type OrderLine,
  type StoreRequestStatus,
} from '@calc3d/shared';
import { PrismaService } from '../prisma/prisma.service';
import { ObjectStorageService } from '../storage/object-storage.service';

/**
 * Bandeja de la tienda: lo que llega SIN sesión y lo que el dueño hace con eso.
 *
 * Las tres reglas que sostienen todo el módulo:
 *
 * 1. **El precio lo pone el servidor.** El cuerpo dice qué producto y qué
 *    opciones; acá se busca la ficha, se validan las opciones y se suman los
 *    recargos. Nada de lo que llegue como "precio" o "total" se mira siquiera.
 * 2. **Nada entra a la operación solo.** Una solicitud vive en su propia tabla
 *    hasta que el dueño la confirma. Sin eso, cualquiera con un `curl` escribiría
 *    pedidos y contactos en el negocio.
 * 3. **La organización sale del entorno**, igual que en el catálogo público:
 *    jamás de un parámetro, o sería escribir en la organización que se pida.
 */

/** Un renglón ya valorizado por el servidor. Es lo que se guarda y lo que
 *  después se copia como línea del pedido real. */
export interface PricedLine {
  slug: string;
  /** Nombre al momento del pedido: si después se renombra la ficha, la
   *  solicitud tiene que seguir diciendo lo que el cliente pidió. */
  description: string;
  quantity: number;
  /** { "Color": "Rojo" } — las opciones que eligió, ya validadas. */
  options: Record<string, string>;
  /** Precio unitario CON los recargos de las opciones. */
  unitPrice: number;
  /** Personalización del cliente (solo en productos `custom`). La nota y la
   *  CLAVE de la foto en R2 (ya verificada). La bandeja publica la URL, no la clave. */
  customNote?: string;
  /** Los campos de la ficha, con el NOMBRE que tenían al pedir. */
  customFields?: DatoDePersonalizacion[];
  customImageKey?: string;
}

@Injectable()
export class StoreRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly storage: ObjectStorageService,
  ) {}

  /** Organización que publica la tienda. Del entorno, nunca del cliente. */
  private get storeOrganizationId(): string {
    const id = this.config.get<string>('STORE_ORGANIZATION_ID');
    if (!id) throw new ServiceUnavailableException('La tienda no está configurada');
    return id;
  }

  // ===================== Lado público (sin sesión) =====================

  /**
   * Paso 1 de la foto de personalización: URL firmada para subir DIRECTO a R2.
   * La clave la genera el servidor bajo `custom-uploads/` (el cliente no la
   * elige), y la firma acota tipo y tamaño. Si R2 no está configurado, 503: la
   * landing esconde el cargador en vez de romperse.
   */
  async createCustomUploadUrl(dto: StoreCustomUploadUrlDto) {
    const organizationId = this.storeOrganizationId;
    if (!this.storage.configured) {
      throw new ServiceUnavailableException('La carga de fotos no está disponible');
    }
    const product = await this.prisma.storeProduct.findFirst({
      where: { organizationId, slug: dto.slug, visible: true },
      select: { custom: true, customPhoto: true },
    });
    if (!product?.custom || !product.customPhoto) {
      throw new BadRequestException('Este producto no lleva foto');
    }
    const destino = await this.storage.createUploadUrl({
      organizationId,
      prefix: 'custom-uploads',
      contentType: dto.contentType,
      contentLength: dto.contentLength,
    });
    // La dirección pública viaja en el mensaje de WhatsApp: es como la foto llega al taller.
    return { ...destino, publicUrl: this.storage.publicUrl(destino.key) };
  }

  /**
   * Pedido llegado del carrito. Devuelve lo MÍNIMO: que se recibió y el total
   * que calculó el servidor (para que la tienda lo muestre y el cliente pueda
   * comparar). Nada de ids internos ni del estado de la bandeja.
   */
  async submitOrder(dto: StoreOrderRequestDto) {
    const organizationId = this.storeOrganizationId;
    const lines = await this.priceItems(organizationId, dto.items);
    const totalUsd = lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0);

    const request = await this.prisma.storeRequest.create({
      data: {
        organizationId,
        kind: 'ORDER',
        // `status` NO sale del cuerpo: toda solicitud nace en NEW.
        customerName: dto.customer.name,
        customerPhone: dto.customer.phone,
        customerPhoneKey: normalizePhone(dto.customer.phone),
        customerNote: dto.customer.note ?? null,
        lines: lines as unknown as Prisma.InputJsonValue,
        totalUsd: new Prisma.Decimal(totalUsd.toFixed(4)),
      },
      select: { createdAt: true },
    });

    return { ok: true, totalUsd, receivedAt: request.createdAt };
  }

  /** Solicitud de pieza a medida: no tiene producto ni precio. */
  async submitCustom(dto: StoreCustomRequestDto) {
    const organizationId = this.storeOrganizationId;
    const request = await this.prisma.storeRequest.create({
      data: {
        organizationId,
        kind: 'CUSTOM',
        customerName: dto.customer.name,
        customerPhone: dto.customer.phone,
        customerPhoneKey: normalizePhone(dto.customer.phone),
        customerNote: dto.customer.note ?? null,
        description: dto.description,
      },
      select: { createdAt: true },
    });
    return { ok: true, receivedAt: request.createdAt };
  }

  /**
   * Valoriza el carrito contra las fichas REALES. Acá es donde se cae todo
   * intento de comprar barato: el precio no se lee, se calcula.
   */
  private async priceItems(
    organizationId: string,
    items: StoreOrderRequestDto['items'],
  ): Promise<PricedLine[]> {
    const slugs = [...new Set(items.map((i) => i.slug))];
    const products = await this.prisma.storeProduct.findMany({
      // `visible: true` también acá: un borrador no se compra por conocer su enlace.
      where: { organizationId, slug: { in: slugs }, visible: true },
      include: {
        optionGroups: { include: { options: true } },
      },
    });
    const bySlug = new Map(products.map((p) => [p.slug, p]));

    return Promise.all(
      items.map(async (item) => {
      const product = bySlug.get(item.slug);
      if (!product) {
        throw new BadRequestException(`El producto "${item.slug}" ya no está disponible`);
      }
      if (item.qty < product.minQty) {
        throw new BadRequestException(
          `"${product.name}" se pide de a ${product.minQty} como mínimo`,
        );
      }

      // Personalización: solo en productos `custom`, y la foto se verifica
      // contra el almacenamiento antes de aceptarla (prefijo + HeadObject).
      const quierePersonalizar =
        item.customNote != null || item.customImageKey != null || item.customFields != null;
      if (quierePersonalizar && !product.custom) {
        throw new BadRequestException(`"${product.name}" no admite personalización`);
      }
      // Obligatoria = la NOTA: es el dato con el que se fabrica la pieza, así que una foto
      // no la reemplaza. Va antes de la foto para no consultar R2 por un pedido que no entra.
      if (exigePersonalizacion(product) && !item.customNote?.trim()) {
        throw new BadRequestException(
          `Falta la personalización de "${product.name}": escríbela para poder pedirlo`,
        );
      }
      const campos = camposPublicables(product);
      if (campos.length && item.customNote?.trim()) {
        throw new BadRequestException(
          `"${product.name}" se personaliza con sus campos. Recarga la página y complétalos.`,
        );
      }
      const { errores, datos } = revisarCampos(campos, item.options, item.customFields ?? {});
      const [error] = Object.values(errores);
      if (error) throw new BadRequestException(`"${product.name}": ${error}`);
      if (item.customImageKey && !product.customPhoto) {
        throw new BadRequestException(`"${product.name}" no lleva foto`);
      }
      let customImageKey: string | undefined;
      if (item.customImageKey) {
        const prefijo = `${organizationId}/custom-uploads/`;
        const objeto = item.customImageKey.startsWith(prefijo)
          ? await this.storage.head(item.customImageKey)
          : null;
        const tipoOk =
          !!objeto?.contentType &&
          (STORE_IMAGE_MIME_TYPES as readonly string[]).includes(objeto.contentType);
        const tamOk = !!objeto && (objeto.contentLength ?? 0) <= STORE_IMAGE_MAX_BYTES;
        if (!objeto || !tipoOk || !tamOk) {
          throw new BadRequestException('La foto no es válida o no se subió correctamente');
        }
        customImageKey = item.customImageKey;
      }

      let unitPrice = Number(product.priceUsd);
      // Los recargos se llevan APARTE, además de sumarse al unitario: un tramo por
      // precio fijo reemplaza al precio de lista y los recargos se cobran encima. Sin
      // separarlos, a partir del tramo el tamaño grande saldría gratis.
      let recargos = 0;
      const chosen: Record<string, string> = {};

      // Un grupo que la ficha NO tiene se rechaza, no se ignora. Ignorarlo
      // parece más amable, pero si el nombre llega apenas distinto (una ñ mal
      // codificada, un grupo renombrado mientras el cliente tenía la página
      // abierta) el recargo desaparece sin que nadie se entere: la ficha diría
      // $25.50 y el pedido llegaría en $24. Mejor un error claro que un precio
      // equivocado en silencio.
      const conocidos = new Set(product.optionGroups.map((g) => g.name));
      for (const nombre of Object.keys(item.options)) {
        if (!conocidos.has(nombre)) {
          throw new BadRequestException(
            `"${product.name}" no tiene la opción "${nombre}". Recarga la página y prueba de nuevo.`,
          );
        }
      }

      for (const group of product.optionGroups) {
        const value = item.options[group.name];
        if (value === undefined) {
          if (group.required) {
            throw new BadRequestException(`Falta elegir "${group.name}" en "${product.name}"`);
          }
          continue;
        }
        const option = group.options.find((o) => o.value === value);
        if (!option) {
          throw new BadRequestException(
            `La opción "${value}" no existe en "${group.name}" de "${product.name}"`,
          );
        }
        chosen[group.name] = option.value;
        recargos += Number(option.priceDeltaUsd);
        unitPrice += Number(option.priceDeltaUsd);
      }

      // Tramos de precio por cantidad (mayoreo): el precio del tramo lo decide el
      // SERVIDOR, nunca el cliente. Un tramo puede venir por porcentaje (la forma vieja,
      // que sigue viva en fichas publicadas) o por precio unitario fijo.
      const tiers = Array.isArray(product.priceTiers)
        ? (product.priceTiers as StorePriceTier[])
        : [];
      unitPrice = precioConTramos(unitPrice, item.qty, tiers, recargos);

      return {
        slug: product.slug,
        description: product.name,
        quantity: item.qty,
        options: chosen,
        unitPrice: Number(unitPrice.toFixed(4)),
        ...(item.customNote ? { customNote: item.customNote } : {}),
        ...(datos.length ? { customFields: datos } : {}),
        ...(customImageKey ? { customImageKey } : {}),
      };
      }),
    );
  }

  // ===================== Lado del panel (con sesión) =====================

  /**
   * Pasa las líneas a la forma que ve el panel: la foto de personalización sale
   * como URL pública, NUNCA como clave de R2 (lista blanca, igual que el resto
   * de la API). La `customNote` sí viaja tal cual (React la escapa al mostrarla).
   */
  private serializeRequest<T extends { lines: unknown }>(request: T) {
    const lines = (Array.isArray(request.lines) ? request.lines : []).map(
      (l: Record<string, unknown>) => {
        const { customImageKey, ...resto } = l;
        return customImageKey
          ? { ...resto, customImageUrl: this.storage.publicUrl(customImageKey as string) }
          : resto;
      },
    );
    return { ...request, lines };
  }

  /** Las claves de R2 de las fotos de una solicitud (para limpiarlas al descartar). */
  private clavesDeFoto(request: { lines: unknown }): string[] {
    return (Array.isArray(request.lines) ? request.lines : [])
      .map((l: Record<string, unknown>) => l.customImageKey as string | undefined)
      .filter((k): k is string => !!k);
  }

  async list(organizationId: string, status?: StoreRequestStatus) {
    const rows = await this.prisma.storeRequest.findMany({
      where: { organizationId, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' },
      include: {
        client: { select: { id: true, name: true } },
        order: { select: { id: true, code: true, status: true } },
      },
    });
    return rows.map((r) => this.serializeRequest(r));
  }

  /** Cuántas quedan sin revisar (para la insignia del menú). */
  async pendingCount(organizationId: string) {
    const pending = await this.prisma.storeRequest.count({
      where: { organizationId, status: 'NEW' },
    });
    return { pending };
  }

  /** Versión CRUDA (con la clave de la foto), para uso interno (confirmar,
   *  descartar, borrar). El panel ve la versión serializada de `get`. */
  private async getRaw(organizationId: string, id: string) {
    const request = await this.prisma.storeRequest.findFirst({
      where: { id, organizationId },
      include: {
        client: { select: { id: true, name: true } },
        order: { select: { id: true, code: true, status: true } },
      },
    });
    if (!request) throw new NotFoundException('Solicitud no encontrada');
    return request;
  }

  async get(organizationId: string, id: string) {
    return this.serializeRequest(await this.getRaw(organizationId, id));
  }

  /**
   * Confirmar: recién acá la solicitud toca el negocio.
   *
   * - Enlaza con el contacto que ya tenga ese teléfono, o crea uno nuevo. Es lo
   *   que da el historial por cliente sin necesidad de cuentas ni contraseñas.
   * - Crea el pedido con las líneas que calculó el servidor, en `QUOTED` y con
   *   `originChannel: STORE` para que la atribución por campaña lo vea.
   * - Una solicitud A MEDIDA se convierte igual en pedido, pero SIN líneas: no
   *   tiene precio todavía. La descripción va a las notas y el dueño la cotiza.
   *   No puede ser un `Quote` porque un presupuesto exige el snapshot completo
   *   del `CalcInput`, y "quiero un llavero con mi logo" no lo tiene.
   */
  async confirm(organizationId: string, id: string) {
    const request = await this.getRaw(organizationId, id);
    if (request.status !== 'NEW') {
      throw new BadRequestException('Esta solicitud ya fue revisada');
    }

    return this.prisma.$transaction(async (tx) => {
      const phoneKey = request.customerPhoneKey;
      // Se busca por el teléfono normalizado, pero comparando contra los
      // contactos de ESTA organización: el CRM no se cruza entre negocios.
      const candidates = await tx.client.findMany({
        where: { organizationId, phone: { not: null } },
        select: { id: true, phone: true },
      });
      const match = phoneKey
        ? candidates.find((c) => normalizePhone(c.phone ?? '') === phoneKey)
        : undefined;

      const clientId =
        match?.id ??
        (
          await tx.client.create({
            data: {
              organizationId,
              name: request.customerName,
              phone: request.customerPhone,
              notes: 'Alta automática desde un pedido de la tienda.',
            },
            select: { id: true },
          })
        ).id;

      const last = await tx.order.findFirst({
        where: { organizationId },
        orderBy: { code: 'desc' },
        select: { code: true },
      });

      const notes = [
        request.kind === 'CUSTOM' ? `Pieza a medida: ${request.description ?? ''}`.trim() : '',
        request.customerNote ? `Nota del cliente: ${request.customerNote}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const order = await tx.order.create({
        data: {
          organizationId,
          clientId,
          code: (last?.code ?? 0) + 1,
          status: 'QUOTED',
          notes: notes || null,
          lines: toOrderLines(request.lines) as unknown as Prisma.InputJsonValue,
          originChannel: 'STORE',
        },
        select: { id: true, code: true },
      });

      await tx.storeRequest.update({
        where: { id: request.id },
        data: {
          status: 'CONFIRMED',
          reviewedAt: new Date(),
          clientId,
          orderId: order.id,
        },
      });

      return { ok: true, orderId: order.id, orderCode: order.code, clientId };
    });
  }

  /** Descartar: spam o pruebas. No crea nada; queda el registro de que se vio.
   *  Sus fotos de personalización ya no sirven: se limpian de R2. */
  async discard(organizationId: string, id: string) {
    const request = await this.getRaw(organizationId, id);
    if (request.status !== 'NEW') {
      throw new BadRequestException('Esta solicitud ya fue revisada');
    }
    await this.prisma.storeRequest.update({
      where: { id: request.id },
      data: { status: 'DISCARDED', reviewedAt: new Date() },
    });
    await this.limpiarFotos(this.clavesDeFoto(request));
    return { ok: true };
  }

  async remove(organizationId: string, id: string) {
    const request = await this.getRaw(organizationId, id);
    await this.prisma.storeRequest.delete({ where: { id } });
    await this.limpiarFotos(this.clavesDeFoto(request));
    return { ok: true };
  }

  /** Borra las fotos de R2 (mejor esfuerzo): el estado de la solicitud ya cambió,
   *  un archivo huérfano no justifica fallar la acción. */
  private async limpiarFotos(keys: string[]) {
    for (const key of keys) {
      try {
        await this.storage.remove(key);
      } catch {
        // Huérfano tolerable; la solicitud ya quedó descartada/borrada.
      }
    }
  }
}

/**
 * Pasa los renglones de la bandeja al formato de línea de PEDIDO
 * (`{description, quantity, unit, unitPrice}`, ver `shared/calc/order.ts`).
 *
 * Las opciones y la nota de personalización se meten DENTRO de la descripción a
 * propósito: el pedido y su nota de entrega solo muestran la descripción, así
 * que dejarlas aparte equivalía a producir sin saber de qué color ni qué pidió
 * el cliente. Los CAMPOS sí tienen lugar propio en la línea, un renglón cada uno. (La FOTO no se copia al pedido: se ve en la bandeja.)
 */
function toOrderLines(lines: unknown): OrderLine[] {
  if (!Array.isArray(lines)) return [];
  return (lines as PricedLine[]).map((l) => {
    const extra = [
      Object.entries(l.options ?? {})
        .map(([k, v]) => `${k}: ${v}`)
        .join(' · '),
      l.customNote ? `Nota: ${l.customNote}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return {
      description: extra ? `${l.description} (${extra})` : l.description,
      quantity: l.quantity,
      unit: 'u',
      unitPrice: l.unitPrice,
      ...(l.customFields?.length ? { customFields: l.customFields } : {}),
    };
  });
}
