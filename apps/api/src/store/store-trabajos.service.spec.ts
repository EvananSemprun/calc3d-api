import { BadRequestException, NotFoundException } from '@nestjs/common';
import { StoreTrabajosService } from './store-trabajos.service';

/**
 * Trabajos entregados (2026-12-19). Es superficie de seguridad por lo mismo que el
 * banner: foto a R2 verificada, un producto que no puede ser de otra organización
 * (IDOR) y aislamiento por organización. Cada test de aislamiento va con su hermano
 * alcanzable: sin él pasaría igual con un servicio que no encuentra nunca nada.
 */

const ORG = 'org-A';
const OTHER = 'org-B';

type Row = Record<string, unknown> & { id: string; organizationId: string };

function makeDeps(seed: {
  trabajos?: Row[];
  products?: { id: string; organizationId: string; slug: string; name: string; visible: boolean }[];
} = {}) {
  const trabajos = [...(seed.trabajos ?? [])];
  const products = [...(seed.products ?? [])];

  const match = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && 'in' in (v as object)) {
        return (v as { in: unknown[] }).in.includes(row[k]);
      }
      return row[k] === v;
    });

  /** Como el `include: { product }` de Prisma: resuelve la relación por `productId`. */
  const conProducto = (t: Row) => {
    const p = products.find((x) => x.id === t.productId);
    return { ...t, product: p ? { id: p.id, slug: p.slug, name: p.name, visible: p.visible } : null };
  };

  const prisma = {
    storeTrabajo: {
      findFirst: jest.fn(({ where, orderBy }: { where: Record<string, unknown>; orderBy?: { position: 'asc' | 'desc' } }) => {
        let rows = trabajos.filter((t) => match(t, where));
        if (orderBy?.position === 'desc') rows = [...rows].sort((a, b) => (b.position as number) - (a.position as number));
        return Promise.resolve(rows[0] ? conProducto(rows[0]) : null);
      }),
      findMany: jest.fn(({ where, orderBy }: { where: Record<string, unknown>; orderBy?: { position: 'asc' | 'desc' } }) => {
        let rows = trabajos.filter((t) => match(t, where));
        if (orderBy?.position) {
          rows = [...rows].sort((a, b) =>
            orderBy.position === 'asc'
              ? (a.position as number) - (b.position as number)
              : (b.position as number) - (a.position as number),
          );
        }
        return Promise.resolve(rows.map(conProducto));
      }),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `t-${trabajos.length + 1}`, ...data } as Row;
        trabajos.push(row);
        return Promise.resolve(conProducto(row));
      }),
      update: jest.fn(({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = trabajos.find((t) => t.id === where.id) as Row;
        Object.assign(row, data);
        return Promise.resolve(conProducto(row));
      }),
      delete: jest.fn(({ where }: { where: { id: string } }) => {
        const i = trabajos.findIndex((t) => t.id === where.id);
        if (i >= 0) trabajos.splice(i, 1);
        return Promise.resolve({});
      }),
    },
    storeProduct: {
      findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(products.find((p) => match(p, where)) ?? null),
      ),
    },
    $transaction: jest.fn((ops: unknown[]) => Promise.all(ops as Promise<unknown>[])),
  };

  const storage = {
    publicUrl: (k: string) => `https://cdn.example/${k}`,
    createUploadUrl: jest.fn().mockResolvedValue({ key: 'k', url: 'https://firmada', headers: {} }),
    head: jest.fn().mockResolvedValue({ contentType: 'image/png', contentLength: 1000 }),
    remove: jest.fn().mockResolvedValue(undefined),
  };

  const service = new StoreTrabajosService(prisma as never, storage as never);
  return { prisma, storage, service, trabajos };
}

const goodKey = `${ORG}/store/trabajos/x.png`;
const dto = (extra: Record<string, unknown> = {}) => ({
  titulo: 'Llaveros para una cafetería',
  imageKey: goodKey,
  visible: true,
  ...extra,
});

