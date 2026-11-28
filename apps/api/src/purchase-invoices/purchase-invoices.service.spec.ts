import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import {
  PurchaseInvoiceLineSchema,
  PurchaseInvoiceUpsertSchema,
  businessCash,
  purchaseCostPerRoll,
  MENSAJE_ENVIO_CON_ALGO_RECIBIDO,
  type CashLedger,
} from '@calc3d/shared';
import { PurchaseInvoicesService } from './purchase-invoices.module';
// La MISMA función que alimenta el `maintPerHour` de la calculadora y del
// recosteo de la tienda. Está acá para poder exigir que recibir una compra no
// la mueva, no para probar el módulo de impresoras.
import { derivedMaintenance } from '../printers/printers.module';

const ORG = 'org-A';
const OTRA = 'org-B';

/** Las fichas y contactos de las DOS organizaciones, en una sola tabla. */
const FILAS = {
  client: [
    { id: 'prov-mio', organizationId: ORG, name: 'StratoFill', type: 'SUPPLIER' },
    { id: 'cliente-mio', organizationId: ORG, name: 'Daelis', type: 'CLIENT' },
    { id: 'prov-ajeno', organizationId: OTRA, name: 'Ajeno', type: 'SUPPLIER' },
  ],
  material: [
    { id: 'mat-mio', organizationId: ORG },
    { id: 'mat-ajeno', organizationId: OTRA },
  ],
  printer: [{ id: 'imp-mia', organizationId: ORG }],
  component: [
    // «Argolla llavero» de producción: paquete de 100 que el dueño dejó a mano en $9,86.
    { id: 'ins-mio', organizationId: ORG, name: 'Argolla llavero', packagePrice: 9.86, unitsPerPackage: 100 },
    { id: 'ins-ajeno', organizationId: OTRA },
  ],
  counterparty: [
    { id: 'cp-mia', organizationId: ORG },
    { id: 'cp-ajena', organizationId: OTRA },
  ],
  cashAccount: [
    { id: 'acc-mia', organizationId: ORG },
    { id: 'acc-ajena', organizationId: OTRA },
  ],
  /**
   * ⚠️ `ExchangeRate` es un HISTORIAL: la vigente de un label es la fila más
   * nueva. Hay una vieja a propósito (240) para que usarla se note, y la misma
   * etiqueta en OTRA organización (999) para que el aislamiento se note.
   */
  exchangeRate: [
    { id: 'r1', organizationId: ORG, label: 'Binance / USDT', currencyCode: 'VES', rate: 240, createdAt: new Date('2026-11-01') },
    { id: 'r2', organizationId: ORG, label: 'Binance / USDT', currencyCode: 'VES', rate: 250, createdAt: new Date('2026-11-10') },
    { id: 'r3', organizationId: OTRA, label: 'Binance / USDT', currencyCode: 'VES', rate: 999, createdAt: new Date('2026-11-11') },
    { id: 'r4', organizationId: OTRA, label: 'Solo de otra', currencyCode: 'VES', rate: 500, createdAt: new Date('2026-11-11') },
    // Una tasa 1:1: con ella, lo pagado en la moneda pasa entero a USD y puede no entrar en la columna.
    { id: 'r5', organizationId: ORG, label: 'Paridad', currencyCode: 'USDT', rate: 1, createdAt: new Date('2026-11-11') },
  ],
};

/**
 * ⚠️ El mock MODELA la base: filtra por TODAS las claves del `where`. Uno que
 * devolviera siempre la fila pedida haría pasar los tests de aislamiento con y
 * sin el filtro por organización — el error de la fase 2.
 */
const coincide = (fila: Record<string, unknown>, where: Record<string, unknown>): boolean =>
  Object.entries(where).every(([k, v]) => {
    // `OR` e `in` también son operadores (la consulta de «la última compra legible»).
    if (k === 'OR') return (v as Record<string, unknown>[]).some((w) => coincide(fila, w));
    if (v && typeof v === 'object' && 'in' in (v as Record<string, unknown>)) {
      return ((v as { in: unknown[] }).in).includes(fila[k]);
    }
    if (v && typeof v === 'object' && (v as { not?: unknown }).not === null) return fila[k] != null;
    // ⚠️ `{ not: x }` es un OPERADOR de Prisma, no un valor. Compararlo con
    // `===` no casaba nunca, así que un `where` con `not` no encontraba NADA y
    // los tests de "no se rechaza contra sí misma" pasaban sin probar nada.
    if (v && typeof v === 'object' && 'not' in (v as Record<string, unknown>)) {
      return fila[k] !== (v as { not: unknown }).not;
    }
    // `{ gt: n }` también es un operador: sin esto, «compras con cantidad» no encontraba ninguna.
    if (v && typeof v === 'object' && 'gt' in (v as Record<string, unknown>)) {
      return typeof fila[k] === 'number' && (fila[k] as number) > ((v as { gt: number }).gt);
    }
    return fila[k] === v;
  });

/**
 * …y ORDENA como la base: por las claves del `orderBy`, en ese orden. Sin esto,
 * "la última recepción" se probaría leyendo la forma del `orderBy` en vez de
 * comprobar que se borra la fila correcta — la propiedad equivocada.
 */
const ordenar = (filas: Record<string, unknown>[], orderBy: unknown) => {
  const claves = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []) as Record<
    string,
    'asc' | 'desc'
  >[];
  return [...filas].sort((a, b) => {
    for (const o of claves) {
      const [k, dir] = Object.entries(o)[0];
      const av = a[k] as never;
      const bv = b[k] as never;
      if (av < bv) return dir === 'desc' ? 1 : -1;
      if (av > bv) return dir === 'desc' ? -1 : 1;
    }
    return 0;
  });
};

/** Lo que recibe una consulta del mock. Tiparlo evita un `any` por llamada. */
type Consulta = { where: Record<string, unknown>; orderBy?: unknown };

/**
 * `otras` son las DEMÁS facturas del mock, las que no se está tocando. Hacen
 * falta desde el saldo a favor: para saber cuánto tiene a favor un proveedor hay
 * que mirar TODAS sus facturas, y la de otra organización tiene que no estar.
 */
function makePrisma(
  factura?: Record<string, unknown>,
  gastos: Record<string, unknown>[] = [],
  otras: Record<string, unknown>[] = [],
) {
  const todas = [...(factura ? [factura] : []), ...otras];
  const tabla = (filas: Record<string, unknown>[]) => ({
    findFirst: jest.fn(({ where }: any) => Promise.resolve(filas.find((f) => coincide(f, where)) ?? null)),
  });
  return {
    cashReconciliation: { findMany: jest.fn().mockResolvedValue([]) },
    client: tabla(FILAS.client),
    printer: {
      ...tabla(FILAS.printer),
      create: jest.fn(() => Promise.resolve({ id: 'imp-nueva' })) as jest.Mock,
      // Para poder AFIRMAR que deshacer una recepción no borra la ficha.
      delete: jest.fn() as jest.Mock,
    },
    component: {
      ...tabla(FILAS.component),
      create: jest.fn(() => Promise.resolve({ id: 'ins-nuevo' })) as jest.Mock,
      // Para poder AFIRMAR que deshacer una recepción no borra la ficha.
      delete: jest.fn() as jest.Mock,
      updateMany: jest.fn(() => Promise.resolve({ count: 1 })) as jest.Mock,
    },
    counterparty: tabla(FILAS.counterparty),
    cashAccount: tabla(FILAS.cashAccount),
    exchangeRate: {
      // Ordena como la base: sin esto "la vigente" se probaría con el orden del array.
      findFirst: jest.fn(({ where, orderBy }: Consulta) =>
        Promise.resolve(
          ordenar(FILAS.exchangeRate.filter((f) => coincide(f, where)), orderBy)[0] ?? null,
        ),
      ),
    },
    purchaseInvoice: {
      // ⚠️ Filtra por el `where` como el resto: una factura de OTRA
      // organización no se alcanza. Devolverla siempre hacía pasar los tests de
      // aislamiento con y sin el filtro por organización.
      // ⚠️ ORDENA como la base. El correlativo pide "la de mayor `code`" con un
      // `orderBy`; un mock que lo ignorara devolvería la primera del array y el
      // test pasaría aunque el servicio pidiera el orden al revés.
      // ⚠️ Y ordena las LÍNEAS como la base: por el `orderBy` del `include`, si
      // lo hay; si no, en el orden en que estén guardadas (que en Postgres no
      // está garantizado). El desempate del reparto del envío depende de eso.
      findFirst: jest.fn(({ where, orderBy, include }: Consulta & { include?: any }) => {
        const f = ordenar(todas.filter((x) => coincide(x, where)), orderBy)[0];
        if (!f) return Promise.resolve(null);
        const orden = include?.lines?.orderBy;
        return Promise.resolve(
          orden ? { ...f, lines: ordenar((f.lines ?? []) as Record<string, unknown>[], orden) } : f,
        );
      }),
      findMany: jest.fn(({ where }: Consulta) =>
        Promise.resolve(todas.filter((f) => coincide(f, where))),
      ),
      create: jest.fn(({ data }: any) =>
        Promise.resolve({
          ...FACTURA_VACIA,
          ...data,
          // Las líneas vuelven con `expenses` porque el `include` las trae: una
          // factura recién creada no tiene ninguna recepción todavía.
          lines: (data.lines?.create ?? []).map((l: Record<string, unknown>) => ({
            expenses: [],
            ...l,
          })),
          payments: [],
        }),
      ),
      update: jest.fn(() => Promise.resolve(FACTURA_VACIA)),
      /**
       * La escritura CONDICIONAL del envío: respeta el `where` como la base,
       * incluido «ninguna línea con algo recibido» (`lines: { none: … }`), y
       * escribe de verdad. Así la carrera fijar-vs-recibir se mide sobre el
       * estado que deja el servicio y no sobre qué método llamó.
       */
      updateMany: jest.fn(({ where, data }: { where: Record<string, any>; data: Record<string, unknown> }) => {
        const { lines: filtroDeLineas, ...resto } = where;
        const minimo = filtroDeLineas?.none?.received?.gt;
        const filas = todas.filter(
          (f) =>
            coincide(f, resto) &&
            (minimo === undefined ||
              !((f.lines ?? []) as Record<string, any>[]).some((l) => l.received > minimo)),
        );
        filas.forEach((f) => Object.assign(f, data));
        return Promise.resolve({ count: filas.length });
      }),
      delete: jest.fn(() => Promise.resolve({})),
    },
    /**
     * El candado de la fila (`SELECT … FOR UPDATE`). El mock no puede bloquear
     * de verdad: lo que se prueba es que el servicio lo pida y que, DESPUÉS,
     * lea otra vez lo que va a usar.
     */
    $queryRaw: jest.fn(() => Promise.resolve([])) as jest.Mock,
    purchaseInvoiceLine: { deleteMany: jest.fn(), update: jest.fn() },
    material: {
      ...tabla(FILAS.material),
      create: jest.fn(() => Promise.resolve({ id: 'mat-nuevo' })) as jest.Mock,
      delete: jest.fn() as jest.Mock,
    },
    /**
     * Los gastos son la tabla que deshacer una recepción TOCA, así que el mock
     * escribe de verdad: `delete` saca la fila del array. Así el saldo de la
     * caja se puede medir sobre el estado que dejó el servicio y no sobre uno
     * escrito a mano al lado.
     */
    expense: {
      findFirst: jest.fn(({ where, orderBy }: Consulta) =>
        Promise.resolve(ordenar(gastos.filter((g) => coincide(g, where)), orderBy)[0] ?? null),
      ),
      /**
       * Recibir CREA el gasto, y el mock lo guarda de verdad: así «¿es la compra
       * más reciente de la ficha?» se responde contra lo que dejó el servicio.
       */
      create: jest.fn(({ data }: { data: any }) => {
        const fila = { id: `g-recibido-${gastos.length + 1}`, createdAt: new Date(), source: 'MANUAL', ...data };
        gastos.push(fila);
        return Promise.resolve(fila);
      }),
      delete: jest.fn(({ where }: { where: { id: string } }) => {
        const i = gastos.findIndex((g) => g.id === where.id);
        if (i >= 0) gastos.splice(i, 1);
        return Promise.resolve({});
      }),
    },
    purchaseInvoicePayment: {
      findFirst: jest.fn(() => Promise.resolve(null)),
      create: jest.fn(),
      update: jest.fn(),
      /**
       * ⚠️ Los abonos salen de las MISMAS facturas del mock, no de una lista
       * escrita al lado: así no pueden contradecirse, igual que en la base. Y
       * modela los filtros del servicio, incluido el anidado
       * (`invoice: { voidedAt: null }`), porque son reglas: la factura de destino
       * anulada devuelve el saldo.
       *
       * ⚠️ El abono ANULADO **sí sale** de acá, con su `voidedAt`: esa regla la
       * decide el motor, no el `where`. Filtrarlo en los dos lados dejaba la
       * guarda del motor sin efecto.
       */
      findMany: jest.fn(({ where }: Consulta) =>
        Promise.resolve(
          todas
            .flatMap((f) =>
              ((f.payments ?? []) as Record<string, unknown>[]).map(
                (p): Record<string, unknown> => ({ ...p, factura: f }),
              ),
            )
            .filter((p) => {
              const f = p.factura as Record<string, unknown>;
              if (where.organizationId && (p.organizationId ?? f.organizationId) !== where.organizationId)
                return false;
              if (where.voidedAt === null && p.voidedAt != null) return false;
              if (where.tomadoDeFacturaId && p.tomadoDeFacturaId == null) return false;
              if ((where.invoice as { voidedAt?: null } | undefined)?.voidedAt === null && f.voidedAt != null)
                return false;
              return true;
            }),
        ),
      ),
    },
  };
}

/** La transacción corre el callback contra el MISMO mock, como en Caja. */
function conTransaccion(base: ReturnType<typeof makePrisma>) {
  return { ...base, $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(base)) };
}

const FACTURA_VACIA = {
  id: 'f1',
  organizationId: ORG,
  date: new Date('2026-10-09'),
  expectedAt: null,
  reference: null,
  notes: null,
  supplier: null,
  voidedAt: null,
  voidReason: null,
  source: 'MANUAL',
  lines: [] as Record<string, unknown>[],
  payments: [] as Record<string, unknown>[],
};

const linea = (over: Record<string, unknown> = {}) => ({
  id: 'l1',
  materialId: 'mat-mio',
  printerId: null,
  componentId: null,
  nombreNuevo: null,
  nuevoTipo: null,
  quantity: 2,
  unitPrice: 25,
  received: 0,
  /** `null` = el proveedor no dijo si era recarga o si venía con carrete. */
  isRefill: null,
  material: { id: 'mat-mio', name: 'PLA Negro' },
  printer: null,
  component: null,
  /**
   * ⚠️ **Las recepciones de la línea SON sus gastos.** Cada recepción creó uno,
   * con su cantidad y su monto: ahí está guardado lo que COSTÓ. El `include`
   * los trae y `serializar` deriva de ellos el precio real de cada entrega.
   */
  expenses: [] as Record<string, unknown>[],
  ...over,
});

/** Una recepción, como la devuelve el `include`: su cantidad y lo que costó. */
const recepcion = (quantity: number, unitPrice: number, over: Record<string, unknown> = {}) => ({
  id: `g-${quantity}x${unitPrice}`,
  date: new Date('2026-10-10'),
  quantity,
  amount: Math.round(quantity * unitPrice * 10000) / 10000,
  ...over,
});

/** El recálculo del precio del rollo: lo suyo se prueba en Gastos. */
const expensesFalso = () => ({ recalcularPrecioDelRollo: jest.fn() });

const servicio = (p: ReturnType<typeof makePrisma>, exp = expensesFalso()) =>
  new PurchaseInvoicesService(conTransaccion(p) as never, exp as never);
const ALTA = { date: '2026-10-09', lines: [{ materialId: 'mat-mio', quantity: 2, unitPrice: 25 }] };

/**
 * ⚠️ Una línea es UNA cosa. Dos haría una línea que es dos; ninguna, una que
 * al recibirla no sabría qué meter al inventario.
 */
describe('PurchaseInvoiceLineSchema', () => {
  it.each([
    ['dos cosas a la vez', { materialId: 'm', printerId: 'p', quantity: 1, unitPrice: 1 }],
    ['ninguna cosa', { quantity: 1, unitPrice: 1 }],
    ['una ficha y un nombre nuevo', { materialId: 'm', nombreNuevo: 'Otro', quantity: 1, unitPrice: 1 }],
    // ⚠️ Algo nuevo SIN decir qué es: así se encargaba una impresora y nacía un
    // rollo. El contrato completo está en `shared/schemas/purchase-invoice.spec.ts`.
    ['algo nuevo sin decir qué es', { nombreNuevo: 'Impresora A2', quantity: 1, unitPrice: 300 }],
  ])('%s → se rechaza', (_, linea) => {
    expect(PurchaseInvoiceLineSchema.safeParse(linea).success).toBe(false);
  });

  // El hermano alcanzable: sin esto, lo de arriba pasaría con un schema que
  // rechazara TODO.
  it.each([
    ['un filamento', { materialId: 'm', quantity: 1, unitPrice: 1 }],
    ['una impresora', { printerId: 'p', quantity: 1, unitPrice: 1 }],
    [
      'un filamento nuevo con su nombre',
      { nombreNuevo: 'PLA Turquesa', nuevoTipo: 'MATERIAL', nuevoTipoFilamento: 'PLA', quantity: 1, unitPrice: 1 },
    ],
    [
      'una impresora nueva con su nombre',
      { nombreNuevo: 'Impresora A2', nuevoTipo: 'PRINTER', quantity: 1, unitPrice: 300 },
    ],
  ])('%s → se acepta', (_, linea) => {
    expect(PurchaseInvoiceLineSchema.safeParse(linea).success).toBe(true);
  });

  it('una factura sin líneas no compra nada', () => {
    expect(PurchaseInvoiceUpsertSchema.safeParse({ date: '2026-10-09', lines: [] }).success).toBe(false);
  });

  it('pedir cero no es pedir', () => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({ materialId: 'm', quantity: 0, unitPrice: 1 }).success,
    ).toBe(false);
  });
});

/**
 * REGRESIONES DE AISLAMIENTO: el proveedor, la ficha, la contraparte y la
 * cuenta viajan en el body. Con el id de otro negocio, su nombre saldría a la
 * vista y la factura quedaría atada a algo de afuera.
 */
