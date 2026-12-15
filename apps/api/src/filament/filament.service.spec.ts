import { ConsumoService } from './consumo.service';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { FilamentService } from './filament.service';

/**
 * Los dos controles de filamento del Excel: las compras y el conteo físico
 * mensual. Lo que se fija acá:
 *
 * - El conteo es de la organización: no se cuenta el rollo de otra.
 * - Un mes abierto dice "sin dato"; no se inventa un consumo.
 * - Un color descontinuado no entra en la lista de reposición aunque esté en
 *   cero (regla 3 de la hoja).
 */

const ORG = 'org-A';

const MATERIALES = [
  { id: 'm1', name: 'PLA Creality Amarillo', type: 'PLA', brand: 'Creality', color: 'Amarillo', rollGrams: 1000, rollPrice: '20', status: 'ACTIVE', createdAt: new Date('2026-03-01T12:00:00Z'), _count: { expenses: 0, stockCounts: 0, purchaseLines: 0 } },
  { id: 'm2', name: 'PLA Bambu Blanco', type: 'PLA', brand: 'Bambu Lab', color: 'Blanco', rollGrams: 1000, rollPrice: '22', status: 'ACTIVE', createdAt: new Date('2026-03-01T12:00:00Z'), _count: { expenses: 0, stockCounts: 0, purchaseLines: 0 } },
  { id: 'm3', name: 'PLA Sunlu Biege', type: 'PLA', brand: 'Sunlu', color: 'Biege', rollGrams: 1000, rollPrice: '20', status: 'DISCONTINUED', createdAt: new Date('2026-03-01T12:00:00Z'), _count: { expenses: 0, stockCounts: 0, purchaseLines: 0 } },
];

/** Un mes cerrado, como lo guarda la tabla StockMonth. */
const CERRADO = { closedAt: new Date('2026-09-01T12:00:00Z'), reopenedAt: null as Date | null };

function makePrisma(overrides: Record<string, unknown> = {}) {
  const base = {
    material: {
      findMany: jest.fn().mockResolvedValue(MATERIALES),
    },
    stockCount: {
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({ id: 'sc1' }),
    },
    // Por defecto el mes está CERRADO: es el caso en que el resumen da números.
    settings: { findUnique: jest.fn(async () => null) },
    stockMonth: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(CERRADO as typeof CERRADO | null),
      findFirst: jest.fn().mockResolvedValue(null as { month: Date } | null),
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
    expense: { findMany: jest.fn().mockResolvedValue([]) },
    ...overrides,
  };
  // Transacción interactiva: el callback corre contra el mismo mock.
  const $transaction = jest.fn(async (cb: (tx: typeof base) => unknown) => cb(base));
  return Object.assign(base, { $transaction });
}

const service = (prisma: ReturnType<typeof makePrisma>) => new FilamentService(prisma as never, new ConsumoService(prisma as never));

describe('Conteo de stock', () => {
  it('trae TODOS los materiales, contados o no', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockResolvedValue(null); // mes abierto
    const filas = await service(prisma).stock(ORG, '2026-08');

    expect(filas).toHaveLength(3);
    expect(filas.every((f) => f.total === 0)).toBe(true);
    // El mes está abierto: la fila existe pero counted es false, sin importar el conteo guardado.
    expect(filas.every((f) => f.counted === false)).toBe(true);
  });

  it('mezcla el conteo guardado con los materiales', async () => {
    const prisma = makePrisma();
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 2, inUse: 1, running: 0, needsBrandCheck: false },
    ]);

    const filas = await service(prisma).stock(ORG, '2026-08');
    const m1 = filas.find((f) => f.materialId === 'm1')!;

    expect(m1.total).toBe(3);
    expect(m1.counted).toBe(true);
    // El mes está cerrado: la ficha que quedó sin marcar es CERO, como en el Excel.
    const m2 = filas.find((f) => f.materialId === 'm2')!;
    expect(m2.counted).toBe(true);
    expect(m2.total).toBe(0);
  });

  it('lee el mes como el primer día en UTC', async () => {
    const prisma = makePrisma();
    await service(prisma).stock(ORG, '2026-08');

    const where = prisma.stockCount.findMany.mock.calls[0][0].where;
    expect(where.organizationId).toBe(ORG);
    expect((where.month as Date).toISOString()).toBe('2026-08-01T00:00:00.000Z');
  });

  it('un mes con conteos pero ABIERTO no cuenta como contado', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockResolvedValue(null); // p. ej. reabierto
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 2, inUse: 1, running: 0, needsBrandCheck: false },
    ]);

    const filas = await service(prisma).stock(ORG, '2026-08');
    const m1 = filas.find((f) => f.materialId === 'm1')!;

    expect(m1.counted).toBe(false);
    // Los números guardados se muestran igual, para corregirlos.
    expect(m1.total).toBe(3);
  });

  it('solo se puede borrar una ficha sin compras, conteos ni líneas de factura', async () => {
    const prisma = makePrisma();
    prisma.material.findMany.mockResolvedValue([
      { ...MATERIALES[0], _count: { expenses: 0, stockCounts: 0, purchaseLines: 0 } },
      { ...MATERIALES[1], _count: { expenses: 1, stockCounts: 0, purchaseLines: 0 } },
      { ...MATERIALES[2], _count: { expenses: 0, stockCounts: 2, purchaseLines: 0 } },
      { ...MATERIALES[0], id: 'm4', _count: { expenses: 0, stockCounts: 0, purchaseLines: 1 } }, // solo en una factura: la base lo impide (Restrict)
    ]);

    const filas = await service(prisma).stock(ORG, '2026-08');

    expect(Object.fromEntries(filas.map((f) => [f.materialId, f.canDelete]))).toEqual({
      m1: true,
      m2: false,
      m3: false,
      m4: false,
    });
    expect(prisma.material.findMany.mock.calls[0][0]).toMatchObject({
      include: { _count: { select: { expenses: true, stockCounts: true, purchaseLines: true } } },
    });
  });
});

describe('Conteo de stock — el último precio pagado', () => {
  /**
   * El precio con el que se propone reponer sale de `Material.rollPrice`, que
   * es lo que costó la ÚLTIMA compra. Una ficha que nunca se compró trae `null`
   * aunque la columna tenga un número: ese número no lo pagó nadie.
   */
  const conCompras = (ids: string[]) =>
    makePrisma({
      expense: {
        findMany: jest.fn().mockImplementation(({ where }: { where: Record<string, unknown> }) =>
          // La consulta de "alguna vez se compró" es la que NO filtra por fecha.
          where.date
            ? Promise.resolve([])
            : Promise.resolve(ids.map((materialId) => ({ materialId }))),
        ),
      },
    });

  it('trae lo que costó el rollo la última vez', async () => {
    const filas = await service(conCompras(['m1'])).stock(ORG, '2026-08');

    expect(filas.find((f) => f.materialId === 'm1')!.lastRollPrice).toBe(20);
  });

  it('una ficha sin ninguna compra con rollos trae null, no el número de la columna', async () => {
    const filas = await service(conCompras(['m1'])).stock(ORG, '2026-08');

    // m2 tiene rollPrice '22' en la base y CERO compras: no hay precio que proponer.
    expect(filas.find((f) => f.materialId === 'm2')!.lastRollPrice).toBeNull();
  });

  it('solo mira las compras de SU organización y con rollos', async () => {
    const prisma = conCompras(['m1']);
    await service(prisma).stock(ORG, '2026-08');

    const wheres = prisma.expense.findMany.mock.calls.map((c) => c[0].where);
    const compras = wheres.find((w: Record<string, unknown>) => !w.date);
    expect(compras).toMatchObject({
      organizationId: ORG,
      materialId: { not: null },
      quantity: { gt: 0 },
    });
  });
});

