import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { StoreCategoryVisibilitySchema } from '@calc3d/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { StoreController } from './store.module';
import { StoreService } from './store.service';

/**
 * PRENDER O APAGAR UNA CATEGORÍA (2026-12-01, decisión del dueño): publica o
 * despublica TODOS los productos de ella y de sus hijas, en una transacción.
 *
 * La base falsa FILTRA por el `where` (organización, `categoryId: { in }`, `visible`,
 * `publishedAt: null`): sin eso, un `where` sin `organizationId` pasaría igual.
 */

const ORG = 'org-A';
const OTRA = 'org-B';

type Cat = { id: string; organizationId: string; name: string; slug: string; position: number; parentId: string | null };
type Prod = { id: string; organizationId: string; categoryId: string | null; visible: boolean; publishedAt: Date | null };

const cat = (id: string, parentId: string | null = null, organizationId = ORG): Cat => ({
  id, organizationId, name: id, slug: id, position: 0, parentId,
});
const prod = (id: string, categoryId: string | null, visible: boolean, extra: Partial<Prod> = {}): Prod => ({
  id, organizationId: ORG, categoryId, visible, publishedAt: visible ? new Date('2026-10-01T00:00:00Z') : null, ...extra,
});

function cumple(fila: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof Date) && 'in' in (v as object)) {
      return ((v as { in: unknown[] }).in).includes(fila[k]);
    }
    return fila[k] === v;
  });
}

function montar(cats: Cat[], prods: Prod[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mock de Prisma
  const prisma: Record<string, any> = {
    storeCategory: {
      findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(cats.find((c) => cumple(c, where)) ?? null),
      ),
      findMany: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(cats.filter((c) => cumple(c, where))),
      ),
    },
    storeProduct: {
      updateMany: jest.fn(({ where, data }: { where: Record<string, unknown>; data: Partial<Prod> }) => {
        const tocados = prods.filter((p) => cumple(p, where));
        tocados.forEach((p) => Object.assign(p, data));
        return Promise.resolve({ count: tocados.length });
      }),
    },
    $transaction: jest.fn((fn: (tx: unknown) => unknown): unknown => fn(prisma)),
  };
  const service = new StoreService(prisma as never, {} as never, {} as never);
  const de = (id: string) => prods.find((p) => p.id === id)!;
  return { service, prisma, de };
}

const categorias = () => [cat('nav'), cat('arb', 'nav'), cat('ado', 'nav'), cat('zel'), cat('ajena', null, OTRA)];

describe('Categoría — apagar', () => {
  it('oculta los productos de la madre Y de sus hijas, y no toca otra categoría', async () => {
    const { service, de } = montar(categorias(), [
      prod('p-nav', 'nav', true), prod('p-arb', 'arb', true), prod('p-ado', 'ado', true),
      prod('p-zel', 'zel', true), prod('p-suelto', null, true),
    ]);
    const r = await service.setCategoryVisibility(ORG, 'nav', false);
    expect(r).toEqual({ cambiados: 3 });
    expect([de('p-nav'), de('p-arb'), de('p-ado')].map((p) => p.visible)).toEqual([false, false, false]);
    expect(de('p-zel').visible).toBe(true);
    expect(de('p-suelto').visible).toBe(true);
  });

  it('apagar una hija no toca a la madre ni a su hermana', async () => {
    const { service, de } = montar(categorias(), [prod('p-nav', 'nav', true), prod('p-arb', 'arb', true), prod('p-ado', 'ado', true)]);
    await service.setCategoryVisibility(ORG, 'arb', false);
    expect(de('p-arb').visible).toBe(false);
    expect(de('p-nav').visible).toBe(true);
    expect(de('p-ado').visible).toBe(true);
  });

  it('cuenta solo los que cambiaron (los ya ocultos no suman)', async () => {
    const { service } = montar(categorias(), [prod('a', 'nav', true), prod('b', 'nav', false)]);
    expect(await service.setCategoryVisibility(ORG, 'nav', false)).toEqual({ cambiados: 1 });
  });

  it('apagar NO borra la fecha de publicación (la insignia «Nuevo» sale de ahí)', async () => {
    const { service, de } = montar(categorias(), [prod('a', 'nav', true)]);
    await service.setCategoryVisibility(ORG, 'nav', false);
    expect(de('a').publishedAt).toEqual(new Date('2026-10-01T00:00:00Z'));
  });
});

describe('Categoría — prender', () => {
  it('publica TODOS, incluidos los que estaban ocultos (la decisión del dueño)', async () => {
    const { service, de } = montar(categorias(), [prod('a', 'nav', false), prod('b', 'arb', false), prod('c', 'nav', true)]);
    const r = await service.setCategoryVisibility(ORG, 'nav', true);
    expect(r).toEqual({ cambiados: 2 });
    expect([de('a'), de('b'), de('c')].every((p) => p.visible)).toBe(true);
  });

  it('fija la fecha de publicación solo a los que nunca se publicaron', async () => {
    const antes = new Date('2026-09-15T00:00:00Z');
    const { service, de } = montar(categorias(), [
      prod('nunca', 'nav', false),
      prod('volvio', 'nav', false, { publishedAt: antes }),
    ]);
    await service.setCategoryVisibility(ORG, 'nav', true);
    expect(de('nunca').publishedAt).toBeInstanceOf(Date);
    expect(de('volvio').publishedAt).toEqual(antes);
  });
});

describe('Categoría — aislamiento entre organizaciones', () => {
  it('una categoría de otra organización es 404 y no cambia nada', async () => {
    const { service, prisma } = montar(categorias(), [prod('a', 'ajena', true, { organizationId: OTRA })]);
    await expect(service.setCategoryVisibility(ORG, 'ajena', false)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.storeProduct.updateMany).not.toHaveBeenCalled();
  });

  it('hermano alcanzable: desde SU organización la misma categoría sí se apaga', async () => {
    const { service, de } = montar(categorias(), [prod('a', 'ajena', true, { organizationId: OTRA })]);
    expect(await service.setCategoryVisibility(OTRA, 'ajena', false)).toEqual({ cambiados: 1 });
    expect(de('a').visible).toBe(false);
  });

  it('un producto de otra organización con el mismo categoryId no se toca', async () => {
    const { service, de } = montar(categorias(), [prod('mio', 'nav', true), prod('ajeno', 'nav', true, { organizationId: OTRA })]);
    expect(await service.setCategoryVisibility(ORG, 'nav', false)).toEqual({ cambiados: 1 });
    expect(de('ajeno').visible).toBe(true);
  });
});

describe('POST /store/categories/:id/visibility — el cuerpo pasa por el contrato', () => {
  it('la ruta valida el cuerpo con StoreCategoryVisibilitySchema', () => {
    const meta = Reflect.getMetadata(ROUTE_ARGS_METADATA, StoreController, 'setCategoryVisibility') as
      | Record<string, { pipes: unknown[] }>
      | undefined;
    const body = Object.entries(meta ?? {}).find(([k]) => k.startsWith('3:'))?.[1];
    const pipe = body?.pipes.find((p) => p instanceof ZodValidationPipe) as ZodValidationPipe<unknown> | undefined;
    expect(pipe).toBeDefined();
    expect(() => pipe!.transform({})).toThrow();
    expect(pipe!.transform({ visible: true, organizationId: OTRA })).toEqual({ visible: true });
    // Que sea ESE schema y no otro que también acepte `visible`.
    expect(StoreCategoryVisibilitySchema.safeParse({}).success).toBe(false);
  });
});