describe('PurchaseInvoicesService — lo que viaja en el body', () => {
  it('un proveedor de OTRA organización → 404 y no escribe', async () => {
    const p = makePrisma();
    await expect(servicio(p).create(ORG, { ...ALTA, supplierId: 'prov-ajeno' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(p.purchaseInvoice.create).not.toHaveBeenCalled();
  });

  it('…y el MÍO sí se guarda', async () => {
    const p = makePrisma();
    await servicio(p).create(ORG, { ...ALTA, supplierId: 'prov-mio' } as never);
    expect(p.purchaseInvoice.create.mock.calls[0][0].data.supplierId).toBe('prov-mio');
  });

  it('un contacto que NO es proveedor tampoco sirve', async () => {
    const p = makePrisma();
    await expect(
      servicio(p).create(ORG, { ...ALTA, supplierId: 'cliente-mio' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('un filamento de OTRA organización → 404', async () => {
    const p = makePrisma();
    await expect(
      servicio(p).create(ORG, { date: '2026-10-09', lines: [{ materialId: 'mat-ajeno', quantity: 1, unitPrice: 5 }] } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('una contraparte de OTRA organización no puede abonar', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea()] });
    await expect(
      servicio(p).addPayment(ORG, 'f1', { date: '2026-10-09', amount: 10, counterpartyId: 'cp-ajena' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(p.purchaseInvoicePayment.create).not.toHaveBeenCalled();
  });

  it('…y la MÍA sí', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea()] });
    await servicio(p).addPayment(ORG, 'f1', { date: '2026-10-09', amount: 10, counterpartyId: 'cp-mia' } as never);
    expect(p.purchaseInvoicePayment.create.mock.calls[0][0].data.counterpartyId).toBe('cp-mia');
  });
});

/**
 * ⚠️ **La guarda que evita la doble carga por la puerta de atrás.** Una línea
 * con algo recibido ya creó un gasto; rehacerla lo dejaría apuntando a una
 * línea borrada y el `ON DELETE SET NULL` lo volvería un gasto normal — que SÍ
 * mueve la caja.
 */
describe('PurchaseInvoicesService — lo ya recibido no se toca', () => {
  it('corregir una factura con mercadería recibida → 400 y no borra líneas', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea({ received: 1 })] });

    await expect(servicio(p).update(ORG, 'f1', ALTA as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(p.purchaseInvoiceLine.deleteMany).not.toHaveBeenCalled();
  });

  // El hermano: la MISMA factura sin nada recibido sí se corrige.
  it('…sin nada recibido sí se corrige', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea({ received: 0 })] });

    await servicio(p).update(ORG, 'f1', ALTA as never);

    expect(p.purchaseInvoiceLine.deleteMany).toHaveBeenCalledWith({ where: { invoiceId: 'f1' } });
  });

  /**
   * EL CANDADO BLANDO DE LA ANULACIÓN (2026-11-07). Pasados 3 días desde que
   * se CARGÓ, anular pide un segundo sí.
   *
   * ⚠️ Va en el SERVIDOR, que es lo que estos tests cuidan: un candado que
   * viva solo en el botón no es un candado. Y es BLANDO a propósito — con la
   * confirmación la anulación se hace, porque el error que se descubre al
   * cuarto día es un caso real.
   */
  describe('plazo para anular', () => {
    const haceDias = (d: number) => new Date(Date.now() - d * 86_400_000);

    it('recién cargada se anula sin confirmar nada', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, createdAt: haceDias(1) });
      await servicio(p).void(ORG, 'f1', { reason: 'me equivoqué' });
      expect(p.purchaseInvoice.update).toHaveBeenCalled();
    });

    it('pasados los 3 días corta ANTES de escribir y dice cuántos pasaron', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, createdAt: haceDias(40) });
      await expect(servicio(p).void(ORG, 'f1', { reason: 'me equivoqué' })).rejects.toThrow(
        /se cargó hace 40 días/,
      );
      expect(p.purchaseInvoice.update).not.toHaveBeenCalled();
    });

    it('con la confirmación SÍ se anula, aunque sea vieja', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, createdAt: haceDias(40) });
      await servicio(p).void(ORG, 'f1', { reason: 'me equivoqué', confirmoFueraDePlazo: true });
      expect(p.purchaseInvoice.update).toHaveBeenCalled();
    });

    it('lo mismo vale para un abono', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, createdAt: haceDias(1) });
      p.purchaseInvoicePayment.findFirst.mockResolvedValue({
        id: 'ab1',
        invoiceId: 'f1',
        organizationId: ORG,
        voidedAt: null,
        createdAt: haceDias(40),
        date: new Date('2026-09-01'),
      } as never);
      await expect(
        servicio(p).voidPayment(ORG, 'f1', 'ab1', { reason: 'x' }),
      ).rejects.toThrow(/se cargó hace 40 días/);
      expect(p.purchaseInvoicePayment.update).not.toHaveBeenCalled();

      await servicio(p).voidPayment(ORG, 'f1', 'ab1', { reason: 'x', confirmoFueraDePlazo: true });
      expect(p.purchaseInvoicePayment.update).toHaveBeenCalled();
    });

    /**
     * ⚠️ La regla DURA gana: una factura con mercadería recibida no se anula
     * ni confirmando. Mandar a confirmar un camino cerrado es el error de
     * mensaje que este módulo ya cometió una vez.
     */
    it('la mercadería recibida gana sobre el plazo', async () => {
      const p = makePrisma({
        ...FACTURA_VACIA,
        createdAt: haceDias(40),
        lines: [linea({ received: 2 })],
      });
      await expect(
        servicio(p).void(ORG, 'f1', { reason: 'x', confirmoFueraDePlazo: true }),
      ).rejects.toThrow(/mercadería recibida/);
    });
  });

  it('anular una factura con mercadería recibida → 400', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea({ received: 2 })] });
    await expect(servicio(p).void(ORG, 'f1', { reason: 'me equivoqué' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('borrar una factura con abonos → 400: se anula, no se borra', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, payments: [{ id: 'ab1', amount: 10 }] });
    await expect(servicio(p).remove(ORG, 'f1')).rejects.toBeInstanceOf(BadRequestException);
    expect(p.purchaseInvoice.delete).not.toHaveBeenCalled();
  });

  it('…una sin abonos ni recepciones sí se borra', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea()] });
    await servicio(p).remove(ORG, 'f1');
    expect(p.purchaseInvoice.delete).toHaveBeenCalledWith({ where: { id: 'f1' } });
  });

  it('una factura anulada no acepta abonos', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, voidedAt: new Date(), lines: [linea()] });
    await expect(
      servicio(p).addPayment(ORG, 'f1', { date: '2026-10-09', amount: 10 } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('anular dos veces el mismo abono es 400, no un segundo registro', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea()] });
    p.purchaseInvoicePayment.findFirst.mockResolvedValue({ id: 'ab1', voidedAt: new Date() } as never);

    await expect(servicio(p).voidPayment(ORG, 'f1', 'ab1', { reason: 'x' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(p.purchaseInvoicePayment.update).not.toHaveBeenCalled();
  });
});

describe('PurchaseInvoicesService — las cuentas que devuelve', () => {
  it('deriva total, pagado y saldo de las líneas y los abonos', async () => {
    const p = makePrisma({
      ...FACTURA_VACIA,
      lines: [linea({ quantity: 2, unitPrice: 25 }), linea({ id: 'l2', quantity: 1, unitPrice: 10 })],
      payments: [
        { id: 'ab1', date: new Date('2026-10-09'), amount: 20, counterpartyId: null, counterparty: null, accountId: null, note: null, voidedAt: null, voidReason: null },
        { id: 'ab2', date: new Date('2026-10-09'), amount: 100, counterpartyId: null, counterparty: null, accountId: null, note: null, voidedAt: new Date(), voidReason: 'mal cargado' },
      ],
    });

    const f = await servicio(p).get(ORG, 'f1');

    expect(f.total).toBe(60); // 2×25 + 1×10
    expect(f.pagado).toBe(20); // el anulado no cuenta
    expect(f.saldo).toBe(40);
    expect(f.status).toEqual({ pago: 'PARCIAL', mercaderia: 'SIN_RECIBIR' });
  });
});

/**
 * RECIBIR: la mercadería entra al inventario. El dueño pidió **recepción
 * parcial** (pides 10, llegan 6), así que una línea se recibe de a tandas.
 */
describe('PurchaseInvoicesService — recibir', () => {
  const conLinea = (over: Record<string, unknown> = {}) =>
    makePrisma({ ...FACTURA_VACIA, supplierId: 'prov-mio', lines: [linea({ quantity: 10, unitPrice: 7, ...over })] });

  it('recibir 6 de 10 crea el gasto por 42 y sube lo recibido a 6', async () => {
    const p = conLinea();

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 6, date: '2026-10-09' } as never);

    const gasto = p.expense.create.mock.calls[0][0].data;
    expect(gasto.amount).toBe(42); // 6 × 7, NO los 70 de la línea entera
    expect(gasto.quantity).toBe(6);
    expect(gasto.materialId).toBe('mat-mio');
    expect(p.purchaseInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { received: 6 },
    });
  });

  /**
   * ⚠️ **La marca que impide la doble carga.** Sin ella, el gasto movería la
   * caja además de los abonos.
   */
  it('el gasto nace MARCADO con su línea de factura', async () => {
    const p = conLinea();

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    expect(p.expense.create.mock.calls[0][0].data.purchaseInvoiceLineId).toBe('l1');
  });

  it('recibir más de lo que falta → 400 y no escribe nada', async () => {
    const p = conLinea({ received: 8 });

    await expect(servicio(p).receive(ORG, 'f1', 'l1', { quantity: 3 } as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(p.expense.create).not.toHaveBeenCalled();
  });

  // El hermano: lo que SÍ falta se recibe.
  it('…y recibir exactamente lo que falta sí se puede', async () => {
    const p = conLinea({ received: 8 });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 2 } as never);

    expect(p.purchaseInvoiceLine.update.mock.calls[0][0].data.received).toBe(10);
  });

  it('una línea ya completa no se recibe otra vez', async () => {
    const p = conLinea({ received: 10 });
    await expect(servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('una línea de OTRA factura → 404', async () => {
    const p = conLinea();
    await expect(servicio(p).receive(ORG, 'f1', 'l-ajena', { quantity: 1 } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('una factura anulada no recibe', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, voidedAt: new Date(), lines: [linea()] });
    await expect(servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  /** Un color que nunca compraste no tiene ficha hasta que llega. */
  it('una línea con filamento nuevo CREA la ficha y le enlaza el gasto', async () => {
    const p = makePrisma({
      ...FACTURA_VACIA,
      lines: [
        linea({
          materialId: null,
          material: null,
          nombreNuevo: 'PLA Turquesa',
          nuevoTipo: 'MATERIAL',
          quantity: 2,
          unitPrice: 19,
        }),
      ],
    });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 2 } as never);

    expect((p.material.create.mock.calls[0][0] as { data: unknown }).data).toMatchObject({
      organizationId: ORG,
      name: 'PLA Turquesa',
      rollPrice: 19,
    });
    expect(p.expense.create.mock.calls[0][0].data.materialId).toBe('mat-nuevo');
    // ⚠️ Las DOS tablas: mirar solo la que esperas es cómo pasó desapercibido
    // el bug simétrico (una impresora que nacía como rollo).
    expect(p.printer.create).not.toHaveBeenCalled();
  });

  it('una impresora recibida es inversión, no consumible', async () => {
    const p = makePrisma({
      ...FACTURA_VACIA,
      lines: [linea({ materialId: null, material: null, printerId: 'imp-mia', printer: { id: 'imp-mia', name: 'A1' }, quantity: 1, unitPrice: 400 })],
    });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    const gasto = p.expense.create.mock.calls[0][0].data;
    expect(gasto.isInvestment).toBe(true);
    expect(gasto.category).toBe('EQUIPMENT');
    expect(gasto.printerId).toBe('imp-mia');
  });

  /** La misma regla que una compra directa: dos verdades serían una de más. */
  it('el precio del rollo lo recalcula el servicio de Gastos, no este', async () => {
    const p = conLinea();
    const exp = expensesFalso();

    await servicio(p, exp).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    expect(exp.recalcularPrecioDelRollo).toHaveBeenCalledWith(ORG, 'mat-mio');
  });

  it('el proveedor de la factura queda en el gasto', async () => {
    const p = conLinea();
    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);
    expect(p.expense.create.mock.calls[0][0].data.providerId).toBe('prov-mio');
  });
});

/**
 * QUE LA FACTURA REFLEJE LO QUE TE COBRARON (fase 2).
 *
 * Pediste 10 rollos a $7 y el proveedor te factura $7,50. **La línea guarda lo
 * que PEDISTE y cada recepción lo que COSTÓ.** Hasta acá había que corregir la
 * línea antes de recibir, y con algo ya recibido no se podía por ninguna puerta.
 *
 * ⚠️ **La recepción no estrena tabla: su registro ES el gasto** que ya creaba.
 * Ahí viven la cantidad y el monto, o sea el precio real. Guardarlo otra vez al
 * lado sería una segunda verdad sobre la misma entrega, y el día que una de las
 * dos cambie la factura y el gasto dirían cosas distintas de la misma compra.
 */
describe('PurchaseInvoicesService — recibir al precio que te cobraron', () => {
  const conLinea = (over: Record<string, unknown> = {}) =>
    makePrisma({
      ...FACTURA_VACIA,
      supplierId: 'prov-mio',
      lines: [linea({ quantity: 10, unitPrice: 7, ...over })],
    });

  it('6 a $7,50 informados crean el gasto por 45, no por los 42 de la línea', async () => {
    const p = conLinea();

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 6, unitPrice: 7.5 } as never);

    const gasto = p.expense.create.mock.calls[0][0].data;
    expect(gasto.amount).toBe(45);
    expect(gasto.quantity).toBe(6);
  });

  /** El caso normal: no informas nada y vale lo pactado. */
  it('sin precio informado se usa el de la línea: 6 × $7 = 42', async () => {
    const p = conLinea();

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 6 } as never);

    expect(p.expense.create.mock.calls[0][0].data.amount).toBe(42);
  });

  /** Un rollo regalado es un dato verdadero, y 0 no es "no informó nada". */
  it('un precio informado de 0 se respeta: el gasto es 0, no el de la línea', async () => {
    const p = conLinea();

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 2, unitPrice: 0 } as never);

    expect(p.expense.create.mock.calls[0][0].data.amount).toBe(0);
  });

  /**
   * ⚠️ **La línea NO se reescribe.** Es el pedido: lo que acordaste a $7 sigue
   * siendo $7, y por eso lo que falta llegar se sigue valuando a ese precio.
   * Pisarla dejaría la factura sin memoria de lo pactado.
   */
  it('informar otro precio no toca el precio PEDIDO de la línea', async () => {
    const p = conLinea();

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 6, unitPrice: 7.5 } as never);

    const escrituras = p.purchaseInvoiceLine.update.mock.calls.map(
      ([c]: [{ data: unknown }]) => c.data,
    );
    expect(escrituras).toEqual([{ received: 6 }]);
  });

  /**
   * ⚠️ **El precio de cotización sigue al precio REAL.** Lo fija
   * `recalcularPrecioDelRollo` leyendo el MONTO de la última compra, así que
   * informar $7,50 tiene que dejar $7,50 y no los $7 que pediste: si no, la
   * calculadora cotizaría con un precio que nadie pagó.
   */
  it('el monto del gasto ÷ sus rollos da el precio real: 45 ÷ 6 = 7,50', async () => {
    const p = conLinea();
    const exp = expensesFalso();

    await servicio(p, exp).receive(ORG, 'f1', 'l1', { quantity: 6, unitPrice: 7.5 } as never);

    const gasto = p.expense.create.mock.calls[0][0].data;
    expect(purchaseCostPerRoll(gasto.amount, gasto.quantity)).toBe(7.5);
    expect(exp.recalcularPrecioDelRollo).toHaveBeenCalledWith(ORG, 'mat-mio');
  });

  /** La ficha que nace al recibir nace con lo que COSTÓ, no con lo pedido. */
  it('un filamento nuevo nace con el precio informado, no con el de la línea', async () => {
    const p = makePrisma({
      ...FACTURA_VACIA,
      lines: [
        linea({
          materialId: null,
          material: null,
          nombreNuevo: 'PLA Turquesa',
          nuevoTipo: 'MATERIAL',
          quantity: 2,
          unitPrice: 19,
        }),
      ],
    });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 2, unitPrice: 21.5 } as never);

    const ficha = (p.material.create.mock.calls[0][0] as { data: { rollPrice: number } }).data;
    expect(ficha.rollPrice).toBe(21.5);
    expect(p.printer.create).not.toHaveBeenCalled();
  });

  it('una impresora nueva también nace con el precio informado', async () => {
    const p = makePrisma({
      ...FACTURA_VACIA,
      lines: [
        linea({
          materialId: null,
          material: null,
          nombreNuevo: 'Impresora A2',
          nuevoTipo: 'PRINTER',
          quantity: 1,
          unitPrice: 300,
        }),
      ],
    });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, unitPrice: 325 } as never);

    const maquina = (p.printer.create.mock.calls[0][0] as { data: { price: number } }).data;
    expect(maquina.price).toBe(325);
    expect(p.material.create).not.toHaveBeenCalled();
  });

  it('el precio informado no habilita recibir más de lo que falta', async () => {
    const p = conLinea({ received: 8 });

    await expect(
      servicio(p).receive(ORG, 'f1', 'l1', { quantity: 3, unitPrice: 7.5 } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(p.expense.create).not.toHaveBeenCalled();
  });
});

/**
 * EL TOTAL DE LA FACTURA, con lo recibido a su precio real.
 *
 * ⚠️ Los números están **clavados**: 6 recibidos a $7,50 más 4 pendientes a $7
 * son **73**. No 70 (ignorar lo que te cobraron) ni 75 (cobrarle el precio real
 * a mercadería que todavía no llegó).
 */