describe('Conteo de stock — lo RECIBIDO en el mes se ofrece al contar', () => {
  /**
   * Las recepciones del mes (`Expense` con ficha y rollos, que es lo que crea
   * tanto recibir una línea de factura como cargar una compra a mano) se
   * devuelven en `received` para OFRECERLAS como punto de partida. Sugerir, no
   * escribir: la casilla la llena el dueño.
   */
  const conRecepciones = (recibidas: { materialId: string | null; quantity: number | null }[]) =>
    makePrisma({
      expense: {
        findMany: jest.fn().mockImplementation(({ where }: { where: Record<string, unknown> }) =>
          // La del mes es la que filtra por fecha Y por rollos (`quantity`).
          where.date && where.quantity ? Promise.resolve(recibidas) : Promise.resolve([]),
        ),
      },
    });

  it('devuelve los rollos que entraron, sumados por ficha', async () => {
    const filas = await service(
      conRecepciones([
        { materialId: 'm1', quantity: 2 },
        { materialId: 'm1', quantity: 3 },
        { materialId: 'm2', quantity: 1 },
      ]),
    ).stock(ORG, '2026-08');

    expect(filas.find((f) => f.materialId === 'm1')!.received).toBe(5);
    expect(filas.find((f) => f.materialId === 'm2')!.received).toBe(1);
  });

  it('una ficha SIN recepciones ese mes trae null, no 0', async () => {
    // ⚠️ "No sé" y "cero" no son lo mismo: 0 es un conteo válido, y ofrecerlo
    // sería ofrecer una respuesta en vez de una referencia.
    const filas = await service(conRecepciones([{ materialId: 'm1', quantity: 2 }])).stock(
      ORG,
      '2026-08',
    );

    expect(filas.find((f) => f.materialId === 'm2')!.received).toBeNull();
    // HERMANO ALCANZABLE: la que sí recibió trae su número.
    expect(filas.find((f) => f.materialId === 'm1')!.received).toBe(2);
  });

  it('un gasto de filamento SIN rollos no sugiere nada', async () => {
    const filas = await service(
      conRecepciones([
        { materialId: 'm1', quantity: null },
        { materialId: 'm2', quantity: 0 },
      ]),
    ).stock(ORG, '2026-08');

    expect(filas.find((f) => f.materialId === 'm1')!.received).toBeNull();
    expect(filas.find((f) => f.materialId === 'm2')!.received).toBeNull();
  });

  /**
   * ⚠️ La MISMA consulta responde dos preguntas —cuánto entró y si la ficha se
   * compró en el mes (`exhausted`)—, así que las dos no pueden contestar
   * distinto. Antes eran dos viajes a la base con el mismo filtro.
   */
  it('pide las recepciones del mes UNA sola vez, de su organización y con rollos', async () => {
    const prisma = conRecepciones([{ materialId: 'm1', quantity: 2 }]);
    await service(prisma).stock(ORG, '2026-08');

    const delMes = prisma.expense.findMany.mock.calls
      .map((c) => c[0].where)
      .filter((w: Record<string, unknown>) => w.date && w.quantity);

    expect(delMes).toHaveLength(1);
    expect(delMes[0]).toMatchObject({
      organizationId: ORG,
      materialId: { not: null },
      quantity: { gt: 0 },
      date: { gte: new Date('2026-08-01T00:00:00Z'), lt: new Date('2026-09-01T00:00:00Z') },
    });
  });
});

describe('Conteo de stock — fichas que se acabaron el mes anterior', () => {
  const SEPT = new Date('2026-09-01T00:00:00Z');
  const AGO = new Date('2026-08-01T00:00:00Z');

  /** Agosto CERRADO con m1 en 0 y m2 con un rollo; septiembre abierto. */
  function conAgostoCerrado(opts: { agostoCerrado?: boolean } = {}) {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockImplementation(async ({ where }: { where: { organizationId_month: { month: Date } } }) =>
      where.organizationId_month.month.getTime() === AGO.getTime() && opts.agostoCerrado !== false ? CERRADO : null,
    );
    prisma.stockCount.findMany.mockImplementation(async ({ where }: { where: { month: Date } }) =>
      where.month.getTime() === AGO.getTime()
        ? [
            { materialId: 'm1', sealed: 0, inUse: 0, running: 0, needsBrandCheck: false },
            { materialId: 'm2', sealed: 1, inUse: 0, running: 0, needsBrandCheck: false },
          ]
        : [],
    );
    return prisma;
  }
  const agotadas = (filas: { materialId: string; exhausted: boolean }[]) =>
    filas.filter((f) => f.exhausted).map((f) => f.materialId);

  it('marca la que cerró el mes anterior en 0 y no se compró en el mes', async () => {
    const filas = await service(conAgostoCerrado()).stock(ORG, '2026-09');
    // m3 ni siquiera estaba en el conteo de agosto: tampoco hay (decisión del
    // dueño, 2026-10-01 — solo salen las que había o las que se compraron).
    expect(agotadas(filas)).toEqual(['m1', 'm3']);
  });

  it('una ficha nueva comprada en el mes sale aunque no estuviera en el anterior', async () => {
    const prisma = conAgostoCerrado();
    prisma.expense.findMany.mockResolvedValue([{ materialId: 'm3', quantity: 1 }]);
    const filas = await service(prisma).stock(ORG, '2026-09');
    expect(agotadas(filas)).toEqual(['m1']);
  });

  it('si se compró durante el mes, vuelve a aparecer', async () => {
    const prisma = conAgostoCerrado();
    prisma.expense.findMany.mockResolvedValue([{ materialId: 'm1', quantity: 1 }]);

    const filas = await service(prisma).stock(ORG, '2026-09');

    expect(agotadas(filas)).toEqual(['m3']);
    // Solo las compras DEL MES, de esta organización y con ficha.
    expect(prisma.expense.findMany.mock.calls[0][0].where).toEqual({
      organizationId: ORG,
      materialId: { not: null },
      quantity: { gt: 0 },
      date: { gte: SEPT, lt: new Date('2026-10-01T00:00:00Z') },
    });
  });

  it('con el mes anterior sin cerrar no esconde nada (no hay dato final)', async () => {
    const filas = await service(conAgostoCerrado({ agostoCerrado: false })).stock(ORG, '2026-09');
    expect(agotadas(filas)).toEqual([]);
  });

  it('trae cómo cerró cada ficha el mes anterior', async () => {
    const filas = await service(conAgostoCerrado()).stock(ORG, '2026-09');
    const por = Object.fromEntries(filas.map((f) => [f.materialId, f.previous]));
    expect(por).toEqual({
      m1: { sealed: 0, inUse: 0, running: 0 },
      m2: { sealed: 1, inUse: 0, running: 0 },
      m3: null, // no estaba al cierre de agosto
    });
  });

  it('sin el mes anterior cerrado no hay referencia', async () => {
    const filas = await service(conAgostoCerrado({ agostoCerrado: false })).stock(ORG, '2026-09');
    expect(filas.every((f) => f.previous === null)).toBe(true);
  });

  describe('carretesPrevios: el carrete que se eligió el mes pasado', () => {
    /** Agosto con m1 pesada en las DOS casillas, m2 con una sola, y m3 fuera del conteo. */
    function agostoPesado(opts: { agostoCerrado?: boolean } = {}) {
      const prisma = conAgostoCerrado(opts);
      prisma.stockCount.findMany.mockImplementation(async ({ where }: { where: { month: Date } }) =>
        where.month.getTime() === AGO.getTime()
          ? [
              { materialId: 'm1', sealed: 0, inUse: 1, running: 1, needsBrandCheck: false, inUseCarreteTipoId: 'c-a', runningCarreteTipoId: 'c-b' },
              { materialId: 'm2', sealed: 1, inUse: 1, running: 0, needsBrandCheck: false, inUseCarreteTipoId: 'c-a', runningCarreteTipoId: null },
            ]
          : [],
      );
      return prisma;
    }
    const por = (filas: { materialId: string; carretesPrevios: unknown }[]) =>
      Object.fromEntries(filas.map((f) => [f.materialId, f.carretesPrevios]));

    it('trae el tipo elegido en cada casilla; una casilla que no se pesó viene null', async () => {
      const filas = await service(agostoPesado()).stock(ORG, '2026-09');
      expect(por(filas)).toEqual({
        m1: { inUse: 'c-a', running: 'c-b' },
        m2: { inUse: 'c-a', running: null },
        m3: null, // no estaba en el conteo de agosto
      });
    });

    it('con el mes anterior SIN cerrar no ofrece nada (no hay dato final)', async () => {
      const filas = await service(agostoPesado({ agostoCerrado: false })).stock(ORG, '2026-09');
      expect(filas.every((f) => f.carretesPrevios === null)).toBe(true);
    });

    it('un mes anterior cerrado SIN pesos (todo anterior a la fase) da null por casilla, no undefined', async () => {
      const filas = await service(conAgostoCerrado()).stock(ORG, '2026-09');
      expect(por(filas).m2).toEqual({ inUse: null, running: null });
    });
  });

  it('no esconde una ficha que ya tiene rollos anotados este mes', async () => {
    const prisma = conAgostoCerrado();
    const agosto = await prisma.stockCount.findMany({ where: { month: AGO } });
    prisma.stockCount.findMany.mockImplementation(async ({ where }: { where: { month: Date } }) =>
      where.month.getTime() === AGO.getTime()
        ? agosto
        : [{ materialId: 'm1', sealed: 0, inUse: 1, running: 0, needsBrandCheck: false }],
    );

    const filas = await service(prisma).stock(ORG, '2026-09');
    expect(agotadas(filas)).toEqual(['m3']);
  });
});