describe('StoreTrabajosService — la foto', () => {
  it('pide la URL firmada bajo el prefijo de trabajos de la organización', async () => {
    const { service, storage } = makeDeps();
    await service.createImageUploadUrl(ORG, { contentType: 'image/png', contentLength: 10 });
    expect(storage.createUploadUrl).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: ORG, prefix: 'store/trabajos' }),
    );
  });

  it('rechaza una foto cuyo prefijo es de otra organización y no la consulta ni crea', async () => {
    const { service, storage, prisma } = makeDeps();
    await expect(service.create(ORG, dto({ imageKey: `${OTHER}/store/trabajos/x.png` }))).rejects.toThrow(
      'no pertenece',
    );
    expect(storage.head).not.toHaveBeenCalled();
    expect(prisma.storeTrabajo.create).not.toHaveBeenCalled();
  });

  it('rechaza una clave de OTRA carpeta de la misma organización (la foto de un banner no sirve)', async () => {
    const { service } = makeDeps();
    await expect(service.create(ORG, dto({ imageKey: `${ORG}/store/banners/x.png` }))).rejects.toThrow('no pertenece');
  });

  it('rechaza si la foto no llegó al almacenamiento', async () => {
    const { service, storage } = makeDeps();
    storage.head.mockResolvedValueOnce(null);
    await expect(service.create(ORG, dto())).rejects.toThrow('no llegó');
  });

  it('rechaza un tipo no permitido y borra el objeto', async () => {
    const { service, storage } = makeDeps();
    storage.head.mockResolvedValueOnce({ contentType: 'application/pdf', contentLength: 1000 });
    await expect(service.create(ORG, dto())).rejects.toThrow('PNG, JPEG o WebP');
    expect(storage.remove).toHaveBeenCalledWith(goodKey);
  });

  it('rechaza una foto que pasa el tope y la borra', async () => {
    const { service, storage } = makeDeps();
    storage.head.mockResolvedValueOnce({ contentType: 'image/png', contentLength: 6 * 1024 * 1024 });
    await expect(service.create(ORG, dto())).rejects.toThrow('5 MB');
    expect(storage.remove).toHaveBeenCalledWith(goodKey);
  });

  it('crea el trabajo al final de la lista y devuelve la URL de la foto', async () => {
    const { service, prisma } = makeDeps({
      trabajos: [{ id: 't-0', organizationId: ORG, position: 4, imageKey: goodKey, titulo: 'x' }],
    });
    const t = await service.create(ORG, dto({ paraQuien: 'Una cafetería', frase: 'Quedó bien' }));
    expect(prisma.storeTrabajo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: ORG,
          titulo: 'Llaveros para una cafetería',
          paraQuien: 'Una cafetería',
          frase: 'Quedó bien',
          imageKey: goodKey,
          productId: null,
          visible: true,
          position: 5,
        }),
      }),
    );
    expect(t.imageUrl).toBe(`https://cdn.example/${goodKey}`);
  });

  it('al cambiar la foto verifica la nueva y borra la vieja de R2', async () => {
    const nueva = `${ORG}/store/trabajos/nueva.png`;
    const { service, storage } = makeDeps({
      trabajos: [{ id: 't1', organizationId: ORG, position: 0, imageKey: goodKey, titulo: 'x', productId: null }],
    });
    await service.update(ORG, 't1', dto({ imageKey: nueva }));
    expect(storage.head).toHaveBeenCalledWith(nueva);
    expect(storage.remove).toHaveBeenCalledWith(goodKey);
  });

  it('editar sin cambiar la foto no la vuelve a verificar ni la borra', async () => {
    const { service, storage } = makeDeps({
      trabajos: [{ id: 't1', organizationId: ORG, position: 0, imageKey: goodKey, titulo: 'x', productId: null }],
    });
    await service.update(ORG, 't1', dto({ titulo: 'Otro nombre' }));
    expect(storage.head).not.toHaveBeenCalled();
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it('borrar el trabajo borra su foto de R2', async () => {
    const { service, storage, trabajos } = makeDeps({
      trabajos: [{ id: 't1', organizationId: ORG, position: 0, imageKey: goodKey, titulo: 'x', productId: null }],
    });
    await service.remove(ORG, 't1');
    expect(trabajos).toHaveLength(0);
    expect(storage.remove).toHaveBeenCalledWith(goodKey);
  });
});