describe('PurchaseInvoicesService — el total con el precio real', () => {
  const conRecepciones = (
    recepciones: Record<string, unknown>[],
    over: Record<string, unknown> = {},
    payments: Record<string, unknown>[] = [],
  ) =>
    makePrisma({
      ...FACTURA_VACIA,
      lines: [linea({ quantity: 10, unitPrice: 7, received: 6, expenses: recepciones, ...over })],
      payments,
    });

  it('6 a $7,50 + 4 pendientes a $7 = 73', async () => {
    const f = await servicio(conRecepciones([recepcion(6, 7.5)])).get(ORG, 'f1');

    expect(f.total).toBe(73);
    expect(f.pedido).toBe(10);
    expect(f.recibido).toBe(6);
    expect(f.porRecibir).toBe(4);
  });

  it('abonados 70 sobre una factura de 73: faltan 3', async () => {
    const f = await servicio(
      conRecepciones([recepcion(6, 7.5)], {}, [
        {
          id: 'ab1',
          date: new Date('2026-10-05'),
          amount: 70,
          counterpartyId: null,
          counterparty: null,
          accountId: null,
          note: null,
          voidedAt: null,
          voidReason: null,
        },
      ]),
    ).get(ORG, 'f1');

    expect(f.total).toBe(73);
    expect(f.saldo).toBe(3);
    expect(f.aFavor).toBe(0);
    expect(f.status.pago).toBe('PARCIAL');
  });

  /** Sin recepciones registradas (toda la base de antes) el total no se mueve. */
  it('una línea recibida sin recepciones sigue dando 70', async () => {
    const f = await servicio(conRecepciones([])).get(ORG, 'f1');

    expect(f.total).toBe(70);
  });

  /** Dos entregas a precios distintos, cada una con el suyo. */
  it('3 a $7,50 + 3 a $8 + 4 pendientes a $7 = 74,50', async () => {
    const f = await servicio(conRecepciones([recepcion(3, 7.5), recepcion(3, 8)])).get(ORG, 'f1');

    expect(f.total).toBe(74.5);
  });

  /**
   * ⚠️ La pantalla tiene que poder AVISAR, así que la recepción viaja con su
   * precio. Un total que cambia sin decir por qué es un número que miente de la
   * peor manera: la que no se nota.
   */
  it('cada línea viaja con sus recepciones y el precio de cada una', async () => {
    const f = await servicio(conRecepciones([recepcion(6, 7.5)])).get(ORG, 'f1');

    expect(f.lines[0].recepciones).toEqual([
      { id: 'g-6x7.5', date: '2026-10-10T00:00:00.000Z', quantity: 6, unitPrice: 7.5 },
    ]);
  });

  /**
   * Un gasto sin cantidad no dice a cuánto salió la unidad: sus unidades valen
   * lo pedido en vez de valer 0, que haría desaparecer plata del total.
   */
  it('una recepción sin cantidad no vale 0: esas unidades valen lo pedido', async () => {
    const f = await servicio(
      conRecepciones([recepcion(6, 7.5, { quantity: null, amount: 45 })]),
    ).get(ORG, 'f1');

    expect(f.total).toBe(70);
  });
});

/**
 * DESHACER UNA RECEPCIÓN QUE TENÍA SU PROPIO PRECIO.
 *
 * ⚠️ Con dos entregas a precios distintos, deshacer tiene que revertir **la que
 * corresponde** —la última— y no una cualquiera: borrar la barata dejaría la
 * factura cobrando la cara por mercadería que se fue.
 */
describe('PurchaseInvoicesService — deshacer con precios distintos por recepción', () => {
  const gastoDe = (id: string, quantity: number, unitPrice: number, date: string) => ({
    id,
    organizationId: ORG,
    purchaseInvoiceLineId: 'l1',
    date: new Date(date),
    createdAt: new Date(date + 'T10:00:00Z'),
    quantity,
    amount: Math.round(quantity * unitPrice * 10000) / 10000,
    materialId: 'mat-mio',
    printerId: null,
  });

  it('borra la ÚLTIMA entrega (4 a $8) y no la primera (6 a $7,50)', async () => {
    const gastos = [
      gastoDe('g-barata', 6, 7.5, '2026-10-05'),
      gastoDe('g-cara', 4, 8, '2026-10-09'),
    ];
    const p = makePrisma(
      {
        ...FACTURA_VACIA,
        lines: [linea({ quantity: 10, unitPrice: 7, received: 10, expenses: gastos })],
      },
      gastos,
    );

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(p.expense.delete).toHaveBeenCalledWith({ where: { id: 'g-cara' } });
    expect(p.expense.delete).not.toHaveBeenCalledWith({ where: { id: 'g-barata' } });
    // 10 recibidos − los 4 de ESA entrega.
    expect(p.purchaseInvoiceLine.update.mock.calls[0][0].data.received).toBe(6);
  });

  /**
   * El número CLAVADO del total después de deshacer: se va la entrega de 4 a $8
   * (32) y queda 6 a $7,50 + 4 pendientes a $7 = **73**. Se mide sobre el
   * estado que dejó el servicio, no sobre uno escrito a mano al lado.
   */
  it('el total vuelve a 73: lo que quedó, a su precio, y lo pendiente al pedido', async () => {
    const gastos = [
      gastoDe('g-barata', 6, 7.5, '2026-10-05'),
      gastoDe('g-cara', 4, 8, '2026-10-09'),
    ];
    const lineas = [linea({ quantity: 10, unitPrice: 7, received: 10, expenses: gastos })];
    const p = makePrisma({ ...FACTURA_VACIA, lines: lineas }, gastos);

    // 6×7,5 + 4×8 = 77 antes de deshacer.
    expect((await servicio(p).get(ORG, 'f1')).total).toBe(77);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    // El mock no reescribe la factura leída: se la deja como la dejó el
    // servicio (un gasto menos, 6 recibidos) y se vuelve a preguntar.
    lineas[0].received = 6;
    expect((await servicio(p).get(ORG, 'f1')).total).toBe(73);
  });
});

/**
 * ⚠️ **EL PRECIO REAL NO MUEVE LA CAJA.** El gasto que nace al recibir lleva su
 * marca de factura: su plata ya se contó al abonar. Que el monto cambie porque
 * te cobraron otra cosa **no puede** mover el saldo — si lo moviera, volvería la
 * doble carga que la factura vino a evitar, ahora por una cifra distinta.
 *
 * El número está **CLAVADO**: $30,00 antes y después.
 */
describe('PurchaseInvoicesService — el precio real tampoco mueve la caja', () => {
  const caja = (gastos: Record<string, unknown>[]): CashLedger => ({
    sales: [{ id: 'v1', date: '2026-10-02', amount: 100 }],
    orderPayments: [],
    expenses: gastos.map((g) => ({
      id: g.id as string,
      date: '2026-10-10',
      amount: Number(g.amount),
      payer: null,
      isInvestment: false,
      isFilament: true,
      refundable: true,
      fromInvoice: g.purchaseInvoiceLineId != null,
    })),
    // ESTO es lo que movió la plata: los $70 abonados.
    purchasePayments: [
      { id: 'ab1', date: '2026-10-05', amount: 70, payer: null, refundable: true, reparto: { filament: 1 } },
    ],
    loanPayments: [],
    movements: [],
  });

  const gastoReal = {
    id: 'g-real',
    organizationId: ORG,
    purchaseInvoiceLineId: 'l1',
    date: new Date('2026-10-10'),
    createdAt: new Date('2026-10-10T10:00:00Z'),
    quantity: 6,
    // 6 × $7,50: el precio que te cobraron, no los $42 que pediste.
    amount: 45,
    materialId: 'mat-mio',
    printerId: null,
  };

  it('el saldo queda IDÉNTICO antes y después de deshacer: $30,00', async () => {
    const gastos = [{ ...gastoReal }];
    const p = makePrisma(
      {
        ...FACTURA_VACIA,
        lines: [linea({ quantity: 10, unitPrice: 7, received: 6, expenses: gastos })],
      },
      gastos,
    );

    expect(businessCash(caja(gastos)).balance).toBe(30); // 100 cobrados − 70 abonados

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(gastos).toHaveLength(0);
    expect(businessCash(caja(gastos)).balance).toBe(30);
  });

  /**
   * El contrafáctico, para que el 30 tenga dientes: sin la marca, ese gasto de
   * $45 —el precio REAL, no los $42 del pedido— sí movería la caja.
   */
  it('si se perdiera la marca, el saldo bajaría los 45 REALES: −15', () => {
    const sinMarca = caja([{ id: 'g-real', amount: 45, purchaseInvoiceLineId: null }]);

    expect(businessCash(sinMarca).balance).toBe(-15); // 100 − 70 − 45
  });
});

/**
 * ENCARGAR UNA IMPRESORA QUE TODAVÍA NO TIENES.
 *
 * ⚠️ Hasta acá "algo que todavía no tienes" creaba **siempre** una ficha de
 * filamento: encargar una impresora nueva te dejaba un rollo llamado "Impresora
 * A2". Y una impresora nueva es, por definición, la que no está en el catálogo:
 * es el caso normal al comprar una máquina, no el raro.
 *
 * Cada test afirma sobre **las DOS tablas**. Mirar solo la que esperas es
 * exactamente cómo este bug pasó desapercibido.
 */
describe('PurchaseInvoicesService — recibir algo que todavía no tienes', () => {
  const conNueva = (over: Record<string, unknown>) =>
    makePrisma({
      ...FACTURA_VACIA,
      supplierId: 'prov-mio',
      lines: [linea({ materialId: null, material: null, printerId: null, printer: null, ...over })],
    });

  const IMPRESORA = { nombreNuevo: 'Impresora A2', nuevoTipo: 'PRINTER', quantity: 1, unitPrice: 300 };

  it('recibir una impresora nueva CREA la impresora y NO un filamento', async () => {
    const p = conNueva(IMPRESORA);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    expect((p.printer.create.mock.calls[0][0] as { data: unknown }).data).toMatchObject({
      organizationId: ORG,
      name: 'Impresora A2',
      price: 300,
    });
    expect(p.material.create).not.toHaveBeenCalled();
  });

  it('la línea queda repuntada a la impresora recién creada', async () => {
    const p = conNueva(IMPRESORA);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    expect(p.purchaseInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { printerId: 'imp-nueva' },
    });
  });

  /**
   * ⚠️ El gasto distingue EQUIPMENT/CONSUMABLE e `isInvestment` por el
   * `printerId`. Una impresora que naciera sin repuntar la línea caería como
   * consumible y quedaría fuera de la reposición de equipos.
   */
  it('el gasto de la impresora nueva es inversión en equipo, no consumible', async () => {
    const p = conNueva(IMPRESORA);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    const gasto = p.expense.create.mock.calls[0][0].data;
    expect(gasto.category).toBe('EQUIPMENT');
    expect(gasto.isInvestment).toBe(true);
    expect(gasto.printerId).toBe('imp-nueva');
    expect(gasto.materialId).toBeNull();
  });

  /** Horas de vida y consumo quedan en el default: se corrigen desde el catálogo. */
  it('la impresora nace solo con el precio de la compra', async () => {
    const p = conNueva(IMPRESORA);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    const data = (p.printer.create.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(Object.keys(data).sort()).toEqual(['name', 'organizationId', 'price']);
  });

  /** Una impresora no tiene gramos de rollo: mandarlos no puede inventar nada. */
  it('los gramos del rollo no se cuelan en una impresora', async () => {
    const p = conNueva(IMPRESORA);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, rollGrams: 1000 } as never);

    expect(p.material.create).not.toHaveBeenCalled();
    expect(
      (p.printer.create.mock.calls[0][0] as { data: Record<string, unknown> }).data.rollGrams,
    ).toBeUndefined();
  });

  /**
   * ⚠️ El schema Zod ya lo frena al cargar la factura, pero una fila vieja (o
   * un script) puede tener `nombreNuevo` sin tipo. Adivinar es lo que producía
   * el bug: mejor 400 que un rollo llamado "Impresora A2".
   */
  it('algo nuevo SIN tipo → 400 y no crea ninguna de las dos fichas', async () => {
    const p = conNueva({ nombreNuevo: 'Impresora A2', nuevoTipo: null, quantity: 1, unitPrice: 300 });

    await expect(servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(p.material.create).not.toHaveBeenCalled();
    expect(p.printer.create).not.toHaveBeenCalled();
    expect(p.expense.create).not.toHaveBeenCalled();
  });

  // El hermano alcanzable: la MISMA línea con su tipo sí se recibe.
  it('…y con el tipo puesto sí se recibe', async () => {
    const p = conNueva(IMPRESORA);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    expect(p.printer.create).toHaveBeenCalled();
    expect(p.expense.create).toHaveBeenCalled();
  });

  /** El precio del rollo no existe para una impresora: no hay nada que recalcular. */
  it('recibir una impresora no toca el precio de ningún rollo', async () => {
    const p = conNueva(IMPRESORA);
    const exp = expensesFalso();

    await servicio(p, exp).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    // Se llama igual (es un no-op sin ficha): lo que no puede pasar es que
    // llegue con el id de un filamento, porque eso sería un rollo inventado.
    expect(exp.recalcularPrecioDelRollo).not.toHaveBeenCalledWith(ORG, expect.any(String));
  });
});

/** Lo que la línea declara tiene que SOBREVIVIR al guardado y a la lectura. */
describe('PurchaseInvoicesService — nuevoTipo viaja hasta la base y vuelve', () => {
  it('create guarda el tipo de lo nuevo', async () => {
    const p = makePrisma();

    await servicio(p).create(ORG, {
      date: '2026-10-11',
      lines: [{ nombreNuevo: 'Impresora A2', nuevoTipo: 'PRINTER', quantity: 1, unitPrice: 300 }],
    } as never);

    expect(p.purchaseInvoice.create.mock.calls[0][0].data.lines.create[0]).toMatchObject({
      nombreNuevo: 'Impresora A2',
      nuevoTipo: 'PRINTER',
    });
  });

  it('una línea del catálogo lo guarda en null', async () => {
    const p = makePrisma();

    await servicio(p).create(ORG, ALTA as never);

    expect(p.purchaseInvoice.create.mock.calls[0][0].data.lines.create[0].nuevoTipo).toBeNull();
  });

  /** Sin esto la pantalla no puede decir qué va a nacer ni pedir los gramos. */
  it('la factura que lee la pantalla trae el tipo de lo nuevo', async () => {
    const p = makePrisma({
      ...FACTURA_VACIA,
      lines: [
        linea({ materialId: null, material: null, nombreNuevo: 'Impresora A2', nuevoTipo: 'PRINTER' }),
      ],
    });

    const f = await servicio(p).get(ORG, 'f1');

    expect(f.lines[0].nuevoTipo).toBe('PRINTER');
  });
});

/**
 * DESHACER UNA RECEPCIÓN — la salida del callejón.
 *
 * ⚠️ Con el gasto de factura intocable desde Gastos, una línea YA RECIBIDA no
 * se podía corregir por NINGUNA puerta: los cuatro mensajes se mandaban unos a
 * otros en círculo. Esto es el inverso exacto de `receive()`: cada recepción
 * creó UN gasto con su cantidad, y deshacerla borra **ese** gasto y baja
 * `received` en esa misma cantidad. No es un borrado libre.
 */
