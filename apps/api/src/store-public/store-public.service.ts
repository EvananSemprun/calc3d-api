import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { categoriasParaColecciones, productosParaColecciones } from '../common/catalogo-de-colecciones';
import { ExchangeRatesService } from '../exchange-rates/exchange-rates.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { businessDateKey, camposPublicables, coleccionEnVentana, coleccionVigente, esNuevo, exigePersonalizacion, resolverColeccion, type StoreCustomField } from '@calc3d/shared';
import { activeSale, type SaleWindow } from './active-sale';

/**
 * Cara PÚBLICA del catálogo: lo único del sistema que se sirve SIN sesión.
 *
 * Dos reglas que no se negocian acá:
 *
 * 1. **Lista blanca de campos.** Cada respuesta se arma campo por campo, nunca
 *    devolviendo la fila de Prisma. Un `include` nuevo en el futuro no puede
 *    filtrar `costAtPublish`, `productId`, `quoteId` ni `organizationId` porque
 *    no hay ningún camino por el que salgan.
 * 2. **La organización la fija el servidor.** Sin sesión no hay `organizationId`,
 *    así que sale de `STORE_ORGANIZATION_ID`. Jamás de un parámetro del cliente:
 *    eso sería un listado de datos de cualquier organización a pedido.
 */

interface PublicOption {
  value: string;
  priceDeltaUsd: number;
  swatchHex: string | null;
  /**
   * Días de entrega PROPIOS de esta opción. `null` = no cambia el plazo y manda el del
   * producto; NO es 0, que sería prometer entrega el mismo día. La ficha muestra el
   * MAYOR de las opciones elegidas.
   */
  leadTimeDays: number | null;
  /** Fotos propias de este color (solo las tienen las opciones del grupo que
   *  define la foto). Vacío = la ficha usa la galería base. */
  images: PublicImage[];
}

interface PublicOptionGroup {
  name: string;
  required: boolean;
  /** true en el grupo cuyas opciones definen la galería de la ficha. */
  drivesPhoto: boolean;
  options: PublicOption[];
}

interface PublicImage {
  url: string;
  alt: string | null;
  width: number | null;
  height: number | null;
}

interface PublicCategory {
  name: string;
  slug: string;
}

/** Nodo del árbol de categorías, en lista plana: la madre viaja como SLUG (el id
 *  es interno). Para armar el árbol con `arbolDeCategorias` (shared) hay que mapear cada
 *  nodo a `CategoriaPlana`: `id: slug`, `parentId: parentSlug`, `position: el índice` en la
 *  lista. NO se exponen `id` ni `position` reales: la lista blanca los prohíbe. */
interface PublicCategoryNode extends PublicCategory {
  parentSlug: string | null;
}

/** Una fila de la ficha técnica. */
interface PublicSpec {
  label: string;
  value: string;
}

/** Muestra de color para la tarjeta (la vitrina filtra por color). */
interface PublicSwatch {
  value: string;
  swatchHex: string;
}

/** Tarjeta de la vitrina: lo mínimo para listar. */
interface PublicProductCard {
  slug: string;
  name: string;
  kind: 'PHYSICAL' | 'SERVICE';
  summary: string | null;
  priceUsd: number;
  compareAtUsd: number | null;
  /**
   * Tramos de precio por cantidad (mayoreo), para mostrar y recalcular en la tienda.
   * DOS formas, y viaja SOLO la que el tramo tiene (ver `tramoPublico`).
   */
  priceTiers: ({ minQty: number } & ({ unitPriceUsd: number } | { discountPct: number }))[];
  leadTimeDays: number | null;
  minQty: number;
  material: string | null;
  badge: string | null;
  custom: boolean;
  /** true = no se puede pedir sin escribir la personalización. */
  customRequired: boolean;
  /** Ejemplo para el cuadro de personalización; null = el genérico de la tienda. */
  customHint: string | null;
  /** Campos que reemplazan al cuadro; [] = el cuadro único. */
  customFields: StoreCustomField[];
  /** El cliente puede agregar una foto. */
  customPhoto: boolean;
  category: PublicCategory | null;
  image: PublicImage | null;
  /** Colores disponibles, para las muestras y el filtro de la vitrina. */
  colors: PublicSwatch[];
  /** true si hay que elegir algo antes de pedirlo: la vitrina manda a la ficha
   *  en vez de agregar a ciegas y cotizar un precio que no corresponde. */
  requiresOptions: boolean;
  /**
   * Insignia «Nuevo», DERIVADA de cuándo se publicó la ficha (`esNuevo` de shared).
   *
   * ⚠️ Se calcula al responder, y la tienda la hornea en su build porque es estática:
   * una ficha deja de ser nueva recién cuando el sitio se reconstruye. Decidido y
   * aceptado por el dueño el 2026-11-08 — en la práctica se corrige solo, porque
   * publicar un producto reconstruye la tienda y recalcula a todas.
   */
  nuevo: boolean;
}