describe('StoreTrabajosService — el producto asignado (IDOR)', () => {
  const propio = { id: 'p-mio', organizationId: ORG, slug: 'llavero', name: 'Llavero', visible: true };
  const ajeno = { id: 'p-ajeno', organizationId: OTHER, slug: 'ajeno', name: 'Ajeno', visible: true };

  it('rechaza un producto de OTRA organización y no crea nada', async () => {
    const { service, prisma } = makeDeps({ products: [propio, ajeno] });
    await expect(service.create(ORG, dto({ productId: 'p-ajeno' }))).rejects.toThrow('producto');
    expect(prisma.storeTrabajo.create).not.toHaveBeenCalled();
  });

  it('acepta un producto de la propia organización (hermano alcanzable) y devuelve su nombre', async () => {
    const { service } = makeDeps({ products: [propio, ajeno] });
    const t = await service.create(ORG, dto({ productId: 'p-mio' }));
    expect(t.productId).toBe('p-mio');
    expect(t.product).toEqual(expect.objectContaining({ slug: 'llavero', name: 'Llavero' }));
  });

  it('acepta un producto en borrador: asignarlo no lo publica, y la tienda no lo enlaza', async () => {
    const borrador = { ...propio, id: 'p-borrador', visible: false };
    const { service, prisma } = makeDeps({ products: [borrador] });
    await service.create(ORG, dto({ productId: 'p-borrador' }));
    expect(prisma.storeTrabajo.create).toHaveBeenCalled();
  });

  it('al editar también se valida: no se puede repuntar a un producto ajeno', async () => {
    const { service } = makeDeps({
      products: [propio, ajeno],
      trabajos: [{ id: 't1', organizationId: ORG, position: 0, imageKey: goodKey, titulo: 'x', productId: 'p-mio' }],
    });
    await expect(service.update(ORG, 't1', dto({ productId: 'p-ajeno' }))).rejects.toBeInstanceOf(BadRequestException);
  });

  it('editar con productId null quita el producto', async () => {
    const { service, prisma } = makeDeps({
      products: [propio],
      trabajos: [{ id: 't1', organizationId: ORG, position: 0, imageKey: goodKey, titulo: 'x', productId: 'p-mio' }],
    });
    await service.update(ORG, 't1', dto({ productId: null }));
    expect(prisma.storeTrabajo.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ productId: null }) }),
    );
  });
});

describe('StoreTrabajosService — aislamiento por organización', () => {
  const seed = {
    trabajos: [{ id: 't1', organizationId: ORG, position: 0, imageKey: goodKey, titulo: 'T', productId: null, visible: true }],
  };

  it('get de otra organización no lo encuentra', async () => {
    const { service } = makeDeps(seed);
    await expect(service.get(OTHER, 't1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('get de la organización dueña SÍ lo devuelve (hermano alcanzable)', async () => {
    const { service } = makeDeps(seed);
    const t = await service.get(ORG, 't1');
    expect(t.id).toBe('t1');
    expect(t.imageUrl).toBe(`https://cdn.example/${goodKey}`);
  });

  it('update de otra organización no escribe', async () => {
    const { service, prisma } = makeDeps(seed);
    await expect(service.update(OTHER, 't1', dto())).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.storeTrabajo.update).not.toHaveBeenCalled();
  });

  it('remove de otra organización no borra ni toca R2', async () => {
    const { service, storage, trabajos } = makeDeps(seed);
    await expect(service.remove(OTHER, 't1')).rejects.toBeInstanceOf(NotFoundException);
    expect(trabajos).toHaveLength(1);
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it('list devuelve solo los de la organización, en orden', async () => {
    const { service } = makeDeps({
      trabajos: [
        { id: 'b', organizationId: ORG, position: 1, imageKey: goodKey, titulo: 'b', productId: null },
        { id: 'ajeno', organizationId: OTHER, position: 0, imageKey: goodKey, titulo: 'x', productId: null },
        { id: 'a', organizationId: ORG, position: 0, imageKey: goodKey, titulo: 'a', productId: null },
      ],
    });
    expect((await service.list(ORG)).map((t) => t.id)).toEqual(['a', 'b']);
  });

  it('reorder solo mueve los trabajos de la organización, por índice', async () => {
    const { service, prisma } = makeDeps({
      trabajos: [
        { id: 'uno', organizationId: ORG, position: 0, imageKey: goodKey, titulo: 'a', productId: null },
        { id: 'dos', organizationId: ORG, position: 1, imageKey: goodKey, titulo: 'b', productId: null },
        { id: 'ajeno', organizationId: OTHER, position: 0, imageKey: goodKey, titulo: 'c', productId: null },
      ],
    });
    const lista = await service.reorder(ORG, ['dos', 'ajeno', 'uno']);
    expect(prisma.storeTrabajo.update).toHaveBeenCalledTimes(2);
    expect(lista.map((t) => t.id)).toEqual(['dos', 'uno']);
  });
});