describe('PurchaseInvoicesService — deshacer una recepción', () => {
  /** Un gasto de recepción, el espejo de `receive()`. */
  const gasto = (over: Record<string, unknown> = {}) => ({
    id: 'g1',
    organizationId: ORG,
    purchaseInvoiceLineId: 'l1',
    date: new Date('2026-10-10'),
    createdAt: new Date('2026-10-10T10:00:00Z'),
    quantity: 6,
    amount: 42,
    materialId: 'mat-mio',
    printerId: null,
    ...over,
  });

  const conRecibido = (
    over: Record<string, unknown> = {},
    gastos: Record<string, unknown>[] = [gasto()],
  ) =>
    makePrisma(
      {
        ...FACTURA_VACIA,
        supplierId: 'prov-mio',
        lines: [linea({ quantity: 10, unitPrice: 7, received: 6, ...over })],
      },
      gastos,
    );

  it('borra el gasto de la recepción y baja lo recibido en SU cantidad', async () => {
    const p = conRecibido();

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(p.expense.delete).toHaveBeenCalledWith({ where: { id: 'g1' } });
    expect(p.purchaseInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { received: 0 }, // 6 recibidos − los 6 de ese gasto
    });
  });

  /** Dos recepciones parciales: se deshace la ÚLTIMA, no cualquiera. */
  it('deshace la última recepción por fecha, no cualquiera', async () => {
    const p = conRecibido({ received: 10 }, [
      gasto({ id: 'g-vieja', date: new Date('2026-10-05'), quantity: 6 }),
      gasto({ id: 'g-ultima', date: new Date('2026-10-09'), quantity: 4 }),
    ]);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(p.expense.delete).toHaveBeenCalledWith({ where: { id: 'g-ultima' } });
    expect(p.purchaseInvoiceLine.update.mock.calls[0][0].data.received).toBe(6);
  });

  /** Mismo día, dos recepciones: desempata por `createdAt`. */
  it('con la misma fecha desempata por createdAt', async () => {
    const p = conRecibido({ received: 10 }, [
      gasto({ id: 'g-manana', createdAt: new Date('2026-10-10T09:00:00Z'), quantity: 6 }),
      gasto({ id: 'g-tarde', createdAt: new Date('2026-10-10T17:00:00Z'), quantity: 4 }),
    ]);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(p.expense.delete).toHaveBeenCalledWith({ where: { id: 'g-tarde' } });
  });

  /**
   * ⚠️ El precio del rollo tiene que volver al de la compra ANTERIOR, no
   * quedarse en el de una compra que ya no existe. Y el recálculo va DESPUÉS de
   * borrar: lee la última compra, así que correrlo antes devolvería justo la
   * que se está borrando.
   */
  it('el precio del rollo se recalcula, y después de borrar el gasto', async () => {
    const p = conRecibido();
    const exp = expensesFalso();

    await servicio(p, exp).unreceive(ORG, 'f1', 'l1');

    expect(exp.recalcularPrecioDelRollo).toHaveBeenCalledWith(ORG, 'mat-mio');
    expect(exp.recalcularPrecioDelRollo.mock.invocationCallOrder[0]).toBeGreaterThan(
      p.expense.delete.mock.invocationCallOrder[0],
    );
  });

  /**
   * ⚠️ Afirma **el mensaje**, no solo el 400. Con el `BadRequestException`
   * pelado el test pasaba igual al quitar esta guarda: el caso caía en la
   * siguiente ("las cuentas no cierran") y daba 400 por otro motivo. La
   * mutación lo destapó — había que medir CUÁL guarda saltó.
   */
  it('una línea sin nada recibido → 400 y no borra ningún gasto', async () => {
    const p = conRecibido({ received: 0 });

    await expect(servicio(p).unreceive(ORG, 'f1', 'l1')).rejects.toThrow(
      /no llegó nada todavía/,
    );
    expect(p.expense.delete).not.toHaveBeenCalled();
    expect(p.purchaseInvoiceLine.update).not.toHaveBeenCalled();
  });

  it('una factura anulada no deshace nada', async () => {
    const p = makePrisma(
      { ...FACTURA_VACIA, voidedAt: new Date(), lines: [linea({ received: 2 })] },
      [gasto({ quantity: 2 })],
    );

    await expect(servicio(p).unreceive(ORG, 'f1', 'l1')).rejects.toBeInstanceOf(BadRequestException);
    expect(p.expense.delete).not.toHaveBeenCalled();
  });

  it('una línea que no es de esta factura → 404', async () => {
    const p = conRecibido();
    await expect(servicio(p).unreceive(ORG, 'f1', 'l-ajena')).rejects.toBeInstanceOf(NotFoundException);
    expect(p.expense.delete).not.toHaveBeenCalled();
  });

  /** El aislamiento: con el id de OTRA organización no se toca nada. */
  it('con el id de otra organización no se deshace nada', async () => {
    const p = conRecibido();

    await expect(servicio(p).unreceive(OTRA, 'f1', 'l1')).rejects.toBeInstanceOf(NotFoundException);
    expect(p.expense.delete).not.toHaveBeenCalled();
    expect(p.purchaseInvoiceLine.update).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ El gasto se busca filtrando por organización, como todo el resto del
   * módulo. Hoy llegar acá con una línea ajena ya es imposible (`mia` filtra la
   * factura), así que es defensa en profundidad — pero sin este test el filtro
   * es código que nada sostiene, y el día que alguien lo saque "porque es
   * redundante" no se entera nadie. La mutación lo confirmó: quitarlo no
   * rompía ningún test.
   */
  it('busca el gasto dentro de la organización: no borra el de otro negocio', async () => {
    const p = conRecibido({ received: 10 }, [
      gasto({ id: 'g-mio', date: new Date('2026-10-05'), quantity: 6 }),
      // Más nuevo, misma línea, OTRA organización: se filtra, no se borra.
      gasto({ id: 'g-ajeno', organizationId: OTRA, date: new Date('2026-10-09'), quantity: 4 }),
    ]);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(p.expense.delete).toHaveBeenCalledWith({ where: { id: 'g-mio' } });
    expect(p.expense.delete).not.toHaveBeenCalledWith({ where: { id: 'g-ajeno' } });
  });

  /**
   * ⚠️ **Sin gasto que borrar no se baja `received` a ciegas.** Bajarlo igual
   * dejaría la línea pidiendo de nuevo mercadería que sí llegó, y volver a
   * recibirla cargaría el filamento dos veces: el descuadre que la factura
   * vino a evitar, entrando al revés.
   */
  it('sin gasto de recepción → 400 y no baja lo recibido', async () => {
    const p = conRecibido({}, []);

    await expect(servicio(p).unreceive(ORG, 'f1', 'l1')).rejects.toBeInstanceOf(BadRequestException);
    expect(p.purchaseInvoiceLine.update).not.toHaveBeenCalled();
  });

  /** Un gasto que dice más de lo que la línea tiene recibido dejaría `received` negativo. */
  it('un gasto con más cantidad que lo recibido → 400 y no deja lo recibido en negativo', async () => {
    const p = conRecibido({ received: 2 }, [gasto({ quantity: 6 })]);

    await expect(servicio(p).unreceive(ORG, 'f1', 'l1')).rejects.toBeInstanceOf(BadRequestException);
    expect(p.expense.delete).not.toHaveBeenCalled();
    expect(p.purchaseInvoiceLine.update).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ **LA FICHA QUE NACIÓ AL RECIBIR NO SE BORRA.** Puede estar ya en una
   * cotización o en un pedido. Lo que vuelve atrás es la compra, no el
   * catálogo. Y la línea CONSERVA su enlace a la ficha: desenlazarla haría que
   * volver a recibirla creara una ficha duplicada.
   */
  it('la ficha no se borra y la línea sigue enlazada a ella', async () => {
    const p = conRecibido();

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(p.material.delete).not.toHaveBeenCalled();
    expect(p.printer.delete).not.toHaveBeenCalled();
    // La única escritura sobre la línea es bajar lo recibido.
    expect(p.purchaseInvoiceLine.update).toHaveBeenCalledTimes(1);
    expect(p.purchaseInvoiceLine.update.mock.calls[0][0].data).toEqual({ received: 0 });
  });

  it('una impresora recibida tampoco se borra al deshacer', async () => {
    const p = conRecibido(
      {
        materialId: null,
        material: null,
        printerId: 'imp-mia',
        printer: { id: 'imp-mia', name: 'A1' },
        received: 1,
      },
      [gasto({ quantity: 1, materialId: null, printerId: 'imp-mia' })],
    );

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(p.printer.delete).not.toHaveBeenCalled();
    expect(p.expense.delete).toHaveBeenCalled();
  });
});

/**
 * ⚠️ **DESHACER UNA RECEPCIÓN NO MUEVE LA CAJA.** El gasto nació de una
 * factura, así que **nunca movió plata** (la plata son los abonos): borrarlo
 * tampoco puede moverla. Si el saldo cambiara, se habría roto la invariante de
 * no contar dos veces, que es la regla central del módulo.
 *
 * El caso es el del Cyan de producción: factura de $25, abonados $15, 1 rollo
 * recibido. El número está **CLAVADO** y el saldo se mide sobre el estado que
 * dejó el servicio, no sobre uno escrito a mano al lado.
 */
describe('PurchaseInvoicesService — deshacer no mueve la caja', () => {
  /** Lo que la base deja: los gastos que queden, más la plata que sí salió. */
  const caja = (gastos: Record<string, unknown>[]): CashLedger => ({
    sales: [{ id: 'v1', date: '2026-10-02', amount: 40 }],
    orderPayments: [],
    expenses: gastos.map((g) => ({
      id: g.id as string,
      date: '2026-10-10',
      amount: Number(g.amount),
      payer: null,
      isInvestment: false,
      isFilament: true,
      refundable: true,
      // La marca que dice que su plata ya se contó por el lado de los abonos.
      fromInvoice: g.purchaseInvoiceLineId != null,
    })),
    // ESTO es lo que mueve la plata: el abono de $15.
    purchasePayments: [
      { id: 'ab1', date: '2026-10-05', amount: 15, payer: null, refundable: true, reparto: { filament: 1 } },
    ],
    loanPayments: [],
    movements: [],
  });

  it('el saldo queda IDÉNTICO antes y después: $25,00', async () => {
    const gastos = [
      {
        id: 'g-cyan',
        organizationId: ORG,
        purchaseInvoiceLineId: 'l1',
        date: new Date('2026-10-10'),
        createdAt: new Date('2026-10-10T10:00:00Z'),
        quantity: 1,
        amount: 25,
        materialId: 'mat-mio',
        printerId: null,
      },
    ];
    const p = makePrisma(
      { ...FACTURA_VACIA, lines: [linea({ quantity: 1, unitPrice: 25, received: 1 })] },
      gastos,
    );

    // 40 cobrados − 15 abonados a la factura. Los $25 del gasto NO entran.
    expect(businessCash(caja(gastos)).balance).toBe(25);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(gastos).toHaveLength(0); // el gasto se fue de verdad
    expect(businessCash(caja(gastos)).balance).toBe(25); // y el saldo no se movió
  });

  /**
   * El contrafáctico, para que el 25 de arriba no sea un número vacío: SIN la
   * marca de factura, ese mismo gasto SÍ movería la caja y el saldo daría $0.
   * Por eso el test de arriba tiene dientes.
   */
  it('si se perdiera la marca de factura, el saldo sí cambiaría', () => {
    const conMarca = caja([{ id: 'g-cyan', amount: 25, purchaseInvoiceLineId: 'l1' }]);
    const sinMarca = caja([{ id: 'g-cyan', amount: 25, purchaseInvoiceLineId: null }]);

    expect(businessCash(conMarca).balance).toBe(25);
    expect(businessCash(sinMarca).balance).toBe(0); // 40 − 15 − 25
  });
});

/**
 * SALDO A FAVOR CON EL PROVEEDOR, DE PUNTA A PUNTA.
 *
 * Pagaste $100 de una factura de $85. Esos $15 **no son un costo de esa
 * compra**: son plata tuya que el proveedor te debe, y se usan descontándolos
 * del próximo pedido.
 *
 * ⚠️ **El saldo se DERIVA: Σ pagado de más − Σ aplicado.** Lo único que se
 * guarda es de qué factura sale cada abono que lo usa. Por eso ninguno de estos
 * tests lee un total almacenado: todos preguntan de nuevo.
 */
describe('PurchaseInvoicesService — el saldo a favor', () => {
  /** La vieja: pedido de $85 y abonos por $100. Deja $15 a favor. */
  const vieja = (abonos: Record<string, unknown>[] = [], over: Record<string, unknown> = {}) => ({
    ...FACTURA_VACIA,
    id: 'f-vieja',
    supplier: { id: 'prov-mio', name: 'StratoFill' },
    supplierId: 'prov-mio',
    lines: [linea({ id: 'l-vieja', quantity: 1, unitPrice: 85 })],
    payments: [
      {
        id: 'ab-real',
        organizationId: ORG,
        date: new Date('2026-10-05'),
        amount: 100,
        counterpartyId: null,
        counterparty: null,
        accountId: null,
        note: null,
        tomadoDeFacturaId: null,
        voidedAt: null,
        voidReason: null,
      },
      ...abonos,
    ],
    ...over,
  });

  /** La nueva, del MISMO proveedor: $40 y sin abonar. */
  const nueva = (abonos: Record<string, unknown>[] = [], over: Record<string, unknown> = {}) => ({
    ...FACTURA_VACIA,
    id: 'f-nueva',
    supplier: { id: 'prov-mio', name: 'StratoFill' },
    supplierId: 'prov-mio',
    lines: [linea({ id: 'l-nueva', quantity: 1, unitPrice: 40 })],
    payments: abonos,
    ...over,
  });

  /** Un abono tomado del saldo a favor de `origen`. */
  const deSaldo = (amount: number, origen: string, over: Record<string, unknown> = {}) => ({
    id: `ab-saldo-${amount}`,
    organizationId: ORG,
    date: new Date('2026-10-08'),
    amount,
    counterpartyId: null,
    counterparty: null,
    accountId: null,
    note: null,
    tomadoDeFacturaId: origen,
    voidedAt: null,
    voidReason: null,
    ...over,
  });

  it('pagar $100 una factura de $85 deja $15 a favor, enteros', async () => {
    const f = await servicio(makePrisma(vieja(), [], [nueva()])).get(ORG, 'f-vieja');

    expect(f.total).toBe(85);
    expect(f.pagado).toBe(100);
    expect(f.saldo).toBe(0);
    expect(f.aFavor).toBe(15);
    expect(f.aFavorDisponible).toBe(15);
  });

  it('usar $6 en la factura nueva deja $9 disponibles y el sobrepago sigue en $15', async () => {
    const p = makePrisma(vieja(), [], [nueva([deSaldo(6, 'f-vieja')])]);

    const v = await servicio(p).get(ORG, 'f-vieja');
    expect(v.aFavor).toBe(15); // el HECHO no se mueve
    expect(v.aFavorDisponible).toBe(9);

    // Y en la nueva ese abono SÍ cuenta como pagado: el proveedor lo reconoce.
    const n2 = await servicio(makePrisma(nueva([deSaldo(6, 'f-vieja')]), [], [vieja()])).get(
      ORG,
      'f-nueva',
    );
    expect(n2.pagado).toBe(6);
    expect(n2.saldo).toBe(34);
  });

  /** ⚠️ Anular el abono DEVUELVE el saldo: si no, la plata queda atrapada. */
  it('anular el abono devuelve el saldo: vuelve a haber $15', async () => {
    const p = makePrisma(
      vieja(),
      [],
      [nueva([deSaldo(6, 'f-vieja', { voidedAt: new Date('2026-10-09') })])],
    );

    expect((await servicio(p).get(ORG, 'f-vieja')).aFavorDisponible).toBe(15);
  });

  /**
   * ⚠️ Y anular la factura de DESTINO también lo devuelve: sus abonos dejan de
   * contar en todas partes (en Caja, en Deuda), así que ese saldo no se gastó.
   * Es la guarda que se escapa si el filtro mira solo el abono.
   */
  it('anular la factura de destino también devuelve el saldo', async () => {
    const p = makePrisma(
      vieja(),
      [],
      [nueva([deSaldo(6, 'f-vieja')], { voidedAt: new Date('2026-10-09') })],
    );

    expect((await servicio(p).get(ORG, 'f-vieja')).aFavorDisponible).toBe(15);
  });

  it('el saldo gastado entero deja la factura en 0 disponible', async () => {
    const p = makePrisma(vieja(), [], [nueva([deSaldo(15, 'f-vieja')])]);

    expect((await servicio(p).get(ORG, 'f-vieja')).aFavorDisponible).toBe(0);
  });

  // ---------- usarlo ----------

  const abono = { date: '2026-10-10', amount: 10 };

  it('abonar tomando del saldo guarda de qué factura sale', async () => {
    const p = makePrisma(nueva(), [], [vieja()]);

    await servicio(p).addPayment(ORG, 'f-nueva', {
      ...abono,
      tomadoDeFacturaId: 'f-vieja',
    } as never);

    expect(p.purchaseInvoicePayment.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ tomadoDeFacturaId: 'f-vieja' }) }),
    );
  });

  it('un abono normal sigue entrando sin decir nada del saldo', async () => {
    const p = makePrisma(nueva(), [], [vieja()]);

    await servicio(p).addPayment(ORG, 'f-nueva', abono as never);

    expect(p.purchaseInvoicePayment.create.mock.calls[0][0].data.tomadoDeFacturaId).toBeNull();
  });

  /**
   * ⚠️ **Los mensajes se afirman uno por uno.** Un
   * `rejects.toBeInstanceOf(BadRequestException)` pelado no distingue qué guarda
   * saltó: quitar una dejaría el test verde porque el caso cae en la siguiente y
   * da 400 por otro motivo. Ya pasó en este módulo.
   */
  it('NO se puede usar más saldo del que hay, y el error dice cuánto hay', async () => {
    const p = makePrisma(nueva(), [], [vieja()]);

    await expect(
      servicio(p).addPayment(ORG, 'f-nueva', {
        ...abono,
        amount: 15.01,
        tomadoDeFacturaId: 'f-vieja',
      } as never),
    ).rejects.toThrow(/saldo a favor.*15/i);
    expect(p.purchaseInvoicePayment.create).not.toHaveBeenCalled();
  });

  it('…y tomarlo EXACTO sí se puede: el límite es inclusivo', async () => {
    const p = makePrisma(nueva(), [], [vieja()]);

    await servicio(p).addPayment(ORG, 'f-nueva', {
      ...abono,
      amount: 15,
      tomadoDeFacturaId: 'f-vieja',
    } as never);

    expect(p.purchaseInvoicePayment.create).toHaveBeenCalled();
  });

  it('el saldo ya gastado no se puede reusar', async () => {
    const p = makePrisma(nueva([deSaldo(9, 'f-vieja')]), [], [vieja()]);

    await expect(
      servicio(p).addPayment(ORG, 'f-nueva', {
        ...abono,
        amount: 6.01,
        tomadoDeFacturaId: 'f-vieja',
      } as never),
    ).rejects.toThrow(/saldo a favor.*6/i);
  });

  it('NO se puede usar el saldo de OTRO proveedor', async () => {
    const deOtro = vieja([], {
      id: 'f-de-otro',
      supplier: { id: 'prov-otro', name: 'Filaven' },
      supplierId: 'prov-otro',
    });
    const p = makePrisma(nueva(), [], [deOtro]);

    await expect(
      servicio(p).addPayment(ORG, 'f-nueva', { ...abono, tomadoDeFacturaId: 'f-de-otro' } as never),
    ).rejects.toThrow(/otro proveedor/i);
    expect(p.purchaseInvoicePayment.create).not.toHaveBeenCalled();
  });

  it('una factura SIN proveedor anotado no puede dar ni recibir saldo', async () => {
    const anonima = vieja([], { id: 'f-anonima', supplier: null, supplierId: null });

    await expect(
      servicio(makePrisma(nueva(), [], [anonima])).addPayment(ORG, 'f-nueva', {
        ...abono,
        tomadoDeFacturaId: 'f-anonima',
      } as never),
    ).rejects.toThrow(/proveedor anotado/i);

    const sinProveedor = nueva([], { id: 'f-nueva', supplier: null, supplierId: null });
    await expect(
      servicio(makePrisma(sinProveedor, [], [vieja()])).addPayment(ORG, 'f-nueva', {
        ...abono,
        tomadoDeFacturaId: 'f-vieja',
      } as never),
    ).rejects.toThrow(/proveedor anotado/i);
  });

  it('una factura ANULADA no presta su saldo', async () => {
    const anulada = vieja([], { voidedAt: new Date('2026-10-06'), voidReason: 'mal cargada' });
    const p = makePrisma(nueva(), [], [anulada]);

    await expect(
      servicio(p).addPayment(ORG, 'f-nueva', { ...abono, tomadoDeFacturaId: 'f-vieja' } as never),
    ).rejects.toThrow(/anulada/i);
  });

  it('una factura no se paga con su propio saldo a favor', async () => {
    const p = makePrisma(vieja(), [], [nueva()]);

    await expect(
      servicio(p).addPayment(ORG, 'f-vieja', {
        ...abono,
        amount: 5,
        tomadoDeFacturaId: 'f-vieja',
      } as never),
    ).rejects.toThrow(/su propio saldo/i);
  });

  /**
   * AISLAMIENTO. El id de la factura de origen viaja en el body: con el de otro
   * negocio, su sobrepago financiaría un abono de acá — plata inventada, y el
   * nombre de su proveedor saldría a la vista.
   *
   * ⚠️ La pertenencia se cierra **por construcción**: el origen tiene que estar
   * en la lista de la organización. Consultarlo por id contra la base reabriría
   * el IDOR.
   */
  it('el saldo a favor de OTRA organización no existe para esta', async () => {
    const ajena = vieja([], { id: 'f-ajena', organizationId: OTRA });
    const p = makePrisma(nueva(), [], [ajena]);

    await expect(
      servicio(p).addPayment(ORG, 'f-nueva', { ...abono, tomadoDeFacturaId: 'f-ajena' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(p.purchaseInvoicePayment.create).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ EL HERMANO ALCANZABLE. Sin esto, el test de arriba pasaría igual con un
   * servicio que rechazara TODO saldo a favor, o con un mock que no devolviera
   * ninguna factura.
   */
  it('…y la MISMA factura, pedida desde SU organización, sí presta su saldo', async () => {
    const ajena = vieja([], { id: 'f-ajena', organizationId: OTRA });
    const destinoAjeno = nueva([], { id: 'f-nueva', organizationId: OTRA });
    const p = makePrisma(destinoAjeno, [], [ajena]);

    await servicio(p).addPayment(OTRA, 'f-nueva', {
      ...abono,
      tomadoDeFacturaId: 'f-ajena',
    } as never);

    expect(p.purchaseInvoicePayment.create).toHaveBeenCalled();
  });

  it('la consulta de los abonos tomados va con el organizationId', async () => {
    const p = makePrisma(vieja(), [], [nueva()]);
    await servicio(p).get(ORG, 'f-vieja');

    expect(p.purchaseInvoicePayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ organizationId: ORG }) }),
    );
  });
});