describe('Resumen del mes', () => {
  it('suma los rollos y los que están por acabarse', async () => {
    const prisma = makePrisma();
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 2, inUse: 1, running: 1, needsBrandCheck: false, month: new Date('2026-08-01T00:00:00Z') },
      { materialId: 'm2', sealed: 0, inUse: 0, running: 2, needsBrandCheck: false, month: new Date('2026-08-01T00:00:00Z') },
    ]);

    const r = await service(prisma).summary(ORG, '2026-08');
    expect(r.totalRolls).toBe(6);
    expect(r.running).toBe(3);
  });

  it('con el mes anterior abierto, el consumo queda sin dato', async () => {
    const prisma = makePrisma();
    // Agosto cerrado; julio nunca se cerró.
    prisma.stockMonth.findUnique.mockImplementation(
      ({ where }: { where: { organizationId_month: { month: Date } } }) =>
        Promise.resolve(where.organizationId_month.month.getUTCMonth() === 7 ? CERRADO : null),
    );
    prisma.stockCount.findMany.mockImplementation(({ where }: { where: { month: Date } }) =>
      Promise.resolve(
        where.month.getUTCMonth() === 7 // agosto
          ? [{ materialId: 'm1', sealed: 3, inUse: 0, running: 0, needsBrandCheck: false }]
          : [],
      ),
    );

    const r = await service(prisma).summary(ORG, '2026-08');
    expect(r.consumption).toBeNull();
  });

  it('con los dos conteos calcula el consumo, contando lo comprado', async () => {
    const prisma = makePrisma();
    prisma.stockCount.findMany.mockImplementation(({ where }: { where: { month: Date } }) =>
      Promise.resolve(
        where.month.getUTCMonth() === 8 // septiembre: quedan 12
          ? [{ materialId: 'm1', sealed: 12, inUse: 0, running: 0, needsBrandCheck: false }]
          : [{ materialId: 'm1', sealed: 10, inUse: 0, running: 0, needsBrandCheck: false }], // agosto: había 10
      ),
    );
    // En septiembre compró 5 rollos.
    prisma.expense.findMany.mockResolvedValue([{ quantity: 5 }]);

    const r = await service(prisma).summary(ORG, '2026-09');
    // 10 + 5 − 12 = 3. La hoja diría "−2".
    expect(r.consumption).toBe(3);
  });

  it('la reposición va por color: sin rollos y por acabarse', async () => {
    const prisma = makePrisma();
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 0, inUse: 0, running: 0, needsBrandCheck: false },
      { materialId: 'm2', sealed: 0, inUse: 1, running: 1, needsBrandCheck: false },
    ]);

    const r = await service(prisma).summary(ORG, '2026-08');
    expect(r.restock.find((g) => g.label === 'PLA Amarillo')!.status).toBe('OUT');
    expect(r.restock.find((g) => g.label === 'PLA Blanco')!.status).toBe('LOW');
  });

  /** Regla 3 de la hoja. */
  it('un color descontinuado nunca entra en la reposición', async () => {
    const prisma = makePrisma();
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm3', sealed: 0, inUse: 0, running: 0, needsBrandCheck: false },
    ]);

    const r = await service(prisma).summary(ORG, '2026-08');
    expect(r.restock.map((g) => g.label)).not.toContain('PLA Biege');
  });

  // Tercer estado (13/11): igual que una descontinuada, NO se repone ni cuenta como color
  // a contar. Su hermano alcanzable: m1 (activa, en cero) SÍ sale en la lista, y lo
  // que cambia entre una y otra es solo el estado.
  it('un color «solo pedido especial» no entra en la reposición ni en los colores contados', async () => {
    const prisma = makePrisma();
    prisma.material.findMany.mockResolvedValue([
      MATERIALES[0],
      { id: 'm4', name: 'PLA Silk Dorado', type: 'PLA', brand: 'Eryone', color: 'Dorado', rollGrams: 1000, rollPrice: '25', status: 'SOLO_PEDIDO_ESPECIAL', _count: { expenses: 0, stockCounts: 0, purchaseLines: 0 } },
    ]);
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 0, inUse: 0, running: 0, needsBrandCheck: false },
      { materialId: 'm4', sealed: 0, inUse: 0, running: 0, needsBrandCheck: false },
    ]);

    const r = await service(prisma).summary(ORG, '2026-08');

    expect(r.restock.map((g) => g.label)).toEqual(['PLA Amarillo']);
    expect(r.totalColors).toBe(1);
  });

  /**
   * Como en el Excel: si el mes está cerrado, un color sin nada marcado es que
   * no hay (decisión del dueño, 2026-09-13). "Sin dato" queda solo para un mes
   * abierto.
   */
  it('un mes cerrado está completo: lo que no se marcó es cero', async () => {
    const prisma = makePrisma();
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 1, inUse: 0, running: 0, needsBrandCheck: false },
    ]);

    const r = await service(prisma).summary(ORG, '2026-08');
    // m3 está descontinuado: no es un color para contar.
    expect(r.countedColors).toBe(2);
    expect(r.totalColors).toBe(2);
    expect(r.complete).toBe(true);
    // Blanco (m2) no se marcó: no hay.
    expect(r.restock.find((g) => g.label === 'PLA Blanco')?.status).toBe('OUT');
  });

  it('un mes abierto no está completo ni pide reponer', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockResolvedValue(null);

    const r = await service(prisma).summary(ORG, '2026-08');
    expect(r.countedColors).toBe(0);
    expect(r.complete).toBe(false);
    expect(r.restock).toEqual([]);
  });

  it('los colores se cuentan por tipo + color: dos marcas del mismo color son uno solo', async () => {
    const prisma = makePrisma();
    prisma.material.findMany.mockResolvedValue([
      ...MATERIALES,
      { id: 'm4', name: 'PLA Filavent Amarillo', type: 'PLA', brand: 'Filavent', color: 'Amarillo', rollGrams: 1000, rollPrice: '19', status: 'ACTIVE' },
    ]);
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 1, inUse: 0, running: 0, needsBrandCheck: false },
      { materialId: 'm2', sealed: 1, inUse: 0, running: 0, needsBrandCheck: false },
    ]);

    const r = await service(prisma).summary(ORG, '2026-08');
    expect(r.countedColors).toBe(2);
    expect(r.totalColors).toBe(2);
  });

  it('sugiere reponer los colores que más se compran si queda 1 rollo o menos', async () => {
    const prisma = makePrisma();
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 0, inUse: 1, running: 0, needsBrandCheck: false },
      { materialId: 'm2', sealed: 0, inUse: 1, running: 0, needsBrandCheck: false },
    ]);
    // Amarillo: 8 rollos comprados; Blanco: 1. Promedio 4,5.
    prisma.expense.findMany.mockResolvedValue([
      { materialId: 'm1', quantity: 8, amount: 160, date: new Date('2026-08-05T00:00:00Z') },
      { materialId: 'm2', quantity: 1, amount: 22, date: new Date('2026-08-05T00:00:00Z') },
    ]);

    const r = await service(prisma).summary(ORG, '2026-08');
    expect(r.restock).toHaveLength(1);
    expect(r.restock[0]).toMatchObject({ label: 'PLA Amarillo', status: 'SUGGEST', purchased: 8 });
  });

  it('para saber qué se compra más, solo mira las compras hasta el cierre del mes', async () => {
    const prisma = makePrisma();

    await service(prisma).summary(ORG, '2026-08');

    const hastaElCierre = prisma.expense.findMany.mock.calls.some(
      ([arg]: [{ where: { date?: { lt?: Date; gte?: Date } } }]) =>
        arg.where.date?.lt?.toISOString() === '2026-09-01T00:00:00.000Z' && !arg.where.date?.gte,
    );
    expect(hastaElCierre).toBe(true);
  });

  it('cuenta los rollos que quedaron pendientes de identificar', async () => {
    const prisma = makePrisma();
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 0, inUse: 1, running: 0, needsBrandCheck: true },
      { materialId: 'm2', sealed: 0, inUse: 1, running: 0, needsBrandCheck: false },
    ]);

    const r = await service(prisma).summary(ORG, '2026-08');
    expect(r.pendingBrandCheck).toBe(1);
  });

  it('un mes con conteos pero ABIERTO no da números', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockResolvedValue(null);
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 3, inUse: 0, running: 1, needsBrandCheck: false },
    ]);

    const r = await service(prisma).summary(ORG, '2026-08');
    expect(r.totalRolls).toBe(0);
    expect(r.running).toBe(0);
    expect(r.consumption).toBeNull();
    expect(r.restock).toEqual([]);
    expect(r.countedColors).toBe(0);
    expect(r.totalColors).toBe(2);
    expect(r.complete).toBe(false);
  });

  it('el consumo exige que los DOS meses estén cerrados', async () => {
    const prisma = makePrisma();
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 5, inUse: 0, running: 0, needsBrandCheck: false },
    ]);
    // Septiembre cerrado; agosto reabierto.
    prisma.stockMonth.findUnique.mockImplementation(
      ({ where }: { where: { organizationId_month: { month: Date } } }) =>
        Promise.resolve(where.organizationId_month.month.getUTCMonth() === 8 ? CERRADO : null),
    );

    const r = await service(prisma).summary(ORG, '2026-09');
    expect(r.totalRolls).toBe(5);
    expect(r.consumption).toBeNull();
  });

  it('con el mes anterior cerrado y el actual abierto, el consumo queda sin dato', async () => {
    const prisma = makePrisma();
    // Agosto cerrado con 10 rollos; septiembre abierto, con 5 comprados.
    prisma.stockMonth.findUnique.mockImplementation(
      ({ where }: { where: { organizationId_month: { month: Date } } }) =>
        Promise.resolve(where.organizationId_month.month.getUTCMonth() === 7 ? CERRADO : null),
    );
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 10, inUse: 0, running: 0, needsBrandCheck: false },
    ]);
    prisma.expense.findMany.mockResolvedValue([{ quantity: 5 }]);

    const r = await service(prisma).summary(ORG, '2026-09');
    expect(r.consumption).toBeNull(); // sin el chequeo daría 10 + 5 − 0 = 15
  });
});

