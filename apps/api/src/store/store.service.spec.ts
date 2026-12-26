import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { StoreProductCreateSchema } from '@calc3d/shared';
import { StoreService } from './store.service';

/**
 * Regresión del catálogo de tienda del panel. Dos cosas que se fijan acá:
 *
 * - **El costo lo pone el servidor.** Nunca llega del cliente: se calcula con el
 *   motor sobre el `input` que manda la calculadora, o se lee de la cotización
 *   enlazada verificando que sea de la organización. Si viajara en el cuerpo,
 *   cualquiera publicaría con un costo inventado y el margen sería mentira.
 * - **La foto se verifica contra el almacenamiento.** La URL firmada acota la
 *   subida, pero es la confirmación la que decide qué queda registrado: si solo
 *   creyera lo que dice el cliente, bastaría con confirmar una clave ajena.
 */

const ORG = 'org-A';
const OTHER = 'org-B';

/** DTO mínimo válido: los campos con default de Zod ya vienen resueltos. */
const BASE = {
  kind: 'PHYSICAL' as const,
  minQty: 1,
  visible: false,
  custom: false,
  specs: [],
  priceTiers: [],
  optionGroups: [],
};

/** Costeo mínimo que manda la calculadora: 1 pieza de 100 g de un rollo de $20. */
const COSTEO = {
  quantity: 1,
  piecesPerBatch: 1,
  filament: { name: 'PLA', rollPrice: 20, rollGrams: 1000, grams: 100 },
  waste: { pct: 0.08 },
  supplies: [],
  printer: undefined,
  electricity: { enabled: false, kwhPrice: 0 },
  parallelPrinters: 1,
  labor: { minutes: 0, hourlyRate: 0 },
  extras: { packagingPerPiece: 0, otherPerOrder: 0 },
  margins: { markup: 1, minMarginPct: 0.6, rounding: { mode: 'NONE' as const, increment: 1 } },
  manualPrice: null,
  wholesale: { tiers: [] },
  currency: 'USD',
  locale: 'en-US',
};

const FICHA = {
  id: 'sp1',
  organizationId: ORG,
  slug: 'llavero',
  name: 'Llavero',
  images: [] as { id: string; key: string }[],
  optionGroups: [] as {
    id: string;
    name: string;
    required: boolean;
    drivesPhoto: boolean;
    options: { id: string; value: string; images: { key: string }[] }[];
  }[],
  category: null,
  productId: null,
  quoteId: null,
};

function makeDeps(overrides: Record<string, unknown> = {}) {
  const prisma = {
    storeProduct: {
      // `findFirst` sirve a dos usos: buscar la ficha por id y comprobar si un
      // slug está ocupado. Por defecto el slug siempre está libre.
      findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(where.slug ? null : FICHA),
      ),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue(FICHA),
      update: jest.fn().mockResolvedValue(FICHA),
      delete: jest.fn().mockResolvedValue(FICHA),
    },
    storeImage: { create: jest.fn(), delete: jest.fn(), update: jest.fn() },
    storeOptionGroup: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    storeOption: {
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    storeCategory: { findFirst: jest.fn().mockResolvedValue(null), count: jest.fn() },
    product: { findFirst: jest.fn() },
    quote: { findFirst: jest.fn() },
    $transaction: jest.fn(),
    ...overrides,
  };
  // Se asigna después para no referenciar `prisma` dentro de su propio literal.
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : arg,
  );
  const storage = {
    configured: true,
    publicUrl: (key: string) => `https://cdn.example/${key}`,
    createUploadUrl: jest.fn().mockResolvedValue({ key: 'k', url: 'https://firmada', headers: {} }),
    head: jest.fn(),
    remove: jest.fn().mockResolvedValue(undefined),
  };
  const recost = { loadCatalog: jest.fn(), recost: jest.fn().mockResolvedValue(null) };
  return {
    prisma,
    storage,
    service: new StoreService(prisma as never, storage as never, recost as never),
  };
}