/**
 * RECARGA O CON CARRETE, DICHO POR LA FACTURA (2026-10-20).
 *
 * ⚠️ **Este es el test que tapa un callejón sin salida.** `isRefill` vive en el
 * gasto, y el gasto de una línea de factura lo crea `receive()`. Como después
 * ese gasto no se puede corregir —`noSeTocaDesdeGastos` lo rechaza y
 * `EditarCompra` tampoco lo abre—, si la recarga no se copia en ese instante el
 * rollo **no se puede marcar nunca**. El caso real: una factura con nueve
 * líneas donde ocho dicen `refill` o `con spool`.
 */
describe('PurchaseInvoicesService — recibir: recarga o con carrete', () => {
  const conLinea = (over: Record<string, unknown> = {}) =>
    makePrisma({ ...FACTURA_VACIA, supplierId: 'prov-mio', lines: [linea({ quantity: 2, unitPrice: 20, ...over })] });

  it('la línea dice que es recarga y el gasto nace marcado', async () => {
    const p = conLinea({ isRefill: true });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-10-20' } as never);

    expect(p.expense.create.mock.calls[0][0].data.isRefill).toBe(true);
  });

  it('la línea dice que viene CON carrete y eso también se guarda', async () => {
    const p = conLinea({ isRefill: false });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-10-20' } as never);

    // ⚠️ Con `linea.isRefill || null` acá saldría `null`: la compra diría "no se
    // registró" cuando el proveedor SÍ lo dijo.
    expect(p.expense.create.mock.calls[0][0].data.isRefill).toBe(false);
  });

  it('una línea que no lo dice deja el gasto en `null`, nunca en `false`', async () => {
    const p = conLinea();

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-10-20' } as never);

    expect(p.expense.create.mock.calls[0][0].data.isRefill).toBeNull();
  });

  it('viaja al panel: `serializar` arma la línea campo por campo', async () => {
    const p = conLinea({ isRefill: true });

    const f = await servicio(p).get(ORG, 'f1');

    // Un campo que no se agregue a `serializar` existe en la base, pasa los
    // tipos y NUNCA llega al cliente. Es la trampa de `serialize()` en campañas.
    expect(f.lines[0].isRefill).toBe(true);
  });
});

/**
 * UNA LÍNEA PUEDE SER UN INSUMO (2026-10-20).
 *
 * Una factura real traía una placa de impresión de $40 y la línea solo sabía
 * nacer como filamento o como impresora. Las dos salidas que había eran malas:
 * dejarla fuera dejaba la deuda con el proveedor $40 corta, y cargarla como
 * filamento metía un "rollo" de $40 en el precio por tipo de la calculadora.
 */
describe('PurchaseInvoicesService — recibir: un insumo', () => {
  const conLinea = (over: Record<string, unknown> = {}) =>
    makePrisma({ ...FACTURA_VACIA, supplierId: 'prov-mio', lines: [linea({ quantity: 1, unitPrice: 40, materialId: null, material: null, ...over })] });

  it('nace la ficha de insumo y el gasto queda enlazado a ELLA', async () => {
    const p = conLinea({ nombreNuevo: 'Bambu 3D Effect Plate', nuevoTipo: 'COMPONENT' });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-10-20' } as never);

    const nueva = p.component.create.mock.calls[0][0].data;
    expect(nueva.name).toBe('Bambu 3D Effect Plate');
    expect(nueva.organizationId).toBe(ORG);
    // Nace con lo que COSTÓ, y por unidad: la línea cuenta unidades, no paquetes.
    expect(nueva.packagePrice).toBe(40);
    expect(nueva.unitsPerPackage).toBe(1);
    // ⚠️ `PER_ORDER` y no el default `PER_PIECE`: con `PER_PIECE`, elegir la
    // placa en la calculadora le sumaría $40 a CADA pieza del pedido.
    expect(nueva.scope).toBe('PER_ORDER');

    const gasto = p.expense.create.mock.calls[0][0].data;
    expect(gasto.componentId).toBe('ins-nuevo');
    expect(gasto.amount).toBe(40);
  });

  /**
   * ⚠️ **Las OTRAS dos tablas no se tocan**, y es justo lo que faltaba el día
   * que una impresora nueva nacía como rollo: afirmar sobre la que SÍ nace no
   * alcanza, porque una recepción que creara las tres también lo pasaría.
   */
  it('un insumo NO crea una ficha de filamento ni una impresora', async () => {
    const p = conLinea({ nombreNuevo: 'Bambu 3D Effect Plate', nuevoTipo: 'COMPONENT' });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-10-20' } as never);

    expect(p.material.create).not.toHaveBeenCalled();
    expect(p.printer.create).not.toHaveBeenCalled();
  });

  it('no es inversión y entra como consumible: una placa no es un equipo', async () => {
    const p = conLinea({ nombreNuevo: 'Bambu 3D Effect Plate', nuevoTipo: 'COMPONENT' });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-10-20' } as never);

    const gasto = p.expense.create.mock.calls[0][0].data;
    expect(gasto.isInvestment).toBe(false);
    expect(gasto.category).toBe('CONSUMABLE');
  });

  /**
   * ⚠️ Repuntar la línea no es cosmético: sin esto una segunda recepción
   * parcial crearía OTRA ficha con el mismo nombre.
   */
  it('la línea queda apuntando a la ficha que acaba de nacer', async () => {
    const p = conLinea({ nombreNuevo: 'Bambu 3D Effect Plate', nuevoTipo: 'COMPONENT', quantity: 2 });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-10-20' } as never);

    expect(p.purchaseInvoiceLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { componentId: 'ins-nuevo' },
    });
  });

  it('un insumo que YA existe se reusa: no nace una ficha duplicada', async () => {
    const p = conLinea({ componentId: 'ins-mio', component: { id: 'ins-mio', name: 'Placa lisa' } });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-10-20' } as never);

    expect(p.component.create).not.toHaveBeenCalled();
    expect(p.expense.create.mock.calls[0][0].data.componentId).toBe('ins-mio');
  });

  it('el insumo de OTRA organización no se puede pedir', async () => {
    const p = makePrisma();

    await expect(
      servicio(p).create(ORG, {
        date: '2026-10-20',
        lines: [{ componentId: 'ins-ajeno', quantity: 1, unitPrice: 40 }],
      } as never),
    ).rejects.toThrow('No existe ese insumo');
  });

  /** El hermano alcanzable: sin esto, un `create` que fallara siempre pasaría. */
  it('…y el insumo propio SÍ', async () => {
    const p = makePrisma();

    const f = await servicio(p).create(ORG, {
      date: '2026-10-20',
      lines: [{ componentId: 'ins-mio', quantity: 1, unitPrice: 40 }],
    } as never);

    expect(f.lines[0].componentId).toBe('ins-mio');
  });
});

/**
 * LA FICHA DE FILAMENTO NACE CON SU TIPO (2026-10-20).
 *
 * ⚠️ Hasta ese día `receive()` la creaba solo con nombre y precio, y una ficha
 * sin tipo queda **FUERA del precio de cotización** (`preciosPorTipo` hace
 * `if (!type) continue`): la calculadora cotizaba sin contar lo que costó ese
 * rollo, sin avisar.
 */
describe('PurchaseInvoicesService — la ficha nueva nace con su tipo', () => {
  const conLinea = (over: Record<string, unknown> = {}) =>
    makePrisma({
      ...FACTURA_VACIA,
      supplierId: 'prov-mio',
      lines: [linea({ quantity: 1, unitPrice: 20, materialId: null, material: null, nombreNuevo: 'PLA Basic Bambu Lab Magenta', nuevoTipo: 'MATERIAL', ...over })],
    });

  it('marca, tipo y color llegan a la ficha', async () => {
    const p = conLinea({ nuevoTipoFilamento: 'PLA Basic', nuevaMarca: 'Bambu Lab', nuevoColor: 'Magenta' });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-10-20' } as never);

    const ficha = p.material.create.mock.calls[0][0].data;
    expect(ficha.type).toBe('PLA Basic');
    expect(ficha.brand).toBe('Bambu Lab');
    expect(ficha.color).toBe('Magenta');
    // Y lo que ya hacía antes sigue igual.
    expect(ficha.name).toBe('PLA Basic Bambu Lab Magenta');
    expect(ficha.rollPrice).toBe(20);
  });

  /**
   * El contrato exige el tipo, pero una fila vieja o un script pueden no
   * traerlo: ahí la ficha nace sin él en vez de romper. `null` y no `''`, que
   * `preciosPorTipo` trataría igual pero ensuciaría los desplegables.
   */
  it('sin marca ni color la ficha nace igual, con esos campos en null', async () => {
    const p = conLinea({ nuevoTipoFilamento: 'PLA Basic' });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-10-20' } as never);

    const ficha = p.material.create.mock.calls[0][0].data;
    expect(ficha.type).toBe('PLA Basic');
    expect(ficha.brand).toBeNull();
    expect(ficha.color).toBeNull();
  });

  it('viaja al panel: `serializar` arma la línea campo por campo', async () => {
    const p = conLinea({ nuevoTipoFilamento: 'PLA Basic', nuevaMarca: 'Bambu Lab', nuevoColor: 'Magenta' });

    const f = await servicio(p).get(ORG, 'f1');

    expect(f.lines[0].nuevoTipoFilamento).toBe('PLA Basic');
    expect(f.lines[0].nuevaMarca).toBe('Bambu Lab');
    expect(f.lines[0].nuevoColor).toBe('Magenta');
  });
});

/**
 * LO QUE SE GUARDA AL CARGAR LA FACTURA (`datosDeLinea`).
 *
 * ⚠️ **Este bloque existe porque una mutación no tumbó nada.** Borrar
 * `nuevoTipoFilamento` de `datosDeLinea` dejaba los 125 tests en verde: todos
 * los demás arrancan de una factura ya guardada en el mock, así que probaban
 * `receive()` y `serializar()` y **nadie miraba el camino de guardado**. Un
 * campo que se pierde ahí llega a la base en `null` y el resto del sistema se
 * comporta como si el dueño nunca lo hubiera puesto.
 */
describe('PurchaseInvoicesService — lo que se guarda al cargar la factura', () => {
  const cargar = (linea: Record<string, unknown>) => {
    const p = makePrisma();
    return servicio(p)
      .create(ORG, { date: '2026-10-20', lines: [linea] } as never)
      .then((f) => f.lines[0]);
  };

  it('la recarga de la línea se guarda', async () => {
    const l = await cargar({ materialId: 'mat-mio', quantity: 1, unitPrice: 20, isRefill: true });
    expect(l.isRefill).toBe(true);
  });

  it('«con carrete» se guarda como `false`, no como `null`', async () => {
    const l = await cargar({ materialId: 'mat-mio', quantity: 1, unitPrice: 20, isRefill: false });
    expect(l.isRefill).toBe(false);
  });

  it('sin decirlo queda en `null`', async () => {
    const l = await cargar({ materialId: 'mat-mio', quantity: 1, unitPrice: 20 });
    expect(l.isRefill).toBeNull();
  });

  it('marca, tipo y color de la ficha nueva se guardan', async () => {
    const l = await cargar({
      nombreNuevo: 'PLA Basic Bambu Lab Magenta',
      nuevoTipo: 'MATERIAL',
      nuevoTipoFilamento: 'PLA Basic',
      nuevaMarca: 'Bambu Lab',
      nuevoColor: 'Magenta',
      quantity: 1,
      unitPrice: 20,
    });
    expect(l.nuevoTipoFilamento).toBe('PLA Basic');
    expect(l.nuevaMarca).toBe('Bambu Lab');
    expect(l.nuevoColor).toBe('Magenta');
  });

  it('el insumo nuevo se guarda con su clase', async () => {
    const l = await cargar({ nombreNuevo: 'Placa', nuevoTipo: 'COMPONENT', quantity: 1, unitPrice: 40 });
    expect(l.nuevoTipo).toBe('COMPONENT');
    expect(l.nombreNuevo).toBe('Placa');
  });
});

/**
 * EL CÓDIGO ES NUESTRO; EL NÚMERO ES DEL PROVEEDOR (2026-11-01).
 *
 * ⚠️ Antes la única identidad de una compra era `reference`, el número que le
 * pone el proveedor. Eso dejaba compras literalmente "(sin número)" y permitía
 * que dos proveedores usaran el mismo "0003" sin que la app los distinguiera.
 */