/** Un gasto de filamento tal como lo trae Prisma, con lo minimo que mira `purchases()`. */
const gasto = (over: Record<string, unknown> = {}) => ({
  id: 'e1',
  date: new Date('2026-10-10T00:00:00Z'),
  amount: '25',
  quantity: 1,
  description: 'Compra PLA',
  rate: null,
  currencyCode: null,
  material: { id: 'm1', name: 'PLA Cyan', rollGrams: 1000 },
  provider: null,
  providerId: null,
  counterpartyId: null,
  counterparty: null,
  purchaseInvoiceLineId: null,
  purchaseInvoiceLine: null,
  ...over,
});

/** Una linea de factura: lo pedido y, aparte, lo que costo cada entrega. */
const linea = (over: Record<string, unknown> = {}) => ({
  quantity: 1,
  unitPrice: '25',
  received: 0,
  expenses: [],
  ...over,
});

/** Una factura de compra con sus lineas y sus abonos. */
const factura = (over: Record<string, unknown> = {}) => ({
  id: 'f1',
  lines: [linea()],
  payments: [],
  ...over,
});

describe('Compras de filamento', () => {
  it('deriva el costo por rollo y por gramo con los gramos REALES', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      {
        id: 'e1',
        date: new Date('2026-08-31T00:00:00Z'),
        amount: '40',
        quantity: 2,
        description: 'Compra PLA',
        rate: null,
        currencyCode: null,
        material: { id: 'm1', name: 'PLA Creality Amarillo', rollGrams: 1000 },
        provider: null,
      },
    ]);

    const [c] = await service(prisma).purchases(ORG);
    expect(c.costPerRoll).toBe(20);
    expect(c.costPerGram).toBe(0.02);
  });

  it('un rollo que no es de 1 kg no se calcula como si lo fuera', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      {
        id: 'e2',
        date: new Date('2026-08-31T00:00:00Z'),
        amount: '20',
        quantity: 1,
        description: 'Compra muestra',
        rate: null,
        currencyCode: null,
        material: { id: 'm9', name: 'PLA muestra 250 g', rollGrams: 250 },
        provider: null,
      },
    ]);

    const [c] = await service(prisma).purchases(ORG);
    // La hoja daría 0.02 dividiendo entre 1000; el rollo es de 250 g.
    expect(c.costPerGram).toBe(0.08);
  });

  /**
   * La pantalla de Compras de filamento ofrece corregir y borrar, y las dos
   * cosas pegan a `/expenses`, que rechaza un gasto nacido de una factura. Sin
   * este campo la pantalla no puede saberlo y ofrece un lapiz que solo sabe
   * fallar. Van las DOS compras: con una sola, un `invoice` clavado en una
   * factura (o en null) pasaria igual.
   */
  it('dice cual compra entro por una factura y cual se cargo a mano', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({
        id: 'e-factura',
        material: { id: 'm1', name: 'PLA Cyan', rollGrams: 1000 },
        purchaseInvoiceLineId: 'linea-1',
        purchaseInvoiceLine: { invoice: factura() },
      }),
      gasto({
        id: 'e-mano',
        amount: '40',
        quantity: 2,
        material: { id: 'm2', name: 'PLA Amarillo', rollGrams: 1000 },
      }),
    ]);

    const [deFactura, aMano] = await service(prisma).purchases(ORG);
    expect(deFactura.invoice?.id).toBe('f1');
    expect(aMano.invoice).toBeNull();
  });

  /**
   * QUIEN PUSO LA PLATA (2026-10-11).
   *
   * El caso real: la pantalla listaba $202 de compras y la caja solo habia
   * soltado $142. Dos de esos rollos los pago el dueno de su bolsillo. El id ya
   * viajaba; sin el NOMBRE la pantalla no puede decirlo.
   */
  it('dice el nombre de quien la pago de su bolsillo, y null si fue la caja', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({ id: 'e-evanan', counterpartyId: 'cp1', counterparty: { name: 'Evanan' } }),
      gasto({ id: 'e-caja' }),
    ]);

    const [deEvanan, deLaCaja] = await service(prisma).purchases(ORG);
    expect(deEvanan.counterpartyName).toBe('Evanan');
    expect(deLaCaja.counterpartyId).toBeNull();
    expect(deLaCaja.counterpartyName).toBeNull();
  });

  /**
   * Y QUE ES, no solo quien (2026-10-11, shared 0.51.0).
   *
   * Lo que puso el prestamista NO es un aporte que el negocio le devuelva por
   * este lado: esa deuda ya vive en el saldo del prestamo, y contarla junto al
   * bolsillo del dueno seria contarla dos veces. Sin el tipo, la pantalla y el
   * pie del KPI no pueden distinguirlos.
   */
  it('dice tambien QUE es la contraparte, para no mezclar al prestamista con un bolsillo', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({ id: 'e-duenno', counterpartyId: 'cp1', counterparty: { name: 'Evanan', kind: 'OWNER' } }),
      gasto({
        id: 'e-prestamista',
        counterpartyId: 'cp9',
        counterparty: { name: 'Prestamista', kind: 'EXTERNAL_LENDER' },
      }),
      gasto({ id: 'e-caja' }),
    ]);

    const [duenno, prestamista, caja] = await service(prisma).purchases(ORG);
    expect(duenno.counterpartyKind).toBe('OWNER');
    expect(prestamista.counterpartyKind).toBe('EXTERNAL_LENDER');
    expect(caja.counterpartyKind).toBeNull();
  });

  /**
   * RECARGA O CON CARRETE (2026-10-20).
   *
   * ⚠️ Son TRES valores y `null` NO es "con carrete": es *no se registró*. Las
   * 95 compras anteriores a este campo valen `null`, y teñirlas de `false`
   * seria afirmar algo que nadie decidio — la trampa del `DEFAULT 'BUSINESS'`
   * de `paidBy`, que dejo 71 gastos diciendo que los pago el negocio.
   *
   * ⚠️ Y el campo va en la COMPRA, no en la ficha: la ficha
   * `PLA Basic Bambu Lab Blanco` tiene dos compras, una normal y una recarga.
   */
  it('dice si la compra fue recarga, con carrete, o si no se registro', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({ id: 'e-recarga', isRefill: true }),
      gasto({ id: 'e-carrete', isRefill: false }),
      gasto({ id: 'e-vieja' }),
    ]);

    const [recarga, carrete, vieja] = await service(prisma).purchases(ORG);
    expect(recarga.isRefill).toBe(true);
    // ⚠️ Con `g.isRefill || null` este seria `null` y la compra diria "no se
    // registro" habiendo sido registrada.
    expect(carrete.isRefill).toBe(false);
    expect(vieja.isRefill).toBeNull();
  });

  /**
   * Un tipo que el motor no conoce cae en null, o sea "lo puso la caja". Es lo
   * correcto y no lo inventado: sin saber que es esa contraparte no hay a
   * quien deberle, y suponer un tipo moveria plata en el desglose.
   */
  it('un tipo de contraparte desconocido no se inventa: cae en null', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({ id: 'e-raro', counterpartyId: 'cpX', counterparty: { name: 'Raro', kind: 'MARCIANO' } }),
    ]);

    const [raro] = await service(prisma).purchases(ORG);
    expect(raro.counterpartyKind).toBeNull();
    expect(raro.counterpartyName).toBe('Raro');
  });

  /**
   * EL SALDO ES DE LA FACTURA Y SALE DE `invoiceTotals`.
   *
   * El Cyan de octubre: factura de $25, la caja abono $15 y quedan $10 por
   * pagarle a StratoFill. Numeros a mano, y el hermano alcanzable al lado: una
   * factura saldada tiene que dar 0, o un saldo clavado pasaria igual.
   */
  it('deriva lo que falta pagar de la factura con invoiceTotals', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({
        id: 'e-cyan',
        purchaseInvoiceLineId: 'l1',
        purchaseInvoiceLine: {
          invoice: factura({
            lines: [linea({ quantity: 1, unitPrice: '25', received: 1 })],
            payments: [{ amount: '15', voidedAt: null }],
          }),
        },
      }),
      gasto({
        id: 'e-saldada',
        purchaseInvoiceLineId: 'l2',
        purchaseInvoiceLine: {
          invoice: factura({
            id: 'f2',
            lines: [linea({ quantity: 1, unitPrice: '25', received: 1 })],
            payments: [{ amount: '25', voidedAt: null }],
          }),
        },
      }),
    ]);

    const [cyan, saldada] = await service(prisma).purchases(ORG);
    expect(cyan.invoice).toEqual({
      id: 'f1',
      saldo: 10,
      total: 25,
      valorRecibido: 25,
      deuda: 10,
      lineas: 1,
      abonado: { total: 15, bolsillo: 0, saldoAFavor: 0, prestamista: 0 },
      bolsillos: [],
    });
    expect(saldada.invoice?.saldo).toBe(0);
  });

  /**
   * CUANTAS LINEAS TIENE LA FACTURA. Es lo que le permite a la pantalla decir
   * la verdad: $40 de una factura de cuatro lineas NO son $40 de este rollo, y
   * repartirlos entre las lineas seria una convencion inventada.
   */
  it('dice cuantas lineas tiene la factura, sin repartir el saldo entre ellas', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({
        id: 'e-de-cuatro',
        purchaseInvoiceLineId: 'l1',
        purchaseInvoiceLine: {
          invoice: factura({
            lines: [
              linea({ quantity: 1, unitPrice: '25', received: 1 }),
              linea({ quantity: 1, unitPrice: '25', received: 1 }),
              linea({ quantity: 1, unitPrice: '25', received: 1 }),
              linea({ quantity: 1, unitPrice: '25', received: 1 }),
            ],
            payments: [{ amount: '60', voidedAt: null }],
          }),
        },
      }),
    ]);

    const [c] = await service(prisma).purchases(ORG);
    // $100 pedidos menos $60 abonados: el saldo es de la factura ENTERA, no los
    // $10 de este renglon que daria repartirlo.
    expect(c.invoice?.saldo).toBe(40);
    expect(c.invoice?.lineas).toBe(4);
  });

  /**
   * EL PRECIO QUE TE COBRARON, no el que pediste. Pediste 2 a $7 y te
   * facturaron $7,50: la factura cuesta $15, no $14. Es la regla de
   * `invoiceTotals` (lo recibido vale lo que costo) y la razon por la que el
   * saldo NO se puede recalcular aca: `cantidad x precio pedido` menos los
   * abonos daria $4 y la pantalla de Compras diria $5.
   */
  it('el saldo cobra lo recibido al precio REAL de la entrega', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({
        id: 'e-mas-caro',
        purchaseInvoiceLineId: 'l1',
        purchaseInvoiceLine: {
          invoice: factura({
            lines: [
              linea({
                quantity: 2,
                unitPrice: '7',
                received: 2,
                expenses: [{ quantity: 2, amount: '15' }],
              }),
            ],
            payments: [{ amount: '10', voidedAt: null }],
          }),
        },
      }),
    ]);

    const [c] = await service(prisma).purchases(ORG);
    expect(c.invoice?.saldo).toBe(5);
  });

  /** Lo anulado no pago nada: la regla vive en el motor y aca se ejerce. */
  it('un abono ANULADO no baja el saldo de la factura', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({
        id: 'e-anulado',
        purchaseInvoiceLineId: 'l1',
        purchaseInvoiceLine: {
          invoice: factura({
            lines: [linea({ quantity: 1, unitPrice: '25', received: 1 })],
            payments: [{ amount: '15', voidedAt: new Date('2026-10-09T00:00:00Z') }],
          }),
        },
      }),
    ]);

    const [c] = await service(prisma).purchases(ORG);
    expect(c.invoice?.saldo).toBe(25);
  });

  /**
   * RENDIMIENTO: las facturas viajan en el `include`, no en una consulta por
   * fila. Con 40 compras en pantalla, una consulta por fila son 40 viajes a la
   * base para dibujar una linea de texto.
   */
  it('trae las facturas en la MISMA consulta, no una por fila', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({ id: 'e1', purchaseInvoiceLineId: 'l1', purchaseInvoiceLine: { invoice: factura() } }),
      gasto({
        id: 'e2',
        purchaseInvoiceLineId: 'l2',
        purchaseInvoiceLine: { invoice: factura({ id: 'f2' }) },
      }),
    ]);

    await service(prisma).purchases(ORG);

    expect(prisma.expense.findMany).toHaveBeenCalledTimes(1);
    const include = prisma.expense.findMany.mock.calls[0][0].include;
    expect(include.counterparty).toBeDefined();
    expect(include.purchaseInvoiceLine).toBeDefined();
  });

  it('solo trae los gastos ligados a un filamento, de la organización', async () => {
    const prisma = makePrisma();
    await service(prisma).purchases(ORG, '2026-08-01', '2026-08-31');

    const where = prisma.expense.findMany.mock.calls[0][0].where;
    expect(where.organizationId).toBe(ORG);
    expect(where.materialId).toEqual({ not: null });
    expect(where.date.gte.toISOString()).toBe('2026-08-01T00:00:00.000Z');
    expect(where.date.lte.toISOString()).toBe('2026-08-31T23:59:59.999Z');
  });
});