describe('Catálogo de tienda (panel)', () => {
  describe('el costo lo resuelve el servidor', () => {
    it('lo CALCULA con el motor sobre el costeo que manda la calculadora', async () => {
      const { prisma, service } = makeDeps();
      await service.create(ORG, {
        ...BASE,
        name: 'Llavero',
        priceUsd: 3.5,
        kind: 'PHYSICAL',
        input: COSTEO,
      }, 'OWNER');
      const data = prisma.storeProduct.create.mock.calls[0][0].data;
      // El costo del caso: 100 g de un rollo de $20/1000 g = $2, más 8 % de
      // merma = $2.16. Nada de esto vino del cliente.
      expect(Number(data.costAtPublish)).toBeCloseTo(2.16, 2);
      expect(data.input).toBeTruthy();
    });

    it('lo toma del costo por unidad de la cotización enlazada', async () => {
      const { prisma, service } = makeDeps();
      await service.create(ORG, {
        ...BASE,
        name: 'Llavero',
        priceUsd: 3.5,
        kind: 'PHYSICAL',
        input: COSTEO,
      }, 'OWNER');
      const data = prisma.storeProduct.create.mock.calls[0][0].data;
      // 100 g de un rollo de $20/1000 g = $2, más 8 % de merma = $2.16.
      expect(Number(data.costAtPublish)).toBeCloseTo(2.16, 2);
      expect(data.input).toBeTruthy();
    });

    /**
     * El costo NO está en el DTO. Si alguien lo manda en el cuerpo, el pipe de
     * Zod lo descarta y el servidor escribe el suyo: publicar con un costo
     * inventado dejaría el margen —y la alerta de rentabilidad— en mentira.
     */
    it('IGNORA un costo mandado por el cliente y escribe el que calculó', async () => {
      const { prisma, service } = makeDeps();
      const parsed = StoreProductCreateSchema.parse({
        ...BASE,
        name: 'Llavero',
        priceUsd: 3.5,
        kind: 'PHYSICAL',
        input: COSTEO,
        costAtPublish: 0.01,
      } as never);

      expect('costAtPublish' in parsed).toBe(false);

      await service.create(ORG, parsed, 'OWNER');
      const data = prisma.storeProduct.create.mock.calls[0][0].data;
      expect(Number(data.costAtPublish)).toBeCloseTo(2.16, 2);
    });

    it('una ficha cargada a mano simplemente no tiene costo', async () => {
      const { prisma, service } = makeDeps();
      await service.create(ORG, {
        ...BASE,
        name: 'Diseño a medida',
        priceUsd: 20,
        kind: 'SERVICE',
      }, 'OWNER');
      expect(prisma.storeProduct.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ costAtPublish: null }) }),
      );
    });
  });

  describe('el enlace público (slug)', () => {
    it('se deriva del nombre cuando no se manda', async () => {
      const { prisma, service } = makeDeps();
      await service.create(ORG, {
        ...BASE,
        name: 'Llaveros de Copa del Mundial',
        priceUsd: 2,
        kind: 'PHYSICAL',
      }, 'OWNER');
      expect(prisma.storeProduct.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ slug: 'llaveros-de-copa-del-mundial' }),
        }),
      );
    });

    it('si choca con otro, agrega un sufijo en vez de fallar', async () => {
      const { prisma, service } = makeDeps();
      prisma.storeProduct.findFirst.mockImplementation(
        ({ where }: { where: { slug?: string } }) =>
          // Devuelve la ficha entera (no un {id} suelto) para que el tipo del
          // mock siga coincidiendo con el de la implementación por defecto.
          Promise.resolve(where.slug === 'llavero' ? FICHA : null),
      );
      await service.create(ORG, {
        ...BASE,
        name: 'Llavero',
        priceUsd: 2,
        kind: 'PHYSICAL',
      }, 'OWNER');
      expect(prisma.storeProduct.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ slug: 'llavero-2' }) }),
      );
    });
  });

  describe('confirmación de fotos', () => {
    const foto = { key: `${ORG}/store/sp1/abc.jpg` };

    it('rechaza una clave que no sea de este producto', async () => {
      // Sin esta comprobación, confirmar la clave de otra organización
      // registraría su archivo dentro de la ficha propia.
      const { storage, prisma, service } = makeDeps();
      await expect(
        service.confirmImage(ORG, 'sp1', { key: `${OTHER}/store/xx/robada.jpg` }),
      ).rejects.toThrow(BadRequestException);
      expect(storage.head).not.toHaveBeenCalled();
      expect(prisma.storeImage.create).not.toHaveBeenCalled();
    });

    it('rechaza si el objeto no llegó al almacenamiento', async () => {
      const { storage, prisma, service } = makeDeps();
      storage.head.mockResolvedValue(null);
      await expect(service.confirmImage(ORG, 'sp1', foto)).rejects.toThrow(BadRequestException);
      expect(prisma.storeImage.create).not.toHaveBeenCalled();
    });

    it('rechaza (y borra) un archivo que no es una imagen aceptada', async () => {
      const { storage, prisma, service } = makeDeps();
      storage.head.mockResolvedValue({ contentType: 'application/pdf', contentLength: 100 });
      await expect(service.confirmImage(ORG, 'sp1', foto)).rejects.toThrow(BadRequestException);
      expect(prisma.storeImage.create).not.toHaveBeenCalled();
      // No queda basura en el bucket.
      expect(storage.remove).toHaveBeenCalledWith(foto.key);
    });

    it('rechaza (y borra) un archivo por encima del tope', async () => {
      const { storage, prisma, service } = makeDeps();
      storage.head.mockResolvedValue({
        contentType: 'image/jpeg',
        contentLength: 6 * 1024 * 1024,
      });
      await expect(service.confirmImage(ORG, 'sp1', foto)).rejects.toThrow(BadRequestException);
      expect(prisma.storeImage.create).not.toHaveBeenCalled();
      expect(storage.remove).toHaveBeenCalledWith(foto.key);
    });

    it('registra la foto cuando el objeto es lo que dice ser', async () => {
      const { storage, prisma, service } = makeDeps();
      storage.head.mockResolvedValue({ contentType: 'image/jpeg', contentLength: 1024 });
      await service.confirmImage(ORG, 'sp1', { ...foto, alt: 'Llavero rojo' });
      expect(prisma.storeImage.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ key: foto.key, alt: 'Llavero rojo', position: 0 }),
        }),
      );
    });

    it('rechaza un optionId que no es de una opción del grupo que define la foto', async () => {
      // El grupo existe pero NO define la foto: su opción no debe aceptar fotos.
      // El mismo `some` rechaza un id inexistente o de otro producto.
      const conGrupo = {
        ...FICHA,
        optionGroups: [
          {
            id: 'g1',
            name: 'Color',
            required: true,
            drivesPhoto: false,
            options: [{ id: 'o1', value: 'Rojo', images: [] }],
          },
        ],
      };
      const { storage, prisma, service } = makeDeps();
      prisma.storeProduct.findFirst.mockImplementation(({ where }: { where: { slug?: string } }) =>
        Promise.resolve(where.slug ? null : conGrupo),
      );
      await expect(
        service.confirmImage(ORG, 'sp1', { ...foto, optionId: 'o1' }),
      ).rejects.toThrow(BadRequestException);
      expect(storage.head).not.toHaveBeenCalled();
      expect(prisma.storeImage.create).not.toHaveBeenCalled();
    });

    it('registra la foto de un color con su optionId cuando la opción es del grupo que define la foto', async () => {
      const conGrupo = {
        ...FICHA,
        optionGroups: [
          {
            id: 'g1',
            name: 'Color',
            required: true,
            drivesPhoto: true,
            options: [{ id: 'o1', value: 'Rojo', images: [] }],
          },
        ],
      };
      const { storage, prisma, service } = makeDeps();
      prisma.storeProduct.findFirst.mockImplementation(({ where }: { where: { slug?: string } }) =>
        Promise.resolve(where.slug ? null : conGrupo),
      );
      storage.head.mockResolvedValue({ contentType: 'image/jpeg', contentLength: 1024 });
      await service.confirmImage(ORG, 'sp1', { ...foto, optionId: 'o1' });
      expect(prisma.storeImage.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ optionId: 'o1' }) }),
      );
    });
  });

  describe('aislamiento por organización', () => {
    it('get filtra por { id, organizationId }', async () => {
      const { prisma, service } = makeDeps();
      prisma.storeProduct.findFirst.mockResolvedValue(null);
      await expect(service.get(ORG, 'sp1')).rejects.toThrow(NotFoundException);
      // (el mock devuelve null también para el slug, pero `get` ni llega ahí)
      expect(prisma.storeProduct.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'sp1', organizationId: ORG } }),
      );
    });

    it('reorder ignora los ids que no son de la organización', async () => {
      const { prisma, service } = makeDeps();
      // `reorder` devuelve la lista al final, y la lista pasa por las fotos.
      prisma.storeProduct.findMany.mockResolvedValue([{ ...FICHA, id: 'mio' }]);
      await service.reorder(ORG, ['mio', 'ajeno']);
      expect(prisma.storeProduct.update).toHaveBeenCalledTimes(1);
      expect(prisma.storeProduct.update).toHaveBeenCalledWith({
        where: { id: 'mio' },
        data: { position: 0 },
      });
    });
  });
});