describe('Código propio de la compra', () => {
  const conCodigo = (code: number, over: Record<string, unknown> = {}) => ({
    ...FACTURA_VACIA,
    id: 'f' + code,
    code,
    ...over,
  });

  it('la primera compra de la organización lleva el código 1', async () => {
    const p = makePrisma();
    await servicio(p).create(ORG, ALTA as never);
    expect(p.purchaseInvoice.create.mock.calls[0][0].data.code).toBe(1);
  });

  // ⚠️ El mayor + 1, no "cuántas hay": con una factura borrada, contar daría un
  // código ya usado y el UNIQUE de la base reventaría el alta.
  it('la siguiente lleva el mayor código + 1, no la cantidad de facturas', async () => {
    const p = makePrisma(conCodigo(7), [], [conCodigo(2), conCodigo(4)]);
    await servicio(p).create(ORG, ALTA as never);
    expect(p.purchaseInvoice.create.mock.calls[0][0].data.code).toBe(8);
  });

  // ⚠️ El correlativo es POR organización: si mirara todas, el código de una
  // saltaría al comprar la otra y dejaría huecos sin explicación.
  it('no cuenta las compras de otra organización', async () => {
    const p = makePrisma(conCodigo(9, { organizationId: OTRA }));
    await servicio(p).create(ORG, ALTA as never);
    expect(p.purchaseInvoice.create.mock.calls[0][0].data.code).toBe(1);
  });

  it('el código sale en la respuesta', async () => {
    const p = makePrisma();
    const f = await servicio(p).create(ORG, ALTA as never);
    expect(f.code).toBe(1);
  });

  it('rechaza cargar dos veces la misma factura del mismo proveedor', async () => {
    const p = makePrisma(conCodigo(3, { supplierId: 'prov-mio', reference: 'A-001' }));
    await expect(
      servicio(p).create(ORG, { ...ALTA, supplierId: 'prov-mio', reference: 'A-001' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(p.purchaseInvoice.create).not.toHaveBeenCalled();
  });

  // ⚠️ El aviso tiene que decir CUÁL es la que ya está, o el dueño no sabe si
  // se equivocó al escribir o si de verdad ya la cargó.
  it('el aviso nombra la compra que ya tenía ese número', async () => {
    const p = makePrisma(conCodigo(3, { supplierId: 'prov-mio', reference: 'A-001' }));
    await expect(
      servicio(p).create(ORG, { ...ALTA, supplierId: 'prov-mio', reference: 'A-001' } as never),
    ).rejects.toThrow(/C-0003/);
  });

  // ⚠️ "Sin número" no es un número repetido: varias compras pueden no traer
  // papel. Si esto chocara, la segunda compra sin recibo sería incargable.
  it('deja cargar varias compras SIN número del proveedor', async () => {
    const p = makePrisma(conCodigo(3, { supplierId: 'prov-mio', reference: null }));
    await servicio(p).create(ORG, { ...ALTA, supplierId: 'prov-mio' } as never);
    expect(p.purchaseInvoice.create).toHaveBeenCalled();
  });

  // ⚠️ La razón de ser del cambio: el "0003" de un proveedor no es el "0003"
  // de otro. Si chocaran, cambiar de proveedor sería imposible.
  it('el mismo número de OTRO proveedor sí se puede cargar', async () => {
    const p = makePrisma(conCodigo(3, { supplierId: 'otro-prov', reference: '0003' }));
    await servicio(p).create(ORG, { ...ALTA, supplierId: 'prov-mio', reference: '0003' } as never);
    expect(p.purchaseInvoice.create).toHaveBeenCalled();
  });

  // ⚠️ Al corregir, la factura se encuentra a SÍ MISMA con su propio número.
  // Sin excluirla, dejar de tocar el número volvería la factura incorregible.
  it('corregir una factura sin cambiarle el número no la rechaza contra sí misma', async () => {
    const p = makePrisma(conCodigo(3, { id: 'f3', supplierId: 'prov-mio', reference: 'A-001' }));
    await expect(
      servicio(p).update(ORG, 'f3', {
        ...ALTA,
        supplierId: 'prov-mio',
        reference: 'A-001',
      } as never),
    ).resolves.toBeDefined();
  });

  it('corregir una factura poniéndole el número de OTRA sí se rechaza', async () => {
    const p = makePrisma(conCodigo(3, { id: 'f3', supplierId: 'prov-mio', reference: null }), [], [
      conCodigo(5, { id: 'f5', supplierId: 'prov-mio', reference: 'A-001' }),
    ]);
    await expect(
      servicio(p).update(ORG, 'f3', {
        ...ALTA,
        supplierId: 'prov-mio',
        reference: 'A-001',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

/**
 * ⚠️⚠️ **NADA DE UNA FACTURA PUEDE ATERRIZAR EN `MAINTENANCE`** (fase B, tarea 4).
 *
 * `derivedMaintenance()` es `Σ gastos MAINTENANCE ÷ horas de la última lectura`,
 * **sin ventana de fechas**, y de ahí sale el `maintPerHour` que usan
 * `calculateQuote` y el recosteo de la tienda. Una categoría mal mapeada
 * **encarece todo lo que se cotiza, para siempre y sin aviso**: no hay pantalla
 * donde se vea, porque el número sigue siendo plausible.
 *
 * ⚠️ **Hoy una línea de SERVICIO no se puede representar**, y eso es parte de lo
 * que fija este bloque: el contrato exige exactamente una de
 * `materialId` / `printerId` / `componentId` / `nombreNuevo`, y `nuevoTipo` solo
 * tiene `MATERIAL`, `PRINTER` y `COMPONENT`. Así que lo que se prueba es que
 * **ninguna de las clases que SÍ existen** produce `MAINTENANCE` y que la rama
 * que elige la categoría solo sabe decir dos cosas. El día que Compras gane el
 * tipo Servicio (§5.2 del diseño), ESTE es el test que hay que ampliar.
 */
describe('recibir una línea NO produce un gasto de mantenimiento', () => {
  /** Las cuatro clases de línea que el contrato permite hoy. */
  const clases: [string, Record<string, unknown>][] = [
    ['filamento del catálogo', {}],
    [
      'insumo del catálogo',
      { materialId: null, material: null, componentId: 'ins-mio', component: { id: 'ins-mio', name: 'Placa' } },
    ],
    [
      'insumo que nace al recibir',
      { materialId: null, material: null, nombreNuevo: 'Placa lisa', nuevoTipo: 'COMPONENT' },
    ],
    [
      'impresora del catálogo',
      { materialId: null, material: null, printerId: 'imp-mia', printer: { id: 'imp-mia', name: 'A1' } },
    ],
  ];

  it.each(clases)('una línea de %s nace como consumible o equipo, nunca MAINTENANCE', async (_, over) => {
    const p = makePrisma({
      ...FACTURA_VACIA,
      supplierId: 'prov-mio',
      lines: [linea({ quantity: 1, unitPrice: 40, ...over })],
    });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-11-10' } as never);

    const gasto = p.expense.create.mock.calls[0][0].data;
    expect(gasto.category).not.toBe('MAINTENANCE');
    expect(['CONSUMABLE', 'EQUIPMENT']).toContain(gasto.category);
  });
});

/**
 * `derivedMaintenance` DA EL MISMO NÚMERO ANTES Y DESPUÉS.
 *
 * No es un test de forma: corre la función **de verdad** contra una base que
 * contiene el gasto que `receive()` acaba de crear. Si ese gasto entrara como
 * `MAINTENANCE`, la tarifa por hora subiría y todo el catálogo se encarecería.
 *
 * Números de producción: $122 de repuestos ÷ 2.770 horas leídas.
 */
describe('la tarifa de mantenimiento por hora no se mueve al recibir una compra', () => {
  /** Una base que FILTRA como Postgres: el `where` de la categoría se respeta. */
  const baseDeMantenimiento = (gastos: Record<string, unknown>[]) => ({
    expense: {
      aggregate: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve({
          _sum: {
            amount: gastos
              .filter((g) => coincide(g, where))
              .reduce((s, g) => s + Number(g.amount), 0),
          },
        }),
      ),
    },
    printer: {
      findMany: jest.fn(() =>
        Promise.resolve([{ readings: [{ hours: '2413' }] }, { readings: [{ hours: '357' }] }]),
      ),
    },
  });

  it('recibir un insumo de $40 no cambia la tarifa: sigue en 122 ÷ 2770', async () => {
    const gastos: Record<string, unknown>[] = [
      { id: 'g-mant', organizationId: ORG, category: 'MAINTENANCE', amount: '122' },
    ];
    const antes = await derivedMaintenance(baseDeMantenimiento(gastos) as never, ORG);

    const p = makePrisma({
      ...FACTURA_VACIA,
      supplierId: 'prov-mio',
      lines: [
        linea({
          quantity: 1,
          unitPrice: 40,
          materialId: null,
          material: null,
          componentId: 'ins-mio',
          component: { id: 'ins-mio', name: 'Placa' },
        }),
      ],
    });
    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-11-10' } as never);
    // El gasto que el servicio creó DE VERDAD entra a la base que alimenta la
    // tarifa. Escribirlo a mano probaría otra cosa.
    gastos.push({ id: 'g-nuevo', ...p.expense.create.mock.calls[0][0].data });

    const despues = await derivedMaintenance(baseDeMantenimiento(gastos) as never, ORG);

    expect(despues).toEqual(antes);
    expect(antes.spent).toBe(122);
    expect(antes.hours).toBe(2770);
    expect(antes.ratePerHour).toBeCloseTo(0.044043, 6);
  });

  /**
   * EL HERMANO ALCANZABLE: si el gasto SÍ fuera de mantenimiento, la tarifa se
   * movería. Sin esto, una base que ignorara los gastos nuevos pasaría el test
   * de arriba con y sin la protección.
   */
  it('un gasto que SÍ es de mantenimiento mueve la tarifa: 162 ÷ 2770', async () => {
    const gastos: Record<string, unknown>[] = [
      { id: 'g-mant', organizationId: ORG, category: 'MAINTENANCE', amount: '122' },
    ];
    const antes = await derivedMaintenance(baseDeMantenimiento(gastos) as never, ORG);
    gastos.push({ id: 'g-repuesto', organizationId: ORG, category: 'MAINTENANCE', amount: '40' });

    const despues = await derivedMaintenance(baseDeMantenimiento(gastos) as never, ORG);

    expect(despues.spent).toBe(162);
    expect(Number(despues.ratePerHour)).toBeGreaterThan(Number(antes.ratePerHour));
  });
});


/**
 * EL ABONO LLEVA SU MONEDA, SU TASA Y SU CUENTA (fase B, tarea 5).
 *
 * ⚠️ Lo que el dueño pagó en bolívares se congela tal cual: los Bs, la tasa y el
 * NOMBRE de la tasa. El USD lo calcula el servidor con la tasa vigente de ese
 * nombre y descarta el que traiga el cliente.
 */
describe('PurchaseInvoicesService — el abono en otra moneda', () => {
  const factura = () => ({ ...FACTURA_VACIA, lines: [linea()] });
  const enBs = { date: '2026-11-12', currencyLabel: 'Binance / USDT', amountForeign: 1900 };
  const guardado = (p: ReturnType<typeof makePrisma>) =>
    p.purchaseInvoicePayment.create.mock.calls[0][0].data;

  it('un abono en Bs guarda monto original, moneda, tasa vigente y monto en USD', async () => {
    const p = makePrisma(factura());
    await servicio(p).addPayment(ORG, 'f1', enBs as never);
    const d = guardado(p);
    expect(d.amountForeign).toBe(1900);
    expect(d.rate).toBe(250); // la MÁS NUEVA; con la vieja (240) daría 7,9167
    expect(d.currencyCode).toBe('VES');
    expect(d.currencyLabel).toBe('Binance / USDT');
    expect(d.amount).toBe(7.6);
  });

  it('el monto en USD lo calcula el SERVIDOR: el que manda el cliente se descarta', async () => {
    const p = makePrisma(factura());
    await servicio(p).addPayment(ORG, 'f1', { ...enBs, amount: 999 } as never);
    expect(guardado(p).amount).toBe(7.6);
  });

  it('la tasa se busca en MI organización: la de otra no sirve', async () => {
    const p = makePrisma(factura());
    await servicio(p).addPayment(ORG, 'f1', enBs as never);
    expect(guardado(p).rate).not.toBe(999);
    expect(p.exchangeRate.findFirst.mock.calls[0][0].where.organizationId).toBe(ORG);
  });

  it('un label que solo existe en OTRA organización → 400 que dice qué hacer, y no escribe', async () => {
    const p = makePrisma(factura());
    await expect(
      servicio(p).addPayment(ORG, 'f1', { ...enBs, currencyLabel: 'Solo de otra' } as never),
    ).rejects.toThrow(/Configuración/);
    expect(p.purchaseInvoicePayment.create).not.toHaveBeenCalled();
  });

  it('un label que no existe → 400 (BadRequest)', async () => {
    const p = makePrisma(factura());
    await expect(
      servicio(p).addPayment(ORG, 'f1', { ...enBs, currencyLabel: 'Inventada' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('un abono en USD no guarda moneda ni tasa (y no consulta tasas)', async () => {
    const p = makePrisma(factura());
    await servicio(p).addPayment(ORG, 'f1', { date: '2026-11-12', amount: 10 } as never);
    const d = guardado(p);
    expect(d.amount).toBe(10);
    expect(d.rate ?? null).toBeNull();
    expect(d.amountForeign ?? null).toBeNull();
    expect(d.currencyLabel ?? null).toBeNull();
    expect(p.exchangeRate.findFirst).not.toHaveBeenCalled();
  });

  it('la tasa guardada NO se recalcula al leer', async () => {
    // Se guardó a 240; HOY la vigente es 250. El abono tiene que seguir diciendo
    // lo que se congeló, no lo que valdría ahora.
    const abono = {
      id: 'pg1',
      organizationId: ORG,
      date: new Date('2026-11-02'),
      amount: 7.9167,
      amountForeign: 1900,
      rate: 240,
      currencyCode: 'VES',
      currencyLabel: 'Binance / USDT',
      refundable: true,
      counterpartyId: null,
      counterparty: null,
      accountId: null,
      note: null,
      tomadoDeFacturaId: null,
      voidedAt: null,
      voidReason: null,
      createdAt: new Date('2026-11-02'),
    };
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea()], payments: [abono] });
    const f = await servicio(p).get(ORG, 'f1');
    const leido = f.payments[0];
    expect(leido.rate).toBe(240);
    expect(leido.amount).toBe(7.9167);
    expect(leido.amountForeign).toBe(1900);
    expect(leido.currencyLabel).toBe('Binance / USDT');
    expect(p.exchangeRate.findFirst).not.toHaveBeenCalled();
  });
});

describe('PurchaseInvoicesService — la cuenta y el «¿se te devuelve?» del abono', () => {
  const factura = () => ({ ...FACTURA_VACIA, lines: [linea()] });
  const guardado = (p: ReturnType<typeof makePrisma>) =>
    p.purchaseInvoicePayment.create.mock.calls[0][0].data;

  it('el abono guarda la cuenta que mandó el modal', async () => {
    const p = makePrisma(factura());
    await servicio(p).addPayment(ORG, 'f1', { date: '2026-11-12', amount: 10, accountId: 'acc-mia' } as never);
    expect(guardado(p).accountId).toBe('acc-mia');
  });

  it('una cuenta de otra organización se rechaza (IDOR) y no escribe', async () => {
    const p = makePrisma(factura());
    await expect(
      servicio(p).addPayment(ORG, 'f1', { date: '2026-11-12', amount: 10, accountId: 'acc-ajena' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(p.purchaseInvoicePayment.create).not.toHaveBeenCalled();
  });

  it('`refundable` se guarda tal cual lo mandó el dueño', async () => {
    const p = makePrisma(factura());
    await servicio(p).addPayment(ORG, 'f1', {
      date: '2026-11-12',
      amount: 10,
      counterpartyId: 'cp-mia',
      refundable: false,
    } as never);
    expect(guardado(p).refundable).toBe(false);
  });

  it('sin decir nada, `refundable` queda en true (no altera el histórico)', async () => {
    const p = makePrisma(factura());
    await servicio(p).addPayment(ORG, 'f1', { date: '2026-11-12', amount: 10 } as never);
    expect(guardado(p).refundable).toBe(true);
  });
});

/**
 * RONDA 1 DE LA TAREA 5: lo que se guarda cuando el dato no corresponde.
 */
describe('PurchaseInvoicesService — el abono en moneda que no llega a un centavo', () => {
  const factura = () => ({ ...FACTURA_VACIA, lines: [linea()] });
  const enBs = (amountForeign: number) => ({
    date: '2026-11-12',
    currencyLabel: 'Binance / USDT',
    amountForeign,
  });

  it('Bs 0,001 a tasa 250 redondea a 0 USD: se rechaza con 400 y no escribe', async () => {
    const p = makePrisma(factura());
    await expect(servicio(p).addPayment(ORG, 'f1', enBs(0.001) as never)).rejects.toThrow(
      /ni a un centavo|no llega/,
    );
    expect(p.purchaseInvoicePayment.create).not.toHaveBeenCalled();
  });

  it('…y su hermano: un monto chico pero que redondea a >= 0,0001 SÍ se acepta', async () => {
    const p = makePrisma(factura());
    // 0,025 / 250 = 0,0001 exacto.
    await servicio(p).addPayment(ORG, 'f1', enBs(0.025) as never);
    expect(p.purchaseInvoicePayment.create.mock.calls[0][0].data.amount).toBe(0.0001);
  });
});

describe('PurchaseInvoicesService — `refundable` solo significa algo con contraparte', () => {
  const factura = () => ({ ...FACTURA_VACIA, lines: [linea()] });
  const guardado = (p: ReturnType<typeof makePrisma>) =>
    p.purchaseInvoicePayment.create.mock.calls[0][0].data;

  it('sin contraparte, un `false` se guarda como true: no hay nada que devolver', async () => {
    const p = makePrisma(factura());
    await servicio(p).addPayment(ORG, 'f1', { date: '2026-11-12', amount: 10, refundable: false } as never);
    expect(guardado(p).refundable).toBe(true);
  });

  it('tomado del saldo a favor, un `false` también se guarda como true', async () => {
    const vieja = {
      ...FACTURA_VACIA,
      id: 'f-vieja',
      supplier: { id: 'prov-mio', name: 'StratoFill' },
      supplierId: 'prov-mio',
      lines: [linea({ quantity: 1, unitPrice: 50 })],
      payments: [
        {
          id: 'pv',
          organizationId: ORG,
          date: new Date('2026-10-01'),
          amount: 60,
          voidedAt: null,
          tomadoDeFacturaId: null,
          createdAt: new Date('2026-10-01'),
        },
      ],
    };
    const nueva = {
      ...FACTURA_VACIA,
      id: 'f-nueva',
      supplier: { id: 'prov-mio', name: 'StratoFill' },
      supplierId: 'prov-mio',
      lines: [linea()],
    };
    const p = makePrisma(nueva, [], [vieja]);
    await servicio(p).addPayment(ORG, 'f-nueva', {
      date: '2026-11-12',
      amount: 5,
      // Llamando al servicio sin pasar por el pipe, la contraparte podría
      // llegar junto con el saldo: la guarda no puede depender del schema.
      counterpartyId: 'cp-mia',
      refundable: false,
      tomadoDeFacturaId: 'f-vieja',
    } as never);
    expect(guardado(p).refundable).toBe(true);
  });

  it('hermano: con contraparte, `false` se respeta (ya cubierto arriba) y `true` también', async () => {
    const p = makePrisma(factura());
    await servicio(p).addPayment(ORG, 'f1', {
      date: '2026-11-12',
      amount: 10,
      counterpartyId: 'cp-mia',
      refundable: true,
    } as never);
    expect(guardado(p).refundable).toBe(true);
  });
});

/**
 * IDOR DE FACTURA (fase B, tarea 9): con el id de una factura de OTRA
 * organización, NINGUNA ruta con `:id` la alcanza ni escribe.
 *
 * ⚠️ Cada rechazo va con su HERMANO ALCANZABLE: la misma factura, pedida desde
 * SU organización, sí responde. Sin el hermano, un servicio que devolviera 404
 * para todo pasaría todos los tests de aislamiento.
 */
describe('PurchaseInvoicesService — una factura de OTRA organización no se alcanza', () => {
  const ajena = () => ({ ...FACTURA_VACIA, id: 'f-ajena', organizationId: OTRA, lines: [linea({ id: 'la' })] });
  const baseConLaAjena = () => makePrisma(FACTURA_VACIA, [], [ajena()]);
  const confirmado = { reason: 'prueba', confirmoFueraDePlazo: true };
  // Sin referencias a fichas: así el hermano (OTRA, su propia factura) no choca con otra validación.
  const correccion = { date: '2026-11-12', lines: [{ nombreNuevo: 'Impresora', nuevoTipo: 'PRINTER', quantity: 1, unitPrice: 300 }] };

  it('get', async () => {
    const p = baseConLaAjena();
    await expect(servicio(p).get(ORG, 'f-ajena')).rejects.toBeInstanceOf(NotFoundException);
    await expect(servicio(p).get(OTRA, 'f-ajena')).resolves.toMatchObject({ id: 'f-ajena' });
  });

  it('update no escribe', async () => {
    const p = baseConLaAjena();
    await expect(servicio(p).update(ORG, 'f-ajena', correccion as never)).rejects.toBeInstanceOf(NotFoundException);
    expect(p.purchaseInvoice.update).not.toHaveBeenCalled();
    await servicio(p).update(OTRA, 'f-ajena', correccion as never);
    expect(p.purchaseInvoice.update).toHaveBeenCalledTimes(1);
  });

  it('void no escribe', async () => {
    const p = baseConLaAjena();
    await expect(servicio(p).void(ORG, 'f-ajena', confirmado as never)).rejects.toBeInstanceOf(NotFoundException);
    expect(p.purchaseInvoice.update).not.toHaveBeenCalled();
    await servicio(p).void(OTRA, 'f-ajena', confirmado as never);
    expect(p.purchaseInvoice.update).toHaveBeenCalledTimes(1);
  });

  it('remove no borra', async () => {
    const p = baseConLaAjena();
    await expect(servicio(p).remove(ORG, 'f-ajena')).rejects.toBeInstanceOf(NotFoundException);
    expect(p.purchaseInvoice.delete).not.toHaveBeenCalled();
    await servicio(p).remove(OTRA, 'f-ajena');
    expect(p.purchaseInvoice.delete).toHaveBeenCalledTimes(1);
  });

  it('addPayment no abona a la factura de otro negocio', async () => {
    const p = baseConLaAjena();
    const abono = { date: '2026-11-12', amount: 10 } as never;
    await expect(servicio(p).addPayment(ORG, 'f-ajena', abono)).rejects.toBeInstanceOf(NotFoundException);
    expect(p.purchaseInvoicePayment.create).not.toHaveBeenCalled();
    await servicio(p).addPayment(OTRA, 'f-ajena', abono);
    expect(p.purchaseInvoicePayment.create).toHaveBeenCalledTimes(1);
  });

  it('receive no mete mercadería ni crea el gasto', async () => {
    const p = baseConLaAjena();
    const dto = { quantity: 1 } as never;
    await expect(servicio(p).receive(ORG, 'f-ajena', 'la', dto)).rejects.toBeInstanceOf(NotFoundException);
    expect(p.expense.create).not.toHaveBeenCalled();
    await servicio(p).receive(OTRA, 'f-ajena', 'la', dto);
    expect(p.expense.create).toHaveBeenCalledTimes(1);
  });

  it('voidPayment no anula el abono de otro negocio', async () => {
    const p = baseConLaAjena();
    await expect(servicio(p).voidPayment(ORG, 'f-ajena', 'pg', confirmado as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(p.purchaseInvoicePayment.update).not.toHaveBeenCalled();
  });

  it('list no mezcla las facturas de las dos organizaciones', async () => {
    const p = baseConLaAjena();
    const mias = await servicio(p).list(ORG);
    expect(mias.map((f: { id: string }) => f.id)).toEqual(['f1']);
    const suyas = await servicio(p).list(OTRA);
    expect(suyas.map((f: { id: string }) => f.id)).toEqual(['f-ajena']);
  });
});

/**
 * RECIBIR UNA FACTURA ACTUALIZA EL PRECIO DEL INSUMO QUE YA EXISTE (28/11,
 * tarea 4). Espejo de `recalcularPrecioDelRollo` del filamento: si la recepción
 * es la compra MÁS RECIENTE de la ficha, el paquete pasa a costo por unidad ×
 * unidades del paquete (la misma cuenta que Unir, `paqueteDesdeCompraDeInsumo`).
 *
 * El caso real: «Argolla llavero» (paquete de 100, $9,86 a mano), con una
 * Registrar compra del 12/11 de $9,84 por 1 paquete, y la C-0009 del 28/11:
 * 100 × $0,0986, todavía sin recibir.
 */
describe('PurchaseInvoicesService — recibir un insumo que ya existe fija su paquete', () => {
  const compraManual = (fecha: string, over: Record<string, unknown> = {}) => ({
    id: `manual-${fecha}`,
    organizationId: ORG,
    componentId: 'ins-mio',
    amount: 9.84,
    quantity: 1,
    date: new Date(`${fecha}T00:00:00Z`),
    createdAt: new Date(`${fecha}T15:00:00Z`),
    source: 'MANUAL',
    purchaseInvoiceLineId: null,
    ...over,
  });
  const c0009 = (gastos: Record<string, unknown>[], over: Record<string, unknown> = {}) =>
    makePrisma(
      {
        ...FACTURA_VACIA,
        supplierId: 'prov-mio',
        lines: [
          linea({
            materialId: null,
            material: null,
            componentId: 'ins-mio',
            component: { id: 'ins-mio', name: 'Argolla llavero' },
            quantity: 100,
            unitPrice: 0.0986,
            ...over,
          }),
        ],
      },
      gastos,
    );
  const paqueteFijado = (p: ReturnType<typeof makePrisma>) => p.component.updateMany.mock.calls.map((c: any) => c[0]);

  it('C-0009: recibir 100 × $0,0986 deja el paquete de 100 en $9,86, lo mismo que el dueño puso a mano', async () => {
    const p = c0009([compraManual('2026-11-12')]);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 100, date: '2026-11-28' } as never);

    expect(paqueteFijado(p)).toEqual([{ where: { id: 'ins-mio', organizationId: ORG }, data: { packagePrice: 9.86 } }]);
  });

  it('una recepción parcial (40 de 100) da el mismo costo por unidad: el paquete sigue en $9,86', async () => {
    const p = c0009([compraManual('2026-11-12')]);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 40, date: '2026-11-28' } as never);

    expect(paqueteFijado(p)).toEqual([{ where: { id: 'ins-mio', organizationId: ORG }, data: { packagePrice: 9.86 } }]);
  });

  it('el precio que te COBRARON manda: 100 a $0,09 informados → paquete de $9,00', async () => {
    const p = c0009([compraManual('2026-11-12')]);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 100, unitPrice: 0.09, date: '2026-11-28' } as never);

    expect(paqueteFijado(p)).toEqual([{ where: { id: 'ins-mio', organizationId: ORG }, data: { packagePrice: 9 } }]);
  });

  it('si hay una compra POSTERIOR (Registrar compra del 30/11), el paquete no se toca', async () => {
    const p = c0009([compraManual('2026-11-12'), compraManual('2026-11-30')]);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 100, date: '2026-11-28' } as never);

    expect(p.component.updateMany).not.toHaveBeenCalled();
    // …pero la recepción se hizo igual: el gasto existe y la línea sube.
    expect(p.expense.create).toHaveBeenCalledTimes(1);
    expect(p.purchaseInvoiceLine.update).toHaveBeenCalledWith({ where: { id: 'l1' }, data: { received: 100 } });
  });

  it('hermano: sin ninguna compra anterior, la recepción es la última y fija el paquete', async () => {
    const p = c0009([]);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 100, date: '2026-11-28' } as never);

    expect(paqueteFijado(p)).toEqual([{ where: { id: 'ins-mio', organizationId: ORG }, data: { packagePrice: 9.86 } }]);
  });

  it('el mismo día que otra compra, gana la que se cargó después (la recepción)', async () => {
    const p = c0009([compraManual('2026-11-28', { createdAt: new Date('2000-01-01') })]);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 100, date: '2026-11-28' } as never);

    expect(paqueteFijado(p)).toHaveLength(1);
  });

  it('una línea de FILAMENTO no toca ningún insumo', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, supplierId: 'prov-mio', lines: [linea({ quantity: 2, unitPrice: 25 })] });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 2, date: '2026-11-28' } as never);

    expect(p.component.updateMany).not.toHaveBeenCalled();
  });

  it('el insumo que NACE al recibir no se reescribe: ya nace con el precio de la compra', async () => {
    const p = c0009([], { componentId: null, component: null, nombreNuevo: 'Placa', nuevoTipo: 'COMPONENT', quantity: 1, unitPrice: 40 });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1, date: '2026-11-28' } as never);

    expect(p.component.create.mock.calls[0][0].data.packagePrice).toBe(40);
    expect(p.component.updateMany).not.toHaveBeenCalled();
  });
});