/** 31/08 a las 11:00 en Caracas: ya se puede cerrar agosto. */
const DIA_DE_CIERRE = new Date('2026-08-31T15:00:00Z');
/** 30/08 a las 11:00 en Caracas: todavía no. */
const ANTES_DE_TIEMPO = new Date('2026-08-30T15:00:00Z');

/**
 * El cierre es la ÚNICA escritura de conteos, y el bloqueo vive en el servidor:
 * estos tests son la regresión de seguridad (un límite solo en el botón no
 * protege nada).
 */
describe('Cierre del mes', () => {
  it('escribe TODAS las fichas: las que no vinieron quedan en 0', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockResolvedValue(null);

    await service(prisma).closeMonth(
      ORG,
      { month: '2026-08', counts: [{ materialId: 'm1', sealed: 2, inUse: 1, running: 0 }] },
      DIA_DE_CIERRE,
    );

    const escritas = prisma.stockCount.upsert.mock.calls.map(([arg]) => arg.create);
    expect(escritas).toHaveLength(3);
    expect(escritas.find((c) => c.materialId === 'm1')).toMatchObject({ sealed: 2, inUse: 1, running: 0 });
    expect(escritas.find((c) => c.materialId === 'm2')).toMatchObject({ sealed: 0, inUse: 0, running: 0 });
    // Los descontinuados entran a propósito: el cierre es la foto completa del estante.
    expect(escritas.find((c) => c.materialId === 'm3')).toMatchObject({ sealed: 0, inUse: 0, running: 0 });
    // Cada fila lleva la organización que puso el SERVIDOR (`closeMonth`), nunca una del body.
    expect(escritas.every((c) => c.organizationId === ORG)).toBe(true);
    // El mes va como el primer día en UTC, igual que StockCount.month.
    expect(prisma.stockCount.upsert.mock.calls[0][0].where.materialId_month.month.toISOString()).toBe(
      '2026-08-01T00:00:00.000Z',
    );
    expect(prisma.stockMonth.upsert.mock.calls[0][0].update).toEqual({ closedAt: DIA_DE_CIERRE });
    // Sin fila previa, la base usa la rama `create` del upsert del mes.
    expect(prisma.stockMonth.upsert.mock.calls[0][0].create).toMatchObject({
      organizationId: ORG,
      closedAt: DIA_DE_CIERRE,
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('al cerrar apaga el aviso de marca por identificar', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockResolvedValue(null);

    await service(prisma).closeMonth(ORG, { month: '2026-08', counts: [] }, DIA_DE_CIERRE);

    const updates = prisma.stockCount.upsert.mock.calls.map(([arg]) => arg.update);
    expect(updates).toHaveLength(3);
    expect(updates.every((u) => u.needsBrandCheck === false)).toBe(true);
  });

  it('antes del último día del mes no cierra ni escribe', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockResolvedValue(null);

    const intento = service(prisma).closeMonth(ORG, { month: '2026-08', counts: [] }, ANTES_DE_TIEMPO);

    await expect(intento).rejects.toBeInstanceOf(BadRequestException);
    await expect(intento).rejects.toThrow('31/08/2026');
    expect(prisma.stockCount.upsert).not.toHaveBeenCalled();
    expect(prisma.stockMonth.upsert).not.toHaveBeenCalled();
    // El chequeo de fecha va ANTES de tocar la base: ni siquiera abre la transacción.
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.stockMonth.findUnique).not.toHaveBeenCalled();
  });

  it('un mes cerrado no se vuelve a cerrar', async () => {
    const prisma = makePrisma(); // cerrado por defecto

    await expect(
      service(prisma).closeMonth(ORG, { month: '2026-08', counts: [] }, DIA_DE_CIERRE),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.stockCount.upsert).not.toHaveBeenCalled();
    expect(prisma.stockMonth.upsert).not.toHaveBeenCalled();
  });

  /**
   * Regresión IDOR: el falso imita a la base (cada org ve solo sus fichas), no
   * un id inventado que ni siquiera existe. Si `closeMonth` dejara de filtrar
   * `material.findMany` por `organizationId`, este test debe fallar.
   */
  it('una ficha de otra organización no se escribe', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockResolvedValue(null);
    // 'm-ajena' existe de verdad, pero en la organización B.
    prisma.material.findMany.mockImplementation(({ where }: { where: { organizationId: string } }) =>
      Promise.resolve(where.organizationId === ORG ? MATERIALES : [{ ...MATERIALES[0], id: 'm-ajena' }]),
    );

    await expect(
      service(prisma).closeMonth(
        ORG,
        { month: '2026-08', counts: [{ materialId: 'm-ajena', sealed: 5, inUse: 0, running: 0 }] },
        DIA_DE_CIERRE,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.stockCount.upsert).not.toHaveBeenCalled();
    expect(prisma.stockMonth.upsert).not.toHaveBeenCalled();
  });

  it('una ficha repetida se rechaza con su nombre', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockResolvedValue(null);
    const fila = { materialId: 'm1', sealed: 1, inUse: 0, running: 0 };

    const intento = service(prisma).closeMonth(ORG, { month: '2026-08', counts: [fila, fila] }, DIA_DE_CIERRE);

    await expect(intento).rejects.toBeInstanceOf(BadRequestException);
    await expect(intento).rejects.toThrow('PLA Creality Amarillo');
    expect(prisma.stockCount.upsert).not.toHaveBeenCalled();
    expect(prisma.stockMonth.upsert).not.toHaveBeenCalled();
  });
});