/** Ficha completa. */
interface PublicProductDetail extends Omit<PublicProductCard, 'image'> {
  description: string | null;
  specs: PublicSpec[];
  images: PublicImage[];
  optionGroups: PublicOptionGroup[];
}

/**
 * Un trabajo entregado, como lo ve la tienda. Lista blanca: ni id, ni clave de R2, ni
 * posición, ni el id del producto (viaja su SLUG, y solo si está publicado).
 */
interface PublicTrabajo {
  titulo: string;
  paraQuien: string | null;
  frase: string | null;
  imageUrl: string;
  /** Adónde lleva «Quiero uno así». null = sin producto: la tienda ofrece cotizar. */
  productSlug: string | null;
}

interface PublicBanner {
  /** DÓNDE se muestra. No confundir con `linkType`, que es adónde lleva. */
  kind: 'HERO' | 'TEXTO' | 'CATEGORIA';
  title: string;
  subtitle: string | null;
  /** El arte al costado del texto. null en los de TEXTO: no tienen imagen. */
  imageUrl: string | null;
  /**
   * EL FONDO del hero, a todo el ancho detrás del texto. Solo en HERO; null en el resto
   * y en los de portada que no lo cargaron.
   *
   * ⚠️ **Guardar un campo y PUBLICARLO son dos cambios.** Este repo ya pagó esa lección
   * con los tramos de precio: el panel aprendió a guardarlos, los tests quedaron verdes
   * y esta proyección —que es la que ve la tienda— nunca se tocó, así que durante un día
   * la ficha mostró un precio y el servidor cobró otro.
   */
  backgroundUrl: string | null;
  /** Solo en CATEGORIA: el slug de la categoría donde se muestra. */
  categorySlug: string | null;
  linkType: 'NONE' | 'CATEGORY' | 'PRODUCT' | 'URL';
  linkValue: string | null;
}

/**
 * Adónde lleva el «Ver todo» de la colección. Viaja por SLUG (nunca un id interno) y
 * `NONE` lleva `valor: null`.
 */
interface PublicVerTodo {
  tipo: 'NONE' | 'CATEGORIA' | 'COLECCION';
  valor: string | null;
}

/** Una colección de la tienda, ya resuelta. */
interface PublicColeccion {
  /** Su enlace público (`/coleccion/<slug>/`). Un id interno no sale nunca. */
  slug: string;
  titulo: string;
  subtitulo: string | null;
  verTodo: PublicVerTodo;
  productos: PublicProductCard[];
}

/** Campos de la fila de Prisma que alimentan la tarjeta. */
interface CardRow {
  slug: string;
  name: string;
  kind: 'PHYSICAL' | 'SERVICE';
  summary: string | null;
  priceUsd: unknown;
  compareAtUsd: unknown;
  priceTiers: unknown;
  leadTimeDays: number | null;
  minQty: number;
  material: string | null;
  badge: string | null;
  custom: boolean;
  customRequired: boolean;
  customHint: string | null;
  customFields: unknown;
  customPhoto: boolean;
  publishedAt: Date | null;
  category: PublicCategory | null;
}

interface ImageRow {
  key: string;
  alt: string | null;
  width: number | null;
  height: number | null;
}

/** Galería BASE: solo las fotos de nivel producto. Las de una opción (color) salen
 *  por su opción; sin este filtro la foto de la tarjeta podía ser la de un color. */