/**
 * DESHACER UNA RECEPCIÓN DE INSUMO DEVUELVE EL PRECIO DE LA COMPRA ANTERIOR
 * (28/11): el inverso exacto de la tarea 4, como `unreceive` →
 * `recalcularPrecioDelRollo` en el filamento. El paquete queda como lo deja la
 * última compra que QUEDA, con la misma regla por origen. Sin ninguna compra
 * con cantidad, se deja el precio que había: ponerlo en 0 haría cotizar gratis.
 */
describe('PurchaseInvoicesService — deshacer la recepción de un insumo', () => {
  const gasto = (id: string, fecha: string, amount: number, quantity: number, over: Record<string, unknown> = {}) => ({
    id,
    organizationId: ORG,
    componentId: 'ins-mio',
    materialId: null,
    amount,
    quantity,
    date: new Date(`${fecha}T00:00:00Z`),
    createdAt: new Date(`${fecha}T15:00:00Z`),
    source: 'MANUAL',
    purchaseInvoiceLineId: null,
    ...over,
  });
  /** La recepción de la C-0009: 100 × $0,0986, nacida de la línea l1. */
  const recepcionC0009 = (over: Record<string, unknown> = {}) =>
    gasto('g-c0009', '2026-11-28', 9.86, 100, { purchaseInvoiceLineId: 'l1', ...over });
  const c0009Recibida = (gastos: Record<string, unknown>[]) =>
    makePrisma(
      {
        ...FACTURA_VACIA,
        supplierId: 'prov-mio',
        lines: [
          linea({
            materialId: null,
            material: null,
            componentId: 'ins-mio',
            component: { id: 'ins-mio', name: 'Argolla llavero' },
            quantity: 100,
            unitPrice: 0.0986,
            received: 100,
          }),
        ],
      },
      gastos,
    );
  const paqueteFijado = (p: ReturnType<typeof makePrisma>) => p.component.updateMany.mock.calls.map((c: any) => c[0]);

  it('queda la Registrar compra del 12/11 ($9,84 por 1 paquete de 100): el paquete vuelve a $9,84, no a $984', async () => {
    const gastos = [gasto('manual', '2026-11-12', 9.84, 1), recepcionC0009()];
    const p = c0009Recibida(gastos);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(gastos.map((g) => g.id)).toEqual(['manual']);
    expect(paqueteFijado(p)).toEqual([{ where: { id: 'ins-mio', organizationId: ORG }, data: { packagePrice: 9.84 } }]);
  });

  it('queda la importada del Excel ($7,27 por 25 UNIDADES): el paquete de 100 vuelve a $29,08', async () => {
    const gastos = [gasto('excel', '2026-09-17', 7.27, 25, { source: 'EXCEL_IMPORT' }), recepcionC0009()];
    const p = c0009Recibida(gastos);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(paqueteFijado(p)).toEqual([{ where: { id: 'ins-mio', organizationId: ORG }, data: { packagePrice: 29.08 } }]);
  });

  it('con dos recepciones, deshacer la última deja el precio de la anterior (100 a $0,09 → $9,00)', async () => {
    const gastos = [
      gasto('g-primera', '2026-11-20', 4.5, 50, { purchaseInvoiceLineId: 'l1' }),
      recepcionC0009({ quantity: 50, amount: 4.93 }),
    ];
    const p = c0009Recibida(gastos);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(gastos.map((g) => g.id)).toEqual(['g-primera']);
    expect(paqueteFijado(p)).toEqual([{ where: { id: 'ins-mio', organizationId: ORG }, data: { packagePrice: 9 } }]);
  });

  it('sin ninguna compra que quede, el precio se deja como estaba (no se pone en 0)', async () => {
    const gastos = [recepcionC0009()];
    const p = c0009Recibida(gastos);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(gastos).toHaveLength(0);
    expect(p.component.updateMany).not.toHaveBeenCalled();
  });

  it('una compra que queda SIN cantidad no cuenta: el precio se deja como estaba', async () => {
    const gastos = [gasto('sin-cantidad', '2026-11-12', 9.84, 0), recepcionC0009()];
    const p = c0009Recibida(gastos);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(p.component.updateMany).not.toHaveBeenCalled();
  });

  it('deshacer una recepción de FILAMENTO no toca ningún insumo', async () => {
    const gastos = [
      { id: 'g-fil', organizationId: ORG, materialId: 'mat-mio', componentId: null, purchaseInvoiceLineId: 'l1', amount: 50, quantity: 2, date: new Date('2026-11-28'), createdAt: new Date('2026-11-28') },
    ];
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea({ quantity: 2, unitPrice: 25, received: 2 })] }, gastos);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(p.component.updateMany).not.toHaveBeenCalled();
  });
});

/**
 * AJUSTES DE LA REVISIÓN (28/11). (1) Deshacer solo recalcula si la recepción
 * que se borra ERA la compra más reciente de la ficha: la regla simétrica a la
 * de Recibir. (2) «La compra más reciente» solo mira compras que la regla sabe
 * leer (con factura, MANUAL o EXCEL_IMPORT): una RECONCILIATION o MIGRATION no
 * tapa a la última válida.
 */
describe('PurchaseInvoicesService — la última compra de un insumo, según la revisión', () => {
  const gasto = (id: string, fecha: string, amount: number, quantity: number, over: Record<string, unknown> = {}) => ({
    id,
    organizationId: ORG,
    componentId: 'ins-mio',
    materialId: null,
    amount,
    quantity,
    date: new Date(`${fecha}T00:00:00Z`),
    createdAt: new Date(`${fecha}T15:00:00Z`),
    source: 'MANUAL',
    purchaseInvoiceLineId: null,
    ...over,
  });
  const c0009 = (gastos: Record<string, unknown>[], received: number) =>
    makePrisma(
      {
        ...FACTURA_VACIA,
        supplierId: 'prov-mio',
        lines: [
          linea({
            materialId: null,
            material: null,
            componentId: 'ins-mio',
            component: { id: 'ins-mio', name: 'Argolla llavero' },
            quantity: 100,
            unitPrice: 0.0986,
            received,
          }),
        ],
      },
      gastos,
    );
  const recepcionC0009 = () => gasto('g-c0009', '2026-11-28', 9.86, 100, { purchaseInvoiceLineId: 'l1' });
  const paqueteFijado = (p: ReturnType<typeof makePrisma>) => p.component.updateMany.mock.calls.map((c: any) => c[0]);

  it('deshacer con una Registrar compra POSTERIOR (30/11) no mueve el precio: ese viene de una compra más nueva', async () => {
    const gastos = [gasto('manual-12', '2026-11-12', 9.84, 1), recepcionC0009(), gasto('manual-30', '2026-11-30', 12, 1)];
    const p = c0009(gastos, 100);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(gastos.map((g) => g.id)).toEqual(['manual-12', 'manual-30']);
    expect(p.component.updateMany).not.toHaveBeenCalled();
  });

  it('hermano: sin compra posterior, deshacer la C-0009 vuelve al precio de la que queda ($9,84)', async () => {
    const p = c0009([gasto('manual-12', '2026-11-12', 9.84, 1), recepcionC0009()], 100);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(paqueteFijado(p)).toEqual([{ where: { id: 'ins-mio', organizationId: ORG }, data: { packagePrice: 9.84 } }]);
  });

  it('deshacer: una MIGRATION que queda no tapa a la Registrar compra del 12/11', async () => {
    const gastos = [gasto('manual-12', '2026-11-12', 9.84, 1), gasto('migr', '2026-11-25', 50, 1, { source: 'MIGRATION' }), recepcionC0009()];
    const p = c0009(gastos, 100);

    await servicio(p).unreceive(ORG, 'f1', 'l1');

    expect(paqueteFijado(p)).toEqual([{ where: { id: 'ins-mio', organizationId: ORG }, data: { packagePrice: 9.84 } }]);
  });

  it('recibir: una RECONCILIATION posterior no impide que la C-0009 fije el paquete en $9,86', async () => {
    const gastos = [gasto('manual-12', '2026-11-12', 9.84, 1), gasto('conc', '2026-11-30', 50, 1, { source: 'RECONCILIATION' })];
    const p = c0009(gastos, 0);

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 100, date: '2026-11-28' } as never);

    expect(paqueteFijado(p)).toEqual([{ where: { id: 'ins-mio', organizationId: ORG }, data: { packagePrice: 9.86 } }]);
  });
});

/**
 * DESCUENTO POR LÍNEA (fase 3, tarea 5, 2026-11-28). Los números del dueño: un
 * rollo de $25 con $5 de descuento cuesta $20 y entra al inventario a $20; lo
 * mismo con 20 %.
 *
 * ⚠️ **El neto lo calcula el SERVIDOR.** Es la regla anti-exploit del precio
 * del lado del cliente: un `unitPrice` mandado junto al descuento se ignora.
 */
describe('PurchaseInvoicesService — descuento por línea', () => {
  const lineaCreada = (p: ReturnType<typeof makePrisma>) =>
    p.purchaseInvoice.create.mock.calls[0][0].data.lines.create[0];

  it('$25 con $5 de descuento → la línea se guarda a $20, con la lista y el descuento al lado', async () => {
    const p = makePrisma();
    await servicio(p).create(ORG, {
      date: '2026-11-28',
      lines: [{ materialId: 'mat-mio', quantity: 1, listPrice: 25, discountType: 'AMOUNT', discountValue: 5 }],
    } as never);

    expect(lineaCreada(p)).toMatchObject({
      unitPrice: 20,
      listPrice: 25,
      discountType: 'AMOUNT',
      discountValue: 5,
    });
  });

  it('20 % sobre $25 → $20', async () => {
    const p = makePrisma();
    await servicio(p).create(ORG, {
      date: '2026-11-28',
      lines: [{ materialId: 'mat-mio', quantity: 1, listPrice: 25, discountType: 'PERCENT', discountValue: 20 }],
    } as never);

    expect(lineaCreada(p).unitPrice).toBe(20);
  });

  it('⚠️ un unitPrice FALSO mandado con el descuento se ignora (pasando por el pipe real)', async () => {
    const p = makePrisma();
    const dto = PurchaseInvoiceUpsertSchema.parse({
      date: '2026-11-28',
      lines: [
        { materialId: 'mat-mio', quantity: 1, unitPrice: 1, listPrice: 25, discountType: 'AMOUNT', discountValue: 5 },
      ],
    });
    const f = await servicio(p).create(ORG, dto);

    expect(lineaCreada(p).unitPrice).toBe(20);
    expect(f.total).toBe(20); // y no $1
  });

  it('al corregir también lo calcula el servidor', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea({ received: 0 })] });
    await servicio(p).update(ORG, 'f1', {
      date: '2026-11-28',
      lines: [
        { materialId: 'mat-mio', quantity: 1, unitPrice: 1, listPrice: 25, discountType: 'PERCENT', discountValue: 20 },
      ],
    } as never);

    expect((p.purchaseInvoice.update.mock.calls[0] as unknown as [{ data: any }])[0].data.lines.create[0]).toMatchObject({
      unitPrice: 20,
      listPrice: 25,
    });
  });

  it('una línea sin descuento sigue como siempre: los tres en null', async () => {
    const p = makePrisma();
    await servicio(p).create(ORG, ALTA as never);

    expect(lineaCreada(p)).toMatchObject({
      unitPrice: 25,
      listPrice: null,
      discountType: null,
      discountValue: null,
    });
  });

  it('recibir la línea con descuento: el gasto (lo que entra al inventario) es $20, no $25', async () => {
    const p = makePrisma({
      ...FACTURA_VACIA,
      lines: [linea({ quantity: 1, unitPrice: 20, listPrice: 25, discountType: 'AMOUNT', discountValue: 5 })],
    });
    const exp = expensesFalso();

    await servicio(p, exp).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    expect(p.expense.create.mock.calls[0][0].data.amount).toBe(20);
    expect(exp.recalcularPrecioDelRollo).toHaveBeenCalledWith(ORG, 'mat-mio');
  });

  it('la pantalla recibe lista, descuento y neto de cada línea', async () => {
    const p = makePrisma({
      ...FACTURA_VACIA,
      lines: [linea({ quantity: 1, unitPrice: 20, listPrice: 25, discountType: 'PERCENT', discountValue: 20 })],
    });

    const f = await servicio(p).get(ORG, 'f1');

    expect(f.lines[0]).toMatchObject({ unitPrice: 20, listPrice: 25, discountType: 'PERCENT', discountValue: 20 });
    expect(f.total).toBe(20);
  });
});

/**
 * ENVÍO / OTROS CARGOS (fase 3, tarea 6, 2026-11-28). El número del dueño: una
 * factura de $10 con $2 de envío cuesta $12, y el costo por unidad de cada ítem
 * sube 20 %. Se reparte entre las líneas por su valor neto y entra al costo por
 * el MISMO camino que el precio: el monto del gasto que nace al recibir (de
 * ahí salen el precio del rollo y el paquete del insumo).
 */