describe('Reabrir el mes', () => {
  it('lo deja abierto, anota cuándo y no toca los conteos', async () => {
    const prisma = makePrisma(); // cerrado por defecto

    await service(prisma).reopenMonth(ORG, { month: '2026-08' }, DIA_DE_CIERRE);

    expect(prisma.stockMonth.update.mock.calls[0][0].data).toEqual({ closedAt: null, reopenedAt: DIA_DE_CIERRE });
    expect(prisma.stockCount.upsert).not.toHaveBeenCalled();
  });

  it('un mes abierto no se reabre', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockResolvedValue(null);

    await expect(service(prisma).reopenMonth(ORG, { month: '2026-08' }, DIA_DE_CIERRE)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.stockMonth.update).not.toHaveBeenCalled();
  });
});

describe('Estado del mes', () => {
  it('dice si está cerrado y desde cuándo se puede cerrar', async () => {
    const prisma = makePrisma();

    const s = await service(prisma).monthStatus(ORG, '2026-08', ANTES_DE_TIEMPO);

    expect(s).toEqual({
      month: '2026-08',
      closed: true,
      closedAt: '2026-09-01T12:00:00.000Z',
      reopenedAt: null,
      rollosSinPesar: 0,
      pesosSobreElRolloLleno: [],
      canClose: false,
      closableFrom: '2026-08-31',
    });
  });

  it('un mes sin fila está abierto', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockResolvedValue(null);

    const s = await service(prisma).monthStatus(ORG, '2026-08', DIA_DE_CIERRE);

    expect(s).toMatchObject({ closed: false, closedAt: null, canClose: true });
  });
});

describe('Último mes cerrado', () => {
  it('es el mes más reciente con cierre', async () => {
    const prisma = makePrisma();
    prisma.stockMonth.findFirst.mockResolvedValue({ month: new Date('2026-08-01T00:00:00Z') });

    await expect(service(prisma).lastClosedMonth(ORG)).resolves.toBe('2026-08');
    expect(prisma.stockMonth.findFirst.mock.calls[0][0]).toMatchObject({
      where: { organizationId: ORG, closedAt: { not: null } },
      orderBy: { month: 'desc' },
    });
  });

  it('sin meses cerrados es null', async () => {
    const prisma = makePrisma();

    await expect(service(prisma).lastClosedMonth(ORG)).resolves.toBeNull();
  });
});

/**
 * EL PRECIO DE CADA TIPO (2026-10-10) — lo que la calculadora ofrece por
 * defecto. El motor puro vive en `shared/calc/filament-type-price.ts` y tiene
 * sus propios tests con los números a mano; acá se fija la PARTE DEL SERVIDOR:
 * de dónde salen las compras, que sean de ESTA organización y que el promedio
 * se DERIVE de ellas en vez de leer un número guardado.
 */