const GALERIA_BASE = { optionId: null } as const;

/** Consulta de la tarjeta: la categoría, UNA foto base y los grupos de opciones. */
function includeTarjeta() {
  return {
    category: { select: { name: true, slug: true } },
    images: { where: GALERIA_BASE, orderBy: { position: 'asc' as const }, take: 1 },
    // TODOS los grupos con todas sus opciones, no solo el de color: no se filtra
    // por nombre. La tarjeta los lee para los colores y `requiresOptions`.
    optionGroups: {
      orderBy: { position: 'asc' as const },
      include: { options: { orderBy: { position: 'asc' as const } } },
    },
  };
}

/** Consulta de la ficha: la galería base entera y las fotos de cada opción. */
function includeFicha() {
  return {
    category: { select: { name: true, slug: true } },
    images: { where: GALERIA_BASE, orderBy: { position: 'asc' as const } },
    optionGroups: {
      orderBy: { position: 'asc' as const },
      include: {
        options: {
          orderBy: { position: 'asc' as const },
          include: { images: { orderBy: { position: 'asc' as const } } },
        },
      },
    },
  };
}

type TramoGuardado = { minQty?: unknown; discountPct?: unknown; unitPriceUsd?: unknown };

/**
 * Un tramo de mayoreo, saneado para la tienda.
 *
 * **DOS formas y hay que respetar las dos**: `unitPriceUsd` es el precio unitario fijo
 * (la nueva, la única que permite un precio redondo) y `discountPct` el descuento (la
 * vieja, que NO se puede retirar porque hay fichas publicadas guardadas así).
 *
 * ⚠️ **La clave que no corresponde se OMITE; nunca viaja en `null`.** `precioConTramos`
 * —acá en shared y reimplementado en la tienda— pregunta `unitPriceUsd !== undefined`:
 * un `null` PASA esa guarda y el tramo pasaría a valer 0.
 *
 * ⚠️ **Y nunca sale un `NaN`.** Así se rompió el 2026-11-08: este mapeo armaba
 * `{ minQty, discountPct }` a mano, `Number(undefined)` daba NaN y en JSON viajaba como
 * `null`, así que la tienda mostraba el precio de lista en todos los tramos mientras el
 * servidor cobraba el del tramo (lo lee de la base, no de acá).
 */
function tramoPublico(t: TramoGuardado) {
  const minQty = Number(t.minQty);
  if (t.unitPriceUsd != null) return { minQty, unitPriceUsd: Number(t.unitPriceUsd) };
  // Un tramo sin ninguna de las dos está corrupto: degrada a "sin descuento", que es
  // el lado seguro, en vez de publicar un NaN.
  return { minQty, discountPct: Number(t.discountPct ?? 0) };
}