describe('PurchaseInvoicesService — envío / otros cargos', () => {
  // A: 2 × $3 (vale 6) y B: 1 × $4 (vale 4). Con $2 de envío: A lleva 1,20 y B 0,80.
  const DIEZ = [
    linea({ id: 'lA', quantity: 2, unitPrice: 3 }),
    linea({ id: 'lB', quantity: 1, unitPrice: 4 }),
  ];
  const conEnvio = (over: Record<string, unknown> = {}, lineas = DIEZ) =>
    makePrisma({ ...FACTURA_VACIA, extraCharges: 2, lines: lineas, ...over });
  const datosDelUpdate = (p: ReturnType<typeof makePrisma>) =>
    (p.purchaseInvoice.update.mock.calls[0] as unknown as [{ data: any }])[0].data;

  it('cargar una factura de $10 con $2 de envío: se guarda el envío y el total es $12', async () => {
    const p = makePrisma();
    const f = await servicio(p).create(ORG, {
      date: '2026-11-28',
      extraCharges: 2,
      lines: [
        { materialId: 'mat-mio', quantity: 2, unitPrice: 3 },
        { materialId: 'mat-mio', quantity: 1, unitPrice: 4 },
      ],
    } as never);

    expect(p.purchaseInvoice.create.mock.calls[0][0].data).toMatchObject({
      extraCharges: 2,
      extraChargesForeign: null,
      extraChargesRate: null,
    });
    expect(f.total).toBe(12);
    expect(f.extraCharges).toBe(2);
  });

  it('la factura que lee la pantalla trae el total con el envío y la parte por unidad de cada línea', async () => {
    const f = await servicio(conEnvio()).get(ORG, 'f1');

    expect(f.total).toBe(12);
    expect(f.saldo).toBe(12);
    expect(f.lines.map((l) => l.cargoPorUnidad)).toEqual([0.6, 0.8]);
  });

  it('sin envío, la factura da lo mismo que ayer', async () => {
    const f = await servicio(makePrisma({ ...FACTURA_VACIA, lines: DIEZ })).get(ORG, 'f1');

    expect(f.total).toBe(10);
    expect(f.extraCharges).toBeNull();
    expect(f.lines.map((l) => l.cargoPorUnidad)).toEqual([0, 0]);
  });

  it('recibir: el costo por unidad de CADA ítem sube 20 % ($3 → $3,60 y $4 → $4,80)', async () => {
    const p = conEnvio();
    const s = servicio(p);

    await s.receive(ORG, 'f1', 'lA', { quantity: 2 } as never);
    await s.receive(ORG, 'f1', 'lB', { quantity: 1 } as never);

    const [a, b] = p.expense.create.mock.calls.map((c: any) => c[0].data);
    expect(a.amount).toBe(7.2); // 2 × 3,60
    expect(b.amount).toBe(4.8);
    expect(a.amount / a.quantity).toBeCloseTo(3.6, 10);
  });

  it('una recepción PARCIAL lleva solo su parte del envío: 1 de 2 → $3,60', async () => {
    const p = conEnvio();
    await servicio(p).receive(ORG, 'f1', 'lA', { quantity: 1 } as never);

    expect(p.expense.create.mock.calls[0][0].data.amount).toBe(3.6);
  });

  it('a precio INFORMADO el envío va encima del precio del proveedor: $3,50 + 0,60 = $4,10', async () => {
    const p = conEnvio();
    await servicio(p).receive(ORG, 'f1', 'lA', { quantity: 1, unitPrice: 3.5 } as never);

    expect(p.expense.create.mock.calls[0][0].data.amount).toBe(4.1);
  });

  it('el insumo que ya existe toma el costo CON envío por su camino de siempre (paquete de 100)', async () => {
    // 100 argollas a $0,0986 con $1,972 de envío (20 %): la unidad sale 0,11832.
    const p = makePrisma({
      ...FACTURA_VACIA,
      extraCharges: 1.972,
      lines: [
        linea({
          materialId: null,
          material: null,
          componentId: 'ins-mio',
          component: { id: 'ins-mio', name: 'Argolla llavero' },
          quantity: 100,
          unitPrice: 0.0986,
        }),
      ],
    });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 100, date: '2026-11-28' } as never);

    expect(p.expense.create.mock.calls[0][0].data.amount).toBe(11.832);
    expect(p.component.updateMany.mock.calls.map((c: any) => c[0].data)).toEqual([{ packagePrice: 11.832 }]);
  });

  it('el filamento nuevo nace con el precio CON envío', async () => {
    const p = makePrisma({
      ...FACTURA_VACIA,
      extraCharges: 5,
      lines: [
        linea({
          materialId: null,
          material: null,
          nombreNuevo: 'PLA Verde',
          nuevoTipo: 'MATERIAL',
          nuevoTipoFilamento: 'PLA',
          quantity: 1,
          unitPrice: 25,
        }),
      ],
    });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    expect(p.material.create.mock.calls[0][0].data.rollPrice).toBe(30);
    expect(p.expense.create.mock.calls[0][0].data.amount).toBe(30);
  });

  describe('fijar el envío (PUT /purchase-invoices/:id/extra-charges)', () => {
    // El envío se escribe con la escritura CONDICIONAL (ver «a la vez», abajo).
    const datosDelCargo = (p: ReturnType<typeof makePrisma>) =>
      (p.purchaseInvoice.updateMany.mock.calls[0] as unknown as [{ data: any }])[0].data;
    it('sin nada recibido se fija, en USD', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, lines: DIEZ });
      await servicio(p).fijarCargo(ORG, 'f1', { extraCharges: 2 });

      expect(datosDelCargo(p)).toEqual({
        extraCharges: 2,
        extraChargesForeign: null,
        extraChargesRate: null,
        extraChargesCurrencyCode: null,
        extraChargesCurrencyLabel: null,
      });
    });

    it('en Bs: la tasa la resuelve el servidor (la VIGENTE, 250) y el USD del cliente se DESCARTA', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, lines: DIEZ });
      await servicio(p).fijarCargo(ORG, 'f1', {
        extraCharges: 99,
        extraChargesCurrencyLabel: 'Binance / USDT',
        extraChargesForeign: 500,
      });

      expect(datosDelCargo(p)).toEqual({
        extraCharges: 2, // 500 ÷ 250, no los 99 del cuerpo
        extraChargesForeign: 500,
        extraChargesRate: 250,
        extraChargesCurrencyCode: 'VES',
        extraChargesCurrencyLabel: 'Binance / USDT',
      });
    });

    it('al cargar la factura también: Bs con tasa, y el USD del cuerpo no cuenta', async () => {
      const p = makePrisma();
      const f = await servicio(p).create(ORG, {
        date: '2026-11-28',
        extraCharges: 99,
        extraChargesCurrencyLabel: 'Binance / USDT',
        extraChargesForeign: 500,
        lines: [{ materialId: 'mat-mio', quantity: 1, unitPrice: 10 }],
      } as never);

      expect(p.purchaseInvoice.create.mock.calls[0][0].data).toMatchObject({
        extraCharges: 2,
        extraChargesRate: 250,
      });
      expect(f.total).toBe(12);
    });

    it('una tasa de OTRA organización no existe para esta → 400 que manda a Moneda', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, lines: DIEZ });
      await expect(
        servicio(p).fijarCargo(ORG, 'f1', { extraChargesCurrencyLabel: 'Solo de otra', extraChargesForeign: 500 }),
      ).rejects.toThrow(/Configuración → Moneda/);
      expect(p.purchaseInvoice.updateMany).not.toHaveBeenCalled();
    });

    it('un envío en Bs que no llega a un centavo → 400, no un envío de $0', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, lines: DIEZ });
      await expect(
        servicio(p).fijarCargo(ORG, 'f1', { extraChargesCurrencyLabel: 'Binance / USDT', extraChargesForeign: 0.001 }),
      ).rejects.toThrow(/ni a un centavo/);
    });

    it('⚠️ con ALGO YA RECIBIDO → 409 que manda a anotarlo como gasto aparte, y no escribe', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, lines: [DIEZ[0], { ...DIEZ[1], received: 1 }] });

      await expect(servicio(p).fijarCargo(ORG, 'f1', { extraCharges: 2 })).rejects.toBeInstanceOf(ConflictException);
      await expect(servicio(p).fijarCargo(ORG, 'f1', { extraCharges: 2 })).rejects.toThrow(/gasto aparte/);
      expect(p.purchaseInvoice.updateMany).not.toHaveBeenCalled();
    });

    it('también para QUITARLO: con algo recibido el envío ya está repartido en lo que entró', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, extraCharges: 2, lines: [{ ...DIEZ[0], received: 2 }, DIEZ[1]] });

      await expect(servicio(p).fijarCargo(ORG, 'f1', {})).rejects.toBeInstanceOf(ConflictException);
    });

    it('sin nada (o en 0) se quita el envío', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, extraCharges: 2, lines: DIEZ });
      await servicio(p).fijarCargo(ORG, 'f1', { extraCharges: 0 });

      expect(datosDelCargo(p).extraCharges).toBeNull();
    });

    it('una factura anulada no cambia su envío → 400', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, voidedAt: new Date(), lines: DIEZ });
      await expect(servicio(p).fijarCargo(ORG, 'f1', { extraCharges: 2 })).rejects.toThrow(/anulada/);
    });

    it('la factura de OTRA organización → 404', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, organizationId: OTRA, lines: DIEZ });
      await expect(servicio(p).fijarCargo(ORG, 'f1', { extraCharges: 2 })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('un envío sobre una factura que vale $0 → 400: no hay con qué repartirlo', async () => {
      const p = makePrisma({ ...FACTURA_VACIA, lines: [linea({ quantity: 1, unitPrice: 0 })] });
      await expect(servicio(p).fijarCargo(ORG, 'f1', { extraCharges: 2 })).rejects.toThrow(/vale \$0/);
    });
  });

  it('corregir la factura NO toca su envío (tiene su propia puerta)', async () => {
    const p = conEnvio();
    await servicio(p).update(ORG, 'f1', ALTA as never);

    expect(datosDelUpdate(p)).not.toHaveProperty('extraCharges');
  });

  it('pero si con las líneas nuevas la factura vale $0 y tiene envío → 400', async () => {
    const p = conEnvio();
    await expect(
      servicio(p).update(ORG, 'f1', {
        date: '2026-11-28',
        lines: [{ materialId: 'mat-mio', quantity: 1, unitPrice: 0 }],
      } as never),
    ).rejects.toThrow(/vale \$0/);
  });
});

/**
 * LA CARRERA ENTRE FIJAR EL ENVÍO Y RECIBIR (revisión de la fase 3, 2026-11-28).
 *
 * La regla «el envío solo se fija con nada recibido» no puede vivir en una
 * lectura previa: entre leer y escribir, otra petición puede recibir (o fijar el
 * envío). Cada test congela la PRIMERA lectura del servicio y hace que «la otra
 * petición» termine justo después, como pasaría con dos pestañas abiertas.
 */
describe('PurchaseInvoicesService — fijar el envío y recibir a la vez', () => {
  const lineas = () => [
    linea({ id: 'lA', quantity: 2, unitPrice: 3 }),
    linea({ id: 'lB', quantity: 1, unitPrice: 4 }),
  ];

  /** La primera lectura devuelve una FOTO y, recién después, pasa `laOtra`. */
  const intercalar = (p: ReturnType<typeof makePrisma>, laOtra: () => void) => {
    const real = p.purchaseInvoice.findFirst.getMockImplementation()!;
    p.purchaseInvoice.findFirst.mockImplementationOnce(((args: Consulta) =>
      real(args).then((leida) => {
        const foto = structuredClone(leida);
        laOtra();
        return foto;
      })) as never);
  };

  it('⚠️ fijar el envío cuando OTRA petición recibió después de la lectura → 409, y no escribe', async () => {
    const factura = { ...FACTURA_VACIA, lines: lineas() };
    const p = makePrisma(factura);
    intercalar(p, () => {
      (factura.lines[1] as Record<string, unknown>).received = 1;
    });

    await expect(servicio(p).fijarCargo(ORG, 'f1', { extraCharges: 2 })).rejects.toThrow(
      new ConflictException(MENSAJE_ENVIO_CON_ALGO_RECIBIDO),
    );
    expect((factura as Record<string, unknown>).extraCharges ?? null).toBeNull();
    expect(p.purchaseInvoice.update).not.toHaveBeenCalled();
  });

  it('hermano: sin nadie en medio, el envío se escribe en la factura', async () => {
    const factura = { ...FACTURA_VACIA, lines: lineas() };
    const p = makePrisma(factura);

    await servicio(p).fijarCargo(ORG, 'f1', { extraCharges: 2 });

    expect((factura as Record<string, unknown>).extraCharges).toBe(2);
  });

  it('⚠️ recibir cuando OTRA petición fijó el envío después de la lectura → el gasto lleva el envío', async () => {
    const factura: Record<string, unknown> = { ...FACTURA_VACIA, lines: lineas() };
    const p = makePrisma(factura);
    intercalar(p, () => {
      factura.extraCharges = 2;
    });

    await servicio(p).receive(ORG, 'f1', 'lA', { quantity: 2 } as never);

    // 2 × ($3 + 0,60 de envío): la lectura que cuenta es la de adentro del candado.
    expect(p.expense.create.mock.calls[0][0].data.amount).toBe(7.2);
  });

  it('⚠️ recibir una línea que OTRA petición terminó de recibir después de la lectura → 400, sin gasto', async () => {
    const factura = { ...FACTURA_VACIA, lines: lineas() };
    const p = makePrisma(factura);
    intercalar(p, () => {
      (factura.lines[0] as Record<string, unknown>).received = 2;
    });

    await expect(servicio(p).receive(ORG, 'f1', 'lA', { quantity: 2 } as never)).rejects.toThrow(/llegó entera/);
    expect(p.expense.create).not.toHaveBeenCalled();
  });

  /**
   * CORREGIR LA FACTURA también entra en la carrera: borra y rehace las líneas.
   * Si OTRA petición recibió entre la lectura y la escritura, rehacerlas dejaría
   * ese gasto apuntando a una línea que ya no existe (y el `SET NULL` lo vuelve
   * un gasto normal que mueve la caja).
   */
  it('⚠️ corregir cuando OTRA petición recibió después de la lectura → 400, y no borra las líneas', async () => {
    const factura = { ...FACTURA_VACIA, lines: lineas() };
    const p = makePrisma(factura);
    intercalar(p, () => {
      (factura.lines[0] as Record<string, unknown>).received = 1;
    });

    await expect(servicio(p).update(ORG, 'f1', ALTA as never)).rejects.toThrow(/Ya recibiste 1 línea/);
    expect(p.purchaseInvoiceLine.deleteMany).not.toHaveBeenCalled();
    expect(p.purchaseInvoice.update).not.toHaveBeenCalled();
  });

  it('⚠️ corregir a líneas de $0 cuando OTRA petición fijó el envío después de la lectura → 400, sin escribir', async () => {
    const factura: Record<string, unknown> = { ...FACTURA_VACIA, lines: lineas() };
    const p = makePrisma(factura);
    intercalar(p, () => {
      factura.extraCharges = 2;
    });

    await expect(
      servicio(p).update(ORG, 'f1', {
        date: '2026-11-28',
        lines: [{ materialId: 'mat-mio', quantity: 1, unitPrice: 0 }],
      } as never),
    ).rejects.toThrow(/vale \$0/);
    expect(p.purchaseInvoiceLine.deleteMany).not.toHaveBeenCalled();
  });

  it('hermano: sin nadie en medio, corregir rehace las líneas', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, lines: lineas() });

    await servicio(p).update(ORG, 'f1', ALTA as never);

    expect(p.purchaseInvoiceLine.deleteMany).toHaveBeenCalled();
    expect(p.purchaseInvoice.update).toHaveBeenCalled();
  });

  it.each(['fijarCargo', 'receive', 'update'] as const)(
    '%s bloquea la fila de la factura (FOR UPDATE) antes de leer lo que usa',
    async (metodo) => {
      const p = makePrisma({ ...FACTURA_VACIA, lines: lineas() });
      const s = servicio(p);
      if (metodo === 'fijarCargo') await s.fijarCargo(ORG, 'f1', { extraCharges: 2 });
      else if (metodo === 'update') await s.update(ORG, 'f1', ALTA as never);
      else await s.receive(ORG, 'f1', 'lA', { quantity: 1 } as never);

      const candado = p.$queryRaw.mock.calls.find((c: any) => (c[0] as string[]).join('?').includes('FOR UPDATE'));
      expect(candado).toBeDefined();
      expect(candado!.slice(1)).toEqual(expect.arrayContaining(['f1', ORG]));
    },
  );
});

/**
 * EL REPARTO DEL ENVÍO ES DETERMINISTA (revisión de la fase 3, 2026-11-28): el
 * resto del redondeo va a la línea de mayor valor y, a igualdad, a la PRIMERA.
 * «La primera» tiene que ser siempre la misma —las líneas se piden ordenadas— y
 * «mayor valor» se mide en Decimal, igual que el total de la factura.
 */
describe('PurchaseInvoicesService — el reparto del envío no depende del azar', () => {
  it('⚠️ las líneas se leen en orden estable: el resto va a la misma línea aunque la base las devuelva al revés', async () => {
    // Tres líneas de $1 con $1 de envío: 0,3333 cada una y 0,0001 de resto.
    const lineas = ['lC', 'lB', 'lA'].map((id) => linea({ id, quantity: 1, unitPrice: 1 }));
    const p = makePrisma({ ...FACTURA_VACIA, extraCharges: 1, lines: lineas });
    const s = servicio(p);

    const f = await s.get(ORG, 'f1');
    expect(f.lines.map((l) => l.id)).toEqual(['lA', 'lB', 'lC']);

    await s.receive(ORG, 'f1', 'lA', { quantity: 1 } as never);
    expect(p.expense.create.mock.calls[0][0].data.amount).toBe(1.3334);
  });

  it('⚠️ 3 × $0,10 vale lo mismo que 1 × $0,30 (Decimal, como el total): el resto va a la PRIMERA', async () => {
    const p = makePrisma({
      ...FACTURA_VACIA,
      extraCharges: 1,
      lines: [
        linea({ id: 'l1', quantity: 1, unitPrice: 0.3 }),
        linea({ id: 'l2', quantity: 3, unitPrice: 0.1 }),
        linea({ id: 'l3', quantity: 1, unitPrice: 0.3 }),
      ],
    });

    await servicio(p).receive(ORG, 'f1', 'l1', { quantity: 1 } as never);

    // 0,30 + 0,3334 (su parte con el resto). En flotante, 3 × 0,1 «ganaba» y l1 se llevaba 0,3333.
    expect(p.expense.create.mock.calls[0][0].data.amount).toBe(0.6334);
  });
});

describe('PurchaseInvoicesService — un envío que no entra en la base', () => {
  it('lo pagado en otra moneda que da más USD de los que entran → 400 que lo dice, no un 500', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea({ quantity: 1, unitPrice: 10 })] });

    await expect(
      servicio(p).fijarCargo(ORG, 'f1', { extraChargesCurrencyLabel: 'Paridad', extraChargesForeign: 5_000_000_000 }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      servicio(p).fijarCargo(ORG, 'f1', { extraChargesCurrencyLabel: 'Paridad', extraChargesForeign: 5_000_000_000 }),
    ).rejects.toThrow(/demasiado grande/);
    expect(p.purchaseInvoice.updateMany).not.toHaveBeenCalled();
  });

  it('hermano: lo mismo a una tasa que lo deja dentro del tope se fija', async () => {
    const p = makePrisma({ ...FACTURA_VACIA, lines: [linea({ quantity: 1, unitPrice: 10 })] });

    await servicio(p).fijarCargo(ORG, 'f1', { extraChargesCurrencyLabel: 'Binance / USDT', extraChargesForeign: 5_000_000_000 });

    expect(p.purchaseInvoice.updateMany.mock.calls[0][0].data.extraCharges).toBe(20_000_000);
  });
});