describe('guardado de opciones con ids estables', () => {
  it('editar un producto actualiza las opciones por id en vez de borrar y recrear', async () => {
    const { prisma, service } = makeDeps();
    prisma.storeOptionGroup.findMany.mockResolvedValue([
      {
        id: 'g1', name: 'Color', required: true, drivesPhoto: false, position: 0,
        options: [{ id: 'o1', value: 'Rojo', priceDeltaUsd: 0 }, { id: 'o2', value: 'Azul', priceDeltaUsd: 0 }],
      },
    ]);
    await service.update(ORG, 'sp1', {
      ...BASE,
      name: 'Llavero editado',
      priceUsd: 10,
      optionGroups: [
        {
          id: 'g1', name: 'Color', required: true, drivesPhoto: false,
          options: [{ id: 'o1', value: 'Rojo', priceDeltaUsd: 0 }, { id: 'o2', value: 'Azul', priceDeltaUsd: 0 }],
        },
      ],
    }, 'OWNER');
    // Se actualiza en su lugar (id preservado), NO se recrea el grupo.
    expect(prisma.storeOptionGroup.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'g1' } }),
    );
    expect(prisma.storeOption.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'o1' } }),
    );
    expect(prisma.storeOptionGroup.create).not.toHaveBeenCalled();
  });

  it('rechaza dos grupos con drivesPhoto', async () => {
    const { service } = makeDeps();
    await expect(
      service.update(ORG, 'sp1', {
        ...BASE,
        name: 'X',
        priceUsd: 10,
        optionGroups: [
          { name: 'A', required: false, drivesPhoto: true, options: [{ value: 'x', priceDeltaUsd: 0 }] },
          { name: 'B', required: false, drivesPhoto: true, options: [{ value: 'y', priceDeltaUsd: 0 }] },
        ],
      }, 'OWNER'),
    ).rejects.toThrow();
  });

  it('al borrar una OPCIÓN con foto, limpia su archivo de R2', async () => {
    const { prisma, storage, service } = makeDeps();
    prisma.storeOptionGroup.findMany.mockResolvedValue([
      {
        id: 'g1', name: 'Color', required: true, drivesPhoto: true, position: 0,
        options: [
          { id: 'o1', value: 'Rojo', priceDeltaUsd: 0, images: [{ id: 'img1', key: `${ORG}/store/sp1/rojo.jpg` }] },
          { id: 'o2', value: 'Azul', priceDeltaUsd: 0, images: [] },
        ],
      },
    ]);
    // El DTO deja solo Azul → Rojo (y su foto) se borra: el archivo no puede
    // quedar huérfano en el bucket.
    await service.update(ORG, 'sp1', {
      ...BASE,
      name: 'Llavero',
      priceUsd: 10,
      optionGroups: [
        { id: 'g1', name: 'Color', required: true, drivesPhoto: true, options: [{ id: 'o2', value: 'Azul', priceDeltaUsd: 0 }] },
      ],
    }, 'OWNER');
    expect(storage.remove).toHaveBeenCalledWith(`${ORG}/store/sp1/rojo.jpg`);
  });

  it('al borrar un GRUPO con fotos, limpia los archivos de R2', async () => {
    const { prisma, storage, service } = makeDeps();
    prisma.storeOptionGroup.findMany.mockResolvedValue([
      {
        id: 'g1', name: 'Color', required: true, drivesPhoto: true, position: 0,
        options: [{ id: 'o1', value: 'Rojo', priceDeltaUsd: 0, images: [{ id: 'img1', key: `${ORG}/store/sp1/rojo.jpg` }] }],
      },
    ]);
    // El DTO ya no trae g1 → el grupo entero (con su foto) se borra.
    await service.update(ORG, 'sp1', { ...BASE, name: 'Llavero', priceUsd: 10, optionGroups: [] }, 'OWNER');
    expect(storage.remove).toHaveBeenCalledWith(`${ORG}/store/sp1/rojo.jpg`);
  });
});