describe('Precio por tipo de filamento', () => {
  /** Un gasto de filamento como lo devuelve Prisma: `amount` es string. */
  function gasto(p: {
    amount: string;
    quantity: number | null;
    type?: string | null;
    rollGrams?: number;
    /** Día de negocio, guardado a MEDIANOCHE UTC (así nacen `Expense.date`). */
    date?: string;
  }) {
    return {
      amount: p.amount,
      quantity: p.quantity,
      // Por defecto, dentro de la ventana de 6 meses de `AHORA`.
      date: new Date(`${p.date ?? '2026-08-31'}T00:00:00.000Z`),
      material: { type: p.type ?? 'PLA', rollGrams: p.rollGrams ?? 1000 },
    };
  }

  /**
   * El instante de los tests, SIEMPRE a mano. Mediodía de Caracas, así que la
   * fecha de negocio y la UTC coinciden y los tests que no hablan de husos no
   * tienen que pensar en eso.
   */
  const AHORA = new Date('2026-10-10T16:00:00.000Z');

  it('deriva el promedio de las COMPRAS, ponderado por rollos', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({ amount: '25', quantity: 1 }),
      gasto({ amount: '180', quantity: 9 }),
      gasto({ amount: '38', quantity: 2, type: 'PETG' }),
    ]);

    const r = await service(prisma).typePrices(ORG, AHORA);

    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ type: 'PLA', rolls: 10, purchases: 2, rollGrams: 1000 });
    expect(r[0].rollPrice).toBeCloseTo(20.5, 10);
    expect(r[1]).toMatchObject({ type: 'PETG', rolls: 2 });
    expect(r[1].rollPrice).toBeCloseTo(19, 10);
  });

  it('solo mira los gastos de ESTA organización que tienen ficha de material', async () => {
    const prisma = makePrisma();
    await service(prisma).typePrices(ORG, AHORA);

    expect(prisma.expense.findMany.mock.calls[0][0]).toMatchObject({
      where: { organizationId: ORG, materialId: { not: null } },
    });
  });

  /**
   * ⚠️ La regla central del dominio: **los precios no se persisten, se
   * derivan.** `Material.rollPrice` existe y es el de la ÚLTIMA compra; si el
   * promedio saliera de ahí, un tipo quedaría cotizado al precio de su último
   * color comprado y el promedio sería decorativo.
   */
  it('NO lee el precio guardado en la ficha: sale de lo que se pagó', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([gasto({ amount: '40', quantity: 2 })]);

    const r = await service(prisma).typePrices(ORG, AHORA);

    expect(r[0].rollPrice).toBeCloseTo(20, 10);
    // La consulta no pide `rollPrice`: no hay por dónde colarse.
    expect(JSON.stringify(prisma.expense.findMany.mock.calls[0][0])).not.toContain('rollPrice');
    expect(prisma.material.findMany).not.toHaveBeenCalled();
  });

  it('un gasto sin rollos (`quantity` en null) no rompe ni cuenta', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({ amount: '20', quantity: null }),
      gasto({ amount: '40', quantity: 2, type: 'PETG' }),
    ]);

    const r = await service(prisma).typePrices(ORG, AHORA);

    expect(r.map((t) => t.type)).toEqual(['PETG']);
  });

  it('el rollo REGALADO no entra en el promedio', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({ amount: '80', quantity: 4 }),
      // `PLA Creality Azul oscuro`: se lo regalaron. Incluirlo daría 16.
      gasto({ amount: '0', quantity: 1 }),
    ]);

    const r = await service(prisma).typePrices(ORG, AHORA);

    expect(r[0].rollPrice).toBeCloseTo(20, 10);
    expect(r[0].rolls).toBe(4);
  });

  it('sin compras devuelve una lista vacía: no se ofrece ningún tipo en $0', async () => {
    const prisma = makePrisma();

    await expect(service(prisma).typePrices(ORG, AHORA)).resolves.toEqual([]);
  });

  /**
   * LA VENTANA DE 6 MESES (2026-10-10). El recorte lo hace `preciosPorTipo` en
   * shared y tiene sus propios tests; acá se fija EL CABLEADO, que es lo que
   * ningún test de función pura puede ver: que la consulta traiga la fecha, que
   * se lea como fecha de NEGOCIO y que el "hoy" salga de la hora de Venezuela.
   */
  it('trae la FECHA de la compra: sin ella no hay ventana que recortar', async () => {
    const prisma = makePrisma();
    await service(prisma).typePrices(ORG, AHORA);

    expect(prisma.expense.findMany.mock.calls[0][0]).toMatchObject({ select: { date: true } });
  });

  it('una compra de hace más de 6 meses no arrastra el promedio', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      // Hace un año, a $12 el rollo: con toda la historia el promedio daría
      // 17,33 y cada trabajo se cotizaría 13 % barato.
      gasto({ amount: '12', quantity: 1, date: '2025-10-01' }),
      gasto({ amount: '20', quantity: 1, date: '2026-09-01' }),
      gasto({ amount: '20', quantity: 1, date: '2026-10-01' }),
    ]);

    const r = await service(prisma).typePrices(ORG, AHORA);

    expect(r[0].rollPrice).toBeCloseTo(20, 10);
    expect(r[0].rolls).toBe(2);
    expect(r[0].stale).toBe(false);
  });

  it('un tipo sin compras recientes NO desaparece: sale con su última compra, marcado', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      gasto({ amount: '40', quantity: 2 }),
      gasto({ amount: '30', quantity: 2, type: 'ABS', date: '2026-01-15' }),
    ]);

    const r = await service(prisma).typePrices(ORG, AHORA);

    const abs = r.find((t) => t.type === 'ABS');
    expect(abs).toMatchObject({ rollPrice: 15, stale: true, lastPurchase: '2026-01-15' });
  });

  /**
   * ⚠️ **Las dos clases de fecha, y la mitad equivocada da el bug simétrico**
   * (ver "Fechas en UTC" en el CLAUDE.md):
   * - `Expense.date` es una fecha de NEGOCIO (medianoche UTC) y se lee con
   *   `toISOString()`. Pasarla por `businessDateKey` la corre un día ATRÁS.
   * - `now` es un INSTANTE y se lee con `businessDateKey`. Leerlo con
   *   `toISOString()` lo corre un día ADELANTE desde las 20:00 de Caracas.
   */
  it('"hoy" se decide en hora de VENEZUELA, no en UTC', async () => {
    const prisma = makePrisma();
    // 22:00 del 9 de octubre en Caracas, que en UTC ya es el 10.
    const anoche = new Date('2026-10-10T02:00:00.000Z');
    // La ventana arranca el 2026-04-09 (6 meses antes del 9), así que esta
    // compra entra. Leyendo "hoy" en UTC arrancaría el 10 y quedaría afuera:
    // el tipo saldría marcado como viejo teniendo una compra dentro.
    prisma.expense.findMany.mockResolvedValue([gasto({ amount: '20', quantity: 1, date: '2026-04-09' })]);

    const r = await service(prisma).typePrices(ORG, anoche);

    expect(r[0].stale).toBe(false);
  });

  it('la fecha de la COMPRA es de negocio: el día guardado es el que el dueño eligió', async () => {
    const prisma = makePrisma();
    // Primer día de la ventana (6 meses antes del 2026-10-10), justo en el
    // borde. Leída con `businessDateKey` se correría al 2026-04-09 y caería
    // afuera: el tipo saldría viejo por un día que nadie cambió.
    prisma.expense.findMany.mockResolvedValue([gasto({ amount: '20', quantity: 1, date: '2026-04-10' })]);

    const r = await service(prisma).typePrices(ORG, AHORA);

    expect(r[0]).toMatchObject({ stale: false, lastPurchase: '2026-04-10' });
  });

  it('un gasto sin fecha no rompe: cuenta como la compra más vieja', async () => {
    const prisma = makePrisma();
    prisma.expense.findMany.mockResolvedValue([
      { amount: '20', quantity: 1, date: null, material: { type: 'PLA', rollGrams: 1000 } },
    ]);

    const r = await service(prisma).typePrices(ORG, AHORA);

    expect(r[0]).toMatchObject({ rollPrice: 20, stale: true, lastPurchase: null });
  });
});


/**
 * CUÁNTO VALE EN DINERO EL FILAMENTO QUE QUEDA. La cuenta vive en
 * `valorDelInventario` (shared); acá se fija el CABLEADO: de dónde sale el
 * precio de cada ficha y, sobre todo, cuándo el resumen NO debe dar plata.
 */
describe('Valor del inventario', () => {
  const AGO = new Date('2026-08-01T00:00:00Z');

  /** El mock de gastos que sirve a las tres consultas que hace el resumen. */
  const conCompras = (materialIds: string[]) =>
    makePrisma({
      expense: {
        // Una compra de un rollo al precio de la ficha: con ella el promedio
        // ponderado da ese precio, que es lo que estos tests esperan.
        findMany: jest.fn().mockResolvedValue(
          materialIds.map((materialId) => ({
            materialId,
            quantity: 1,
            amount: Number(MATERIALES.find((m) => m.id === materialId)?.rollPrice),
            date: new Date('2026-08-05T00:00:00Z'),
          })),
        ),
      },
    });

  it('valora los rollos del mes cerrado con el promedio ponderado de cada ficha', async () => {
    const prisma = conCompras(['m1', 'm2']);
    prisma.stockCount.findMany.mockImplementation(({ where }: { where: { month: Date } }) =>
      Promise.resolve(
        where.month.getTime() === AGO.getTime()
          ? [
              // m1 a $20: 1 sellado (20) + 2 en uso (sin pesar: 0)
              { materialId: 'm1', sealed: 1, inUse: 2, running: 0, needsBrandCheck: false },
              // m2 a $22: 4 por acabarse (sin pesar: 0)
              { materialId: 'm2', sealed: 0, inUse: 0, running: 4, needsBrandCheck: false },
            ]
          : [],
      ),
    );

    const r = await service(prisma).summary(ORG, '2026-08');

    expect(r.valor).toEqual({
      sellados: 20,
      abiertosPesados: 0,
      abiertosEstimados: 0,
      total: 20,
      // Los 2 en uso + los 4 por acabarse sin balanza: son filas de un cierre VIEJO (sin
      // gramos estimados), así que valen 0 como antes de la fase 2.
      rollosSinPesar: 6,
      sinPrecio: 0,
    });
  });

  // ⚠️ La regla del cierre mensual: un mes ABIERTO no da números. Si diera
  // plata, el dueño leería un valor de inventario armado con un conteo a medio
  // hacer — justo lo que el cierre existe para evitar.
  it('un mes abierto no da valor', async () => {
    const prisma = conCompras(['m1']);
    prisma.stockMonth.findUnique.mockResolvedValue(null); // nunca se cerró
    prisma.stockCount.findMany.mockResolvedValue([
      { materialId: 'm1', sealed: 5, inUse: 0, running: 0, needsBrandCheck: false },
    ]);

    const r = await service(prisma).summary(ORG, '2026-08');

    expect(r.valor.total).toBe(0);
    expect(r.valor.rollosSinPesar).toBe(0);
  });

  // ⚠️ "Un default no es un dato": `rollPrice` existe en la ficha aunque nunca
  // se haya comprado (lo pone el alta a mano), así que usarlo diría "esto vale
  // X" sobre un precio que nadie pagó. Esos rollos se cuentan aparte.
  it('no valora una ficha que nunca se compró: sus rollos van a sinPrecio', async () => {
    const prisma = conCompras(['m1']); // m2 nunca se compró
    prisma.stockCount.findMany.mockImplementation(({ where }: { where: { month: Date } }) =>
      Promise.resolve(
        where.month.getTime() === AGO.getTime()
          ? [
              { materialId: 'm1', sealed: 1, inUse: 0, running: 0, needsBrandCheck: false },
              { materialId: 'm2', sealed: 2, inUse: 1, running: 0, needsBrandCheck: false },
            ]
          : [],
      ),
    );

    const r = await service(prisma).summary(ORG, '2026-08');

    expect(r.valor.total).toBe(20);
    expect(r.valor.sinPrecio).toBe(3);
  });
});