@Injectable()
export class StorePublicService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly rates: ExchangeRatesService,
    private readonly storage: ObjectStorageService,
  ) {}

  /** Organización que publica la tienda. Del entorno, nunca del cliente. */
  private get organizationId(): string {
    const id = this.config.get<string>('STORE_ORGANIZATION_ID');
    if (!id) {
      throw new ServiceUnavailableException('La tienda no está configurada');
    }
    return id;
  }

  /** Datos del negocio que la tienda necesita para su cabecera y el botón de WhatsApp. */
  async info() {
    const organizationId = this.organizationId;
    const [org, settings] = await Promise.all([
      this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: { name: true },
      }),
      this.prisma.settings.findUnique({
        where: { organizationId },
        select: { businessPhone: true, currency: true, defaultRateLabel: true },
      }),
    ]);
    if (!org) throw new NotFoundException('Tienda no encontrada');

    return {
      businessName: org.name,
      // Se publica a propósito: es el canal de pedido de la tienda.
      whatsappPhone: settings?.businessPhone ?? null,
      currency: settings?.currency ?? 'USD',
      // Tasa VIGENTE para mostrar bolívares. El motor no convierte: esto es
      // presentación, y la tienda multiplica el precio USD por acá.
      rate: await this.currentRate(organizationId, settings?.defaultRateLabel ?? null),
      // Si el servidor puede recibir fotos: la tienda esconde el cargador de
      // personalización cuando R2 no está configurado, en vez de ofrecer una
      // subida que va a fallar.
      storageReady: this.storage.configured,
    };
  }

  async categories(): Promise<{ categories: PublicCategoryNode[] }> {
    const rows = await this.prisma.storeCategory.findMany({
      where: { organizationId: this.organizationId },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      select: { name: true, slug: true, parent: { select: { slug: true } } },
    });
    // Lista blanca: ni `id` ni `parentId` salen; la ruta pública se arma con slugs.
    return {
      categories: rows.map((c) => ({ name: c.name, slug: c.slug, parentSlug: c.parent?.slug ?? null })),
    };
  }

  /** Banners del carrusel: solo los visibles, en el orden del panel. Lista
   *  blanca explícita — nunca sale id, clave de R2 ni la organización.
   *
   *  Un destino CATEGORY/PRODUCT que se borró u ocultó DESPUÉS de crear el banner
   *  dejaría un "Ver más" roto (el `assertLink` del admin valida solo al escribir).
   *  Acá se degrada ese destino a NONE en vez de publicar un enlace muerto. */
  async banners(): Promise<{ banners: PublicBanner[] }> {
    const organizationId = this.organizationId;
    const rows = await this.prisma.storeBanner.findMany({
      where: { organizationId, visible: true },
      orderBy: { position: 'asc' },
      include: { category: { select: { slug: true } } },
    });

    const catSlugs = rows.filter((b) => b.linkType === 'CATEGORY' && b.linkValue).map((b) => b.linkValue as string);
    const prodSlugs = rows.filter((b) => b.linkType === 'PRODUCT' && b.linkValue).map((b) => b.linkValue as string);
    const [cats, prods] = await Promise.all([
      catSlugs.length
        ? this.prisma.storeCategory.findMany({ where: { organizationId, slug: { in: catSlugs } }, select: { slug: true } })
        : Promise.resolve([] as { slug: string }[]),
      prodSlugs.length
        ? this.prisma.storeProduct.findMany({ where: { organizationId, slug: { in: prodSlugs }, visible: true }, select: { slug: true } })
        : Promise.resolve([] as { slug: string }[]),
    ]);
    const catOk = new Set(cats.map((c) => c.slug));
    const prodOk = new Set(prods.map((p) => p.slug));

    return {
      // ⚠️ Un banner de CATEGORIA sin categoría no se devuelve: no hay página donde
      // mostrarlo. Mismo criterio que degradar un destino colgado, pero acá no alcanza
      // con degradar — el banner entero no tiene dónde ir.
      banners: rows
        .filter((b) => b.kind !== 'CATEGORIA' || !!b.category)
        .map((b) => {
        const vivo =
          b.linkType === 'CATEGORY' ? catOk.has(b.linkValue ?? '')
          : b.linkType === 'PRODUCT' ? prodOk.has(b.linkValue ?? '')
          : true; // NONE y URL no dependen del catálogo
        return {
          kind: b.kind,
          title: b.title,
          subtitle: b.subtitle,
          imageUrl: b.imageKey ? this.storage.publicUrl(b.imageKey) : null,
          backgroundUrl: b.backgroundKey ? this.storage.publicUrl(b.backgroundKey) : null,
          categorySlug: b.category?.slug ?? null,
          linkType: vivo ? b.linkType : 'NONE',
          linkValue: vivo ? b.linkValue : null,
        };
      }),
    };
  }

  /**
   * Trabajos entregados: solo los visibles, en el orden del panel.
   *
   * Un producto que se ocultó o se borró DESPUÉS de asignarlo no se enlaza: el trabajo
   * sale igual, con `productSlug: null`, y la tienda ofrece cotizar algo así. Publicar
   * el slug de un borrador llevaría a una ficha que responde «no disponible».
   */
  async trabajos(): Promise<{ trabajos: PublicTrabajo[] }> {
    const organizationId = this.organizationId;
    const rows = await this.prisma.storeTrabajo.findMany({
      where: { organizationId, visible: true },
      orderBy: { position: 'asc' },
      include: { product: { select: { slug: true, visible: true } } },
    });
    return {
      trabajos: rows.map((t) => ({
        titulo: t.titulo,
        paraQuien: t.paraQuien,
        frase: t.frase,
        imageUrl: this.storage.publicUrl(t.imageKey),
        productSlug: t.product?.visible ? t.product.slug : null,
      })),
    };
  }

  /**
   * La colección de la portada, EN VIVO. `{ coleccion: null }` si no hay ninguna vigente.
   *
   * ⚠️ `null` y NO una lista vacía: el día uno no existe ninguna colección y la portada tiene
   * que verse como siempre, con «Destacados». Quien decide qué mostrar en ese caso es la
   * tienda (ahí vive `destacadosDe`); si esto publicara `productos: []` la portada quedaría
   * hueca sin ningún error. Misma forma que `sale()`.
   *
   * ⚠️ Qué colección vale y qué productos entran lo deciden `coleccionVigente` y
   * `resolverColeccion` de shared: son las MISMAS que llama la vista previa del panel. Acá
   * no se resuelve nada por cuenta propia, o el dueño aprobaría una portada y saldría otra.
   *
   * ⚠️ El «hoy» es el día de NEGOCIO (Caracas), no el del servidor, que corre en UTC.
   *
   * ⚠️ SIN tope de productos, a propósito: una colección se cura a mano, así que es chica por
   * construcción. Un tope acá sería una SEGUNDA constante que puede separarse de la de la
   * tienda (`TOPE_DESTACADOS`), y esa divergencia es peor que el payload. Si alguna vez una
   * colección crece, el arreglo es un tope con UNA sola constante compartida.
   */
  async coleccion(): Promise<{ coleccion: PublicColeccion | null }> {
    const organizationId = this.organizationId;
    // Solo la principal puede ser la de la portada: no hace falta traer las demás.
    const filas = await this.prisma.storeCollection.findMany({
      where: { organizationId, esPrincipal: true },
      include: { items: true, exclusions: true },
    });
    const vigente = coleccionVigente(filas.map(conVentana), businessDateKey(new Date()));
    if (!vigente) return { coleccion: null };
    return { coleccion: await this.armarColeccion(organizationId, vigente, await this.catalogoDeColecciones(organizationId)) };
  }

  /**
   * Una colección por su enlace (`/coleccion/<slug>/`): título, subtítulo y los productos
   * resueltos. 404 si no existe, está oculta o está FUERA DE SU VENTANA.
   *
   * ⚠️ 404 y no «mostrarla igual»: una colección vencida o apagada que siguiera abierta por
   * URL sería una portada fantasma (una promo de Navidad en febrero) y contradiría al
   * «Ver todo», que ya degrada a NONE cuando su destino no vale. Es lo mismo que hace
   * `bySlug` con un producto oculto. Cualquier colección visible y en ventana se sirve, sea
   * o no la principal: el «Ver todo» puede apuntar a una que no lo es.
   */
  async coleccionPorSlug(slug: string): Promise<PublicColeccion> {
    const organizationId = this.organizationId;
    const fila = await this.prisma.storeCollection.findFirst({
      where: { organizationId, slug, visible: true },
      include: { items: true, exclusions: true },
    });
    if (!fila || !coleccionEnVentana(conVentana(fila), businessDateKey(new Date()))) {
      throw new NotFoundException('Colección no encontrada');
    }
    return this.armarColeccion(organizationId, fila, await this.catalogoDeColecciones(organizationId));
  }

  /** Las colecciones que tienen página hoy (visibles y en ventana), para que la tienda arme
   *  una por una en el build con UNA sola petición. */
  async colecciones(): Promise<{ colecciones: PublicColeccion[] }> {
    const organizationId = this.organizationId;
    const filas = await this.prisma.storeCollection.findMany({
      where: { organizationId, visible: true },
      orderBy: [{ createdAt: 'asc' }],
      include: { items: true, exclusions: true },
    });
    const hoy = businessDateKey(new Date());
    const vigentes = filas.filter((f) => coleccionEnVentana(conVentana(f), hoy));
    if (vigentes.length === 0) return { colecciones: [] };
    const catalogo = await this.catalogoDeColecciones(organizationId);
    return { colecciones: await Promise.all(vigentes.map((f) => this.armarColeccion(organizationId, f, catalogo))) };
  }

  /** Lo que `resolverColeccion` necesita: el catálogo VISIBLE (en el orden de la tienda) y
   *  las categorías planas con su madre. */
  private async catalogoDeColecciones(organizationId: string) {
    const [categorias, productos] = await Promise.all([
      this.prisma.storeCategory.findMany(categoriasParaColecciones(organizationId)),
      this.prisma.storeProduct.findMany({
        ...productosParaColecciones(organizationId),
        include: includeTarjeta(),
      }),
    ]);
    return { categorias, productos };
  }

  /** UNA sola lista blanca de la colección para la portada, la página y el listado. */
  private async armarColeccion(
    organizationId: string,
    c: {
      slug: string;
      titulo: string;
      subtitulo: string | null;
      verTodoTipo: string;
      verTodoValor: string | null;
      items: { categoryId: string | null; productId: string | null; position: number }[];
      exclusions: { productId: string }[];
    },
    catalogo: Awaited<ReturnType<StorePublicService['catalogoDeColecciones']>>,
  ): Promise<PublicColeccion> {
    const entran = resolverColeccion(
      c.items,
      c.exclusions.map((e) => e.productId),
      catalogo.productos,
      catalogo.categorias,
    );
    return {
      slug: c.slug,
      titulo: c.titulo,
      subtitulo: c.subtitulo,
      verTodo: await this.verTodoVivo(organizationId, c, catalogo.categorias),
      productos: entran.map((p) => this.listCard(p)),
    };
  }

  /** El «Ver todo» solo se publica si su destino EXISTE; si se borró u ocultó después de
   *  guardar la colección, degrada a NONE en vez de publicar un enlace muerto (la misma
   *  regla que los banners: el admin valida solo al escribir). Una colección destino cuenta
   *  si tiene página: visible y dentro de su ventana, igual que `coleccionPorSlug`. */
  private async verTodoVivo(
    organizationId: string,
    c: { verTodoTipo: string; verTodoValor: string | null },
    categorias: { slug: string }[],
  ): Promise<PublicVerTodo> {
    const ninguno: PublicVerTodo = { tipo: 'NONE', valor: null };
    if (!c.verTodoValor) return ninguno;
    if (c.verTodoTipo === 'CATEGORIA') {
      return categorias.some((x) => x.slug === c.verTodoValor)
        ? { tipo: 'CATEGORIA', valor: c.verTodoValor }
        : ninguno;
    }
    if (c.verTodoTipo === 'COLECCION') {
      const destino = await this.prisma.storeCollection.findFirst({
        where: { organizationId, slug: c.verTodoValor, visible: true },
        select: { slug: true, startsAt: true, endsAt: true },
      });
      return destino && coleccionEnVentana(conVentana(destino), businessDateKey(new Date()))
        ? { tipo: 'COLECCION', valor: c.verTodoValor }
        : ninguno;
    }
    return ninguno;
  }

  /** Vitrina: solo lo publicado, en el orden que fijó el dueño.
   *
   *  Dos modos, con UNA sola consulta cada uno:
   *  - tarjeta (por defecto): lo mínimo para listar.
   *  - `detalle === 'full'`: la ficha completa de cada producto, para que la tienda
   *    construya el sitio sin pedir las fichas una por una (con 1.000 productos
   *    serían 1.000 peticiones y el límite público rechazaría casi todas). Sale del
   *    mismo `include` de siempre: descripción, ficha técnica y grupos de opciones
   *    ya viajaban desde la base y se descartaban; solo se suman la galería entera
   *    y las fotos por opción. Eso agrega UNA consulta agrupada (el `include` anidado de `options.images`), no un viaje por producto. */
  async list(categorySlug?: string): Promise<{ products: PublicProductCard[] }>;
  async list(categorySlug: string | undefined, detalle: 'full'): Promise<{ products: PublicProductDetail[] }>;
  async list(
    categorySlug?: string,
    detalle?: string,
  ): Promise<{ products: PublicProductCard[] | PublicProductDetail[] }>;
  async list(
    categorySlug?: string,
    detalle?: string,
  ): Promise<{ products: PublicProductCard[] | PublicProductDetail[] }> {
    const where = {
      organizationId: this.organizationId,
      visible: true,
      // La madre incluye los productos de sus hijas; una hija, solo los suyos.
      ...(categorySlug
        ? { category: { OR: [{ slug: categorySlug }, { parent: { slug: categorySlug } }] } }
        : {}),
    };
    const orderBy = [{ position: 'asc' as const }, { createdAt: 'desc' as const }];

    if (detalle === 'full') {
      const products = await this.prisma.storeProduct.findMany({ where, orderBy, include: includeFicha() });
      return { products: products.map((p) => this.detail(p)) };
    }
    const products = await this.prisma.storeProduct.findMany({ where, orderBy, include: includeTarjeta() });
    return { products: products.map((p) => this.listCard(p)) };
  }

  /** Flash Sale: la ventana vigente + los productos en oferta. Vacío ({ sale: null })
   *  si no hay ventana activa O si ningún producto tiene compareAtUsd > priceUsd.
   *  Solo TACHA: el pedido se sigue cobrando priceUsd; acá no viaja ningún precio. */
  async sale(): Promise<{ sale: (SaleWindow & { products: PublicProductCard[] }) | null }> {
    const organizationId = this.organizationId;
    const settings = await this.prisma.settings.findUnique({
      where: { organizationId },
      select: { saleTitle: true, saleStartsAt: true, saleEndsAt: true },
    });
    const window = settings ? activeSale(settings, new Date()) : null;
    if (!window) return { sale: null };

    const rows = await this.prisma.storeProduct.findMany({
      where: { organizationId, visible: true, compareAtUsd: { not: null } },
      orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
      include: includeTarjeta(),
    });
    // Prisma no compara dos columnas; el "compareAt > price" se filtra acá.
    const products = rows
      .filter((p) => p.compareAtUsd != null && Number(p.compareAtUsd) > Number(p.priceUsd))
      .map((p) => this.listCard(p));
    if (!products.length) return { sale: null };

    return { sale: { ...window, products } };
  }

  /** Ficha por enlace. `visible` se filtra TAMBIÉN acá: si no, un borrador sería
   *  alcanzable por quien adivine o recuerde su enlace. */
  async bySlug(slug: string): Promise<PublicProductDetail> {
    const product = await this.prisma.storeProduct.findFirst({
      where: { organizationId: this.organizationId, slug, visible: true },
      include: includeFicha(),
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    return this.detail(product);
  }

  // ----- Proyecciones (la lista blanca vive acá y en ningún otro lado) -----

  /** Lo que la vitrina necesita saber de las opciones: qué colores pintar y si hay
   *  que elegir antes de pedir. UNA definición, para la tarjeta y la ficha. */
  private opciones(
    groups: { name: string; required: boolean; options: { value: string; swatchHex: string | null }[] }[],
  ) {
    return {
      colors: (groups.find((g) => /color/i.test(g.name))?.options ?? [])
        .filter((o) => o.swatchHex)
        .map((o) => ({ value: o.value, swatchHex: o.swatchHex as string })),
      requiresOptions: groups.some((g) => g.required && g.options.length > 0),
    };
  }

  /**
   * ⚠️ El «hoy» se calcula en hora de VENEZUELA, no con `new Date()` a secas: el
   * servidor corre en UTC y desde las 20:00 de Caracas ya cree que es mañana, así que
   * una ficha publicada esa noche contaría un día de más.
   */
  private esNueva(publishedAt: Date | null) {
    return esNuevo(publishedAt, businessDateKey(new Date()));
  }

  /** Tarjeta de vitrina CON imagen y colores. Única lista blanca para el listado
   *  y para el Flash Sale: no pueden divergir. */
  private listCard(
    p: CardRow & {
      images: ImageRow[];
      optionGroups: { name: string; required: boolean; options: { value: string; swatchHex: string | null }[] }[];
    },
  ): PublicProductCard {
    return {
      ...this.card(p),
      image: p.images[0] ? this.image(p.images[0]) : null,
      ...this.opciones(p.optionGroups),
    };
  }

  /** Ficha completa. Única lista blanca para `bySlug` y para el listado en modo
   *  completo: dos copias terminarían publicando formas distintas del mismo producto.
   *  Las opciones se proyectan campo por campo: las de Prisma traen `id`, `groupId`
   *  y `position`, que jamás pueden salir. */
  private detail(
    p: CardRow & {
      description: string | null;
      specs: unknown;
      images: ImageRow[];
      optionGroups: {
        name: string;
        required: boolean;
        drivesPhoto: boolean;
        options: {
          value: string;
          priceDeltaUsd: unknown;
          swatchHex: string | null;
          leadTimeDays?: number | null;
          images: ImageRow[];
        }[];
      }[];
    },
  ): PublicProductDetail {
    return {
      ...this.card(p),
      ...this.opciones(p.optionGroups),
      description: p.description,
      // La ficha técnica es libre: se sanea la forma antes de publicarla, para
      // que un JSON viejo o a medias no rompa la tienda.
      specs: Array.isArray(p.specs)
        ? (p.specs as unknown[])
            .filter((x): x is PublicSpec => !!x && typeof x === 'object' && 'label' in x && 'value' in x)
            .map((x) => ({ label: String(x.label), value: String(x.value) }))
        : [],
      images: p.images.map((img) => this.image(img)),
      optionGroups: p.optionGroups.map((g) => ({
        name: g.name,
        required: g.required,
        drivesPhoto: g.drivesPhoto,
        options: g.options.map((o) => ({
          value: o.value,
          priceDeltaUsd: Number(o.priceDeltaUsd),
          // ?? null y no `Number(...)`: las opciones creadas antes de la migración
          // llegan sin el campo, y un `Number(undefined)` sería NaN.
          leadTimeDays: o.leadTimeDays ?? null,
          swatchHex: o.swatchHex,
          images: o.images.map((img) => this.image(img)),
        })),
      })),
    };
  }

  private card(p: CardRow) {
    return {
      slug: p.slug,
      name: p.name,
      kind: p.kind,
      summary: p.summary,
      priceUsd: Number(p.priceUsd),
      compareAtUsd: p.compareAtUsd == null ? null : Number(p.compareAtUsd),
      priceTiers: Array.isArray(p.priceTiers) ? (p.priceTiers as TramoGuardado[]).map(tramoPublico) : [],
      leadTimeDays: p.leadTimeDays,
      minQty: p.minQty,
      material: p.material,
      badge: p.badge,
      custom: p.custom,
      customRequired: exigePersonalizacion(p),
      customHint: p.customHint ?? null,
      customFields: camposPublicables(p),
      customPhoto: p.custom && p.customPhoto,
      // Derivado, nunca guardado: la fecha de publicacion es el unico dato.
      nuevo: this.esNueva(p.publishedAt),
      category: p.category,
    };
  }

  private image(img: ImageRow): PublicImage {
    // Sale la URL pública, no la clave del bucket: la estructura interna del
    // almacenamiento no es asunto del cliente.
    return {
      url: this.storage.publicUrl(img.key),
      alt: img.alt,
      width: img.width,
      height: img.height,
    };
  }

  /** Tasa vigente de la moneda por defecto, o null si la tienda va solo en USD. */
  private async currentRate(organizationId: string, label: string | null) {
    if (!label) return null;
    const live = await this.rates.latest(organizationId);
    const found = live.find((r) => r.label === label);
    if (!found) return null;
    return { label: found.label, currencyCode: found.currencyCode, rate: found.rate };
  }
}

/** Las fechas de la ventana se guardan a medianoche UTC y se leen como día de negocio
 *  (`AAAA-MM-DD`): lo que esperan `coleccionVigente` y `coleccionEnVentana`. */
function conVentana<T extends { startsAt?: Date | null; endsAt?: Date | null }>(f: T) {
  const dia = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
  return { ...f, startsAt: dia(f.startsAt), endsAt: dia(f.endsAt) };
}