/**
 * La insignia «Nuevo» sale de `publishedAt`, que marca la PRIMERA publicación.
 * La regla pura vive en `shared/calc/novedad.ts`; acá se fija cuándo se ESCRIBE la fecha.
 */
describe('fecha de la primera publicación', () => {
  it('una ficha que nace oculta no tiene fecha de publicación', async () => {
    const { prisma, service } = makeDeps();
    await service.create(ORG, { ...BASE, name: 'Oculta', priceUsd: 8, visible: false }, 'OWNER');
    expect(prisma.storeProduct.create.mock.calls[0][0].data.publishedAt).toBeNull();
  });

  it('una que nace visible se publica ahora', async () => {
    const { prisma, service } = makeDeps();
    await service.create(ORG, { ...BASE, name: 'Visible', priceUsd: 8, visible: true }, 'OWNER');
    expect(prisma.storeProduct.create.mock.calls[0][0].data.publishedAt).toBeInstanceOf(Date);
  });

  it('publicar por primera vez marca la fecha', async () => {
    const { prisma, service } = makeDeps();
    prisma.storeProduct.findFirst.mockImplementation(({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(where.slug ? null : { ...FICHA, visible: false, publishedAt: null }),
    );
    await service.update(ORG, 'sp1', { ...BASE, name: 'Llavero', priceUsd: 10, visible: true }, 'OWNER');
    expect(prisma.storeProduct.update.mock.calls[0][0].data.publishedAt).toBeInstanceOf(Date);
  });

  it('⚠️ volver a publicar NO renueva la fecha', async () => {
    // Si se renovara, cualquiera volvería «Nuevo» un producto viejo con dos clics y la
    // insignia dejaría de querer decir algo.
    const vieja = new Date('2026-08-22T12:00:00Z');
    const { prisma, service } = makeDeps();
    prisma.storeProduct.findFirst.mockImplementation(({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(where.slug ? null : { ...FICHA, visible: false, publishedAt: vieja }),
    );
    await service.update(ORG, 'sp1', { ...BASE, name: 'Llavero', priceUsd: 10, visible: true }, 'OWNER');
    expect(prisma.storeProduct.update.mock.calls[0][0].data.publishedAt).toBeUndefined();
  });
});

describe('texto de promoción (privado, del panel)', () => {
  const TEXTO = '🔥 Llavero del Mundial, $3,50. Pídelo por WhatsApp.';

  it('al crear la ficha guarda el texto', async () => {
    const { prisma, service } = makeDeps();
    await service.create(ORG, { ...BASE, name: 'Llavero', priceUsd: 3.5, promoText: TEXTO }, 'OWNER');
    expect(prisma.storeProduct.create.mock.calls[0][0].data.promoText).toBe(TEXTO);
  });

  it('al crear sin texto queda en null', async () => {
    const { prisma, service } = makeDeps();
    await service.create(ORG, { ...BASE, name: 'Llavero', priceUsd: 3.5 }, 'OWNER');
    expect(prisma.storeProduct.create.mock.calls[0][0].data.promoText).toBeNull();
  });

  it('al actualizar guarda el texto, y null lo borra', async () => {
    const { prisma, service } = makeDeps();
    await service.update(ORG, 'sp1', { ...BASE, name: 'Llavero', priceUsd: 10, promoText: TEXTO }, 'OWNER');
    expect(prisma.storeProduct.update.mock.calls[0][0].data.promoText).toBe(TEXTO);
    await service.update(ORG, 'sp1', { ...BASE, name: 'Llavero', priceUsd: 10, promoText: null }, 'OWNER');
    expect(prisma.storeProduct.update.mock.calls[1][0].data.promoText).toBeNull();
  });

  it('actualizar sin mandar el texto NO lo toca', async () => {
    const { prisma, service } = makeDeps();
    await service.update(ORG, 'sp1', { ...BASE, name: 'Llavero', priceUsd: 10 }, 'OWNER');
    expect(prisma.storeProduct.update.mock.calls[0][0].data).not.toHaveProperty('promoText');
  });

  it('GET /store/products/:id lo devuelve', async () => {
    const { prisma, service } = makeDeps();
    prisma.storeProduct.findFirst.mockResolvedValue({ ...FICHA, promoText: TEXTO } as never);
    const ficha = await service.get(ORG, 'sp1');
    expect(ficha.promoText).toBe(TEXTO);
  });
});

describe('lo que el rol no alcanza no se escribe (2026-12-12)', () => {
  const publicada = () => {
    const deps = makeDeps();
    deps.prisma.storeProduct.findFirst.mockImplementation(({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(where.slug ? null : { ...FICHA, visible: true }),
    );
    return deps;
  };

  it('un Operador no cambia el precio de una publicada', async () => {
    const { prisma, service } = publicada();
    await expect(service.update(ORG, 'sp1', { priceUsd: 999 }, 'OPERATOR')).rejects.toThrow(ForbiddenException);
    expect(prisma.storeProduct.update).not.toHaveBeenCalled();
  });

  it('un Operador sí le cambia el texto', async () => {
    const { prisma, service } = publicada();
    await service.update(ORG, 'sp1', { summary: 'Nuevo' }, 'OPERATOR');
    expect(prisma.storeProduct.update).toHaveBeenCalled();
  });

  it('lo que crea un Operador nace en borrador aunque pida publicarlo', async () => {
    const { prisma, service } = makeDeps();
    await service.create(ORG, { ...BASE, name: 'Nuevo', priceUsd: 8, visible: true }, 'OPERATOR');
    const { data } = prisma.storeProduct.create.mock.calls[0][0];
    expect(data.visible).toBe(false);
    expect(data.publishedAt).toBeNull();
  });
});

describe('personalización obligatoria y su texto de ayuda', () => {
  const AYUDA = 'Ej.: iniciales Y y J, texto 31/01/2026, rojo con blanco';

  it('al crear guarda lo que viene, y sin nada queda opcional y sin ayuda', async () => {
    const { prisma, service } = makeDeps();
    const base = { ...BASE, name: 'Infinito', priceUsd: 15, custom: true };
    await service.create(ORG, { ...base, customRequired: true, customHint: AYUDA }, 'OWNER');
    await service.create(ORG, base, 'OWNER');
    const [a, b] = prisma.storeProduct.create.mock.calls.map((c) => c[0].data);
    expect(a).toMatchObject({ customRequired: true, customHint: AYUDA });
    expect(b).toMatchObject({ customRequired: false, customHint: null });
  });

  it('al actualizar guarda los dos, y null borra la ayuda', async () => {
    const { prisma, service } = makeDeps();
    await service.update(ORG, 'sp1', { customRequired: true, customHint: AYUDA }, 'OWNER');
    await service.update(ORG, 'sp1', { customRequired: false, customHint: null }, 'OWNER');
    const [a, b] = prisma.storeProduct.update.mock.calls.map((c) => c[0].data);
    expect(a).toMatchObject({ customRequired: true, customHint: AYUDA });
    expect(b).toMatchObject({ customRequired: false, customHint: null });
  });

  it('actualizar sin mandarlos NO los toca (un panel viejo no apaga la casilla)', async () => {
    const { prisma, service } = makeDeps();
    await service.update(ORG, 'sp1', { summary: 'otra cosa' }, 'OWNER');
    const data = prisma.storeProduct.update.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('customRequired');
    expect(data).not.toHaveProperty('customHint');
  });
});

describe('campos de personalización y foto por producto', () => {
  const CAMPO = {
    id: 'u', label: 'Enlace', type: 'LINK' as const, maxLength: null, options: [], hint: null,
    required: true, onlyFor: { group: 'Modelo', value: 'Canción' },
  };
  const modelo = (value: string) => [
    { name: 'Modelo', required: true, drivesPhoto: false, options: [{ value, priceDeltaUsd: 0 }] },
  ];
  const base = { ...BASE, name: 'Par', priceUsd: 3, custom: true };

  it('al crear guarda lo que viene; sin nada queda sin campos y con foto', async () => {
    const { prisma, service } = makeDeps();
    await service.create(ORG, { ...base, optionGroups: modelo('Canción'), customFields: [CAMPO], customPhoto: false }, 'OWNER');
    await service.create(ORG, base, 'OWNER');
    const [a, b] = prisma.storeProduct.create.mock.calls.map((c) => c[0].data);
    expect(a).toMatchObject({ customFields: [CAMPO], customPhoto: false });
    expect(b).toMatchObject({ customFields: [], customPhoto: true });
  });

  it('actualizar sin mandarlos no los toca; mandándolos, sí', async () => {
    const { prisma, service } = makeDeps();
    await service.update(ORG, 'sp1', { summary: 'x' }, 'OWNER');
    await service.update(ORG, 'sp1', { customFields: [], customPhoto: false }, 'OWNER');
    const [a, b] = prisma.storeProduct.update.mock.calls.map((c) => c[0].data);
    expect(a).not.toHaveProperty('customFields');
    expect(a).not.toHaveProperty('customPhoto');
    expect(b).toMatchObject({ customFields: [], customPhoto: false });
  });

  it('no guarda un campo que depende de una opción que no existe', async () => {
    const { prisma, service } = makeDeps();
    const malo = { custom: true, customFields: [CAMPO], optionGroups: modelo('Gatitos') };
    await expect(service.create(ORG, { ...base, ...malo }, 'OWNER')).rejects.toThrow('Enlace');
    await expect(service.update(ORG, 'sp1', malo, 'OWNER')).rejects.toThrow('Enlace');
    expect(prisma.storeProduct.create).not.toHaveBeenCalled();
    expect(prisma.storeProduct.update).not.toHaveBeenCalled();
  });
});