describe('Resumen del mes — fichas sin uso (conteo rápido, 2026-11-30)', () => {
  const NOV = new Date('2026-11-01T00:00:00Z');
  /** Noviembre cerrado: m1 con un rollo, m2 y m3 en 0. Compras según el caso. */
  function noviembre(
    compras: { materialId: string; date: string }[],
    cerrado = true,
    ultimoCerrado: Date | null = NOV,
  ) {
    const prisma = makePrisma();
    prisma.stockMonth.findFirst.mockResolvedValue(cerrado && ultimoCerrado ? { month: ultimoCerrado } : null);
    prisma.stockMonth.findUnique.mockImplementation(async ({ where }: { where: { organizationId_month: { month: Date } } }) =>
      cerrado && where.organizationId_month.month.getTime() === NOV.getTime() ? CERRADO : null,
    );
    prisma.stockCount.findMany.mockImplementation(async ({ where }: { where: { month: Date } }) =>
      where.month.getTime() === NOV.getTime()
        ? [
            { materialId: 'm1', sealed: 1, inUse: 0, running: 0, needsBrandCheck: false },
            { materialId: 'm2', sealed: 0, inUse: 0, running: 0, needsBrandCheck: false },
          ]
        : [],
    );
    // Respeta el tope `date.lt` de la consulta, como Postgres: sin eso, una compra POSTERIOR
    // al mes se vería igual con o sin tope y el test no distinguiría nada.
    const filas = compras.map((c) => ({ materialId: c.materialId, quantity: 1, amount: '20', date: new Date(`${c.date}T00:00:00Z`) }));
    prisma.expense.findMany.mockImplementation(async (args?: { where?: { date?: { lt?: Date } } }) =>
      filas.filter((x) => !args?.where?.date?.lt || x.date < args.where.date.lt),
    );
    return prisma;
  }

  it('una compra POSTERIOR al mes la salva: la ficha se usa hoy (revisión final)', async () => {
    const r = await service(noviembre([{ materialId: 'm2', date: '2026-12-05' }])).summary(ORG, '2026-11');
    expect(r.sinUso).toEqual([]);
  });

  it('un mes cerrado que NO es el último no sugiere nada (revisión final)', async () => {
    const r = await service(noviembre([], true, new Date('2026-12-01T00:00:00Z'))).summary(ORG, '2026-11');
    expect(r.sinUso).toEqual([]);
  });

  it('un mes cerrado trae sinUso con nombre, marca y color', async () => {
    const r = await service(noviembre([{ materialId: 'm2', date: '2026-08-15' }])).summary(ORG, '2026-11');
    // m1 tiene un rollo; m3 está descontinuada: queda solo m2.
    expect(r.sinUso).toEqual([{ materialId: 'm2', name: 'PLA Bambu Blanco', brand: 'Bambu Lab', color: 'Blanco' }]);
  });

  it('una compra dentro de la ventana la saca de la lista', async () => {
    const r = await service(noviembre([{ materialId: 'm2', date: '2026-09-01' }])).summary(ORG, '2026-11');
    expect(r.sinUso).toEqual([]);
  });

  it('un mes abierto trae sinUso vacío', async () => {
    const r = await service(noviembre([], false)).summary(ORG, '2026-11');
    expect(r.sinUso).toEqual([]);
  });
});

describe('Conteo de stock — gramosPrevios: el peso congelado del mes pasado', () => {
  const AGO = new Date('2026-08-01T00:00:00Z');
  function agosto(cerrado = true) {
    const prisma = makePrisma();
    prisma.stockMonth.findUnique.mockImplementation(async ({ where }: { where: { organizationId_month: { month: Date } } }) =>
      cerrado && where.organizationId_month.month.getTime() === AGO.getTime() ? CERRADO : null,
    );
    prisma.stockCount.findMany.mockImplementation(async ({ where }: { where: { month: Date } }) =>
      where.month.getTime() === AGO.getTime()
        ? [
            { materialId: 'm1', sealed: 0, inUse: 1, running: 1, needsBrandCheck: false, inUseGramos: 600, runningGramos: 120 },
            { materialId: 'm2', sealed: 1, inUse: 1, running: 0, needsBrandCheck: false, inUseGramos: null, runningGramos: null },
          ]
        : [],
    );
    return prisma;
  }
  const por = (filas: { materialId: string; gramosPrevios: unknown }[]) =>
    Object.fromEntries(filas.map((f) => [f.materialId, f.gramosPrevios]));

  it('trae los gramos congelados del mes anterior, por casilla', async () => {
    const filas = await service(agosto()).stock(ORG, '2026-09');
    expect(por(filas)).toEqual({
      m1: { inUse: 600, running: 120 },
      m2: { inUse: null, running: null },
      m3: null, // no estaba en el conteo de agosto
    });
  });

  it('con el mes anterior abierto viene null', async () => {
    const filas = await service(agosto(false)).stock(ORG, '2026-09');
    expect(filas.every((f) => f.gramosPrevios === null)).toBe(true);
  });
});

describe('Resumen — pronóstico de reposición (fase 3)', () => {
  const AGO = new Date('2026-08-01T00:00:00Z');
  const SEP = new Date('2026-09-01T00:00:00Z');

  /** Agosto y septiembre cerrados; amarillo se agota y blanco queda por acabarse. */
  function escenario(cierres: Date[]) {
    const prisma = makePrisma();
    prisma.stockMonth.findMany.mockResolvedValue(cierres.map((month) => ({ month, closedAt: CERRADO.closedAt })));
    prisma.stockCount.findMany.mockImplementation(({ where }: { where: { month: Date } }) =>
      Promise.resolve(
        where.month.getUTCMonth() === 8
          ? [{ materialId: 'm2', sealed: 0, inUse: 0, running: 1, needsBrandCheck: false }]
          : [
              { materialId: 'm1', sealed: 4, inUse: 0, running: 0, needsBrandCheck: false },
              // cierre viejo: 2 en uso sin pesar ni estimado → la fracción de HOY
              { materialId: 'm2', sealed: 0, inUse: 2, running: 0, needsBrandCheck: false },
            ],
      ),
    );
    prisma.expense.findMany.mockResolvedValue([
      { materialId: 'm1', quantity: 2, amount: 40, date: new Date('2026-09-10T00:00:00Z') },
    ]);
    prisma.settings.findUnique.mockResolvedValue({
      filamentoEstimadoEnUso: 0.4,
      filamentoEstimadoPorAcabarse: 0.1,
    } as never);
    return prisma;
  }

  it('cada color de la lista trae cuánto se gasta, cuánto queda y para cuántos días', async () => {
    const r = await service(escenario([SEP, AGO])).summary(ORG, '2026-09');
    const porColor = Object.fromEntries(r.restock.map((g) => [g.key, g.pronostico]));
    // Amarillo: 4 + 2 comprados − 0 = 6 por mes; no queda nada.
    expect(porColor['pla|amarillo']).toEqual({ porMes: 6, meses: 1, quedan: 0, dias: 0 });
    // Blanco: 2 × 0,4 − 1 × 0,1 = 0,7 por mes; quedan 0,1 → 4 días.
    expect(porColor['pla|blanco']).toEqual({ porMes: 0.7, meses: 1, quedan: 0.1, dias: 4 });
  });

  it('pide los cierres CERRADOS hasta el mes, de esta organización', async () => {
    const prisma = escenario([SEP, AGO]);
    await service(prisma).summary(ORG, '2026-09');
    expect(prisma.stockMonth.findMany.mock.calls[0][0]).toMatchObject({
      where: { organizationId: ORG, closedAt: { not: null }, month: { lte: SEP } },
    });
  });

  it('sin el mes anterior cerrado no hay pronóstico', async () => {
    const r = await service(escenario([SEP])).summary(ORG, '2026-09');
    expect(r.restock.length).toBeGreaterThan(0);
    expect(r.restock.every((g) => g.pronostico == null)).toBe(true);
  });
});

