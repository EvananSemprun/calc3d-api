import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { OrdersService } from './orders.module';

function makePrisma() {
  return {
    cashReconciliation: { findMany: jest.fn().mockResolvedValue([]) },
    order: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    payment: {
      create: jest.fn(),
      findFirst: jest.fn(),
      delete: jest.fn(),
    },
  };
}

const ratesMock = {
  snapshotJson: jest.fn().mockResolvedValue(undefined),
  latest: jest.fn().mockResolvedValue([]),
};
const ORG = 'org-1';
const recostMock = { loadCatalog: jest.fn(), recost: jest.fn() };

const lines = [{ description: 'Llavero', quantity: 200, unit: 'u', unitPrice: 1.5 }]; // total 300

describe('OrdersService', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let service: OrdersService;

  beforeEach(() => {
    prisma = makePrisma();
    service = new OrdersService(prisma as any, ratesMock as any, recostMock as any);
    ratesMock.snapshotJson.mockClear();
    ratesMock.latest.mockClear().mockResolvedValue([]);
  });

  describe('list / get — derivan total, abonado y saldo', () => {
    it('list agrega total/paid/balance por pedido', async () => {
      prisma.order.findMany.mockResolvedValue([
        { id: 'o1', lines, payments: [{ amount: '100' }, { amount: '50' }] },
      ]);
      const out = await service.list(ORG);
      expect(out[0].total).toBe(300);
      expect(out[0].paid).toBe(150);
      expect(out[0].balance).toBe(150);
    });

    it('get lanza NotFound si el pedido no existe', async () => {
      prisma.order.findFirst.mockResolvedValue(null);
      await expect(service.get(ORG, 'x')).rejects.toThrow(NotFoundException);
    });
  });

  describe('create — correlativo por organización y snapshot de tasa', () => {
    it('asigna code = max(code)+1 y congela las tasas', async () => {
      prisma.order.findFirst.mockResolvedValue({ code: 7 }); // último correlativo
      ratesMock.snapshotJson.mockResolvedValue({ VES: { rate: 667, source: 'MANUAL', at: 'x' } });
      prisma.order.create.mockResolvedValue({ id: 'o-new' });

      await service.create(ORG, { clientId: 'c1', status: 'QUOTED', lines } as any, 'OWNER');

      const data = prisma.order.create.mock.calls[0][0].data;
      expect(data.code).toBe(8);
      expect(data.organizationId).toBe(ORG);
      expect(data.exchangeRates).toEqual({ VES: { rate: 667, source: 'MANUAL', at: 'x' } });
    });

    it('el primer pedido de la organización arranca en code 1', async () => {
      prisma.order.findFirst.mockResolvedValue(null);
      prisma.order.create.mockResolvedValue({ id: 'o1' });
      await service.create(ORG, { clientId: 'c1', status: 'QUOTED', lines: [] } as any, 'OWNER');
      expect(prisma.order.create.mock.calls[0][0].data.code).toBe(1);
    });
  });

  describe('abonos', () => {
    it('addPayment crea el pago con organizationId y devuelve el pedido con saldo', async () => {
      // Pedido SOLO en USD (sin `currencyLabel`): no hay tasa que congelar.
      prisma.order.findFirst
        .mockResolvedValueOnce({ id: 'o1', currencyLabel: null }) // lee la moneda del pedido
        .mockResolvedValueOnce({ id: 'o1', lines, payments: [{ amount: '120' }] }); // get
      prisma.payment.create.mockResolvedValue({});

      const out = await service.addPayment(ORG, 'o1', { date: '2026-07-06', amount: 120 } as any, 'OWNER');

      expect(prisma.payment.create).toHaveBeenCalledWith({
        data: {
          orderId: 'o1',
          organizationId: ORG,
          date: expect.any(Date),
          amount: 120,
          note: null,
          rate: null,
          currencyCode: null,
          currencyLabel: null,
        },
      });
      expect(out.balance).toBe(180); // 300 - 120
    });

    it('addPayment CONGELA en el abono la tasa vigente de la moneda del pedido', async () => {
      // El total y el saldo se muestran en vivo, pero cada abono conserva su
      // equivalente en Bs: si esto se pierde, la reconciliación deja de cuadrar.
      prisma.order.findFirst
        .mockResolvedValueOnce({ id: 'o1', currencyLabel: 'Dólar BCV' })
        .mockResolvedValueOnce({ id: 'o1', lines, payments: [{ amount: '120' }] });
      prisma.payment.create.mockResolvedValue({});
      ratesMock.latest.mockResolvedValue([
        { label: 'Binance / USDT', currencyCode: 'VES', rate: 700 },
        { label: 'Dólar BCV', currencyCode: 'VES', rate: 667 },
      ]);

      await service.addPayment(ORG, 'o1', { date: '2026-07-06', amount: 120 } as any, 'OWNER');

      expect(prisma.payment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          rate: 667,
          currencyCode: 'VES',
          currencyLabel: 'Dólar BCV',
        }),
      });
    });

    it('addPayment no congela nada si la moneda del pedido ya no existe', async () => {
      prisma.order.findFirst
        .mockResolvedValueOnce({ id: 'o1', currencyLabel: 'Tasa borrada' })
        .mockResolvedValueOnce({ id: 'o1', lines, payments: [] });
      prisma.payment.create.mockResolvedValue({});
      ratesMock.latest.mockResolvedValue([{ label: 'Dólar BCV', currencyCode: 'VES', rate: 667 }]);

      await service.addPayment(ORG, 'o1', { date: '2026-07-06', amount: 120 } as any, 'OWNER');

      expect(prisma.payment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ rate: null, currencyCode: null, currencyLabel: null }),
      });
    });

    it('addPayment no acepta un abono de un pedido de otra organización', async () => {
      prisma.order.findFirst.mockResolvedValue(null);
      await expect(
        service.addPayment(ORG, 'o1', { date: '2026-07-06', amount: 120 } as any, 'OWNER'),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.payment.create).not.toHaveBeenCalled();
    });

    /**
     * EL ABONO COBRADO EN BOLÍVARES (2026-11-07). Lo que manda el panel son
     * los bolívares y la tasa; el USD lo deriva el servidor.
     */
    describe('cobrado en otra moneda', () => {
      const enBs = (extra: Record<string, unknown> = {}) => ({
        date: '2026-11-07',
        currencyLabel: 'BCV Euro',
        rate: 250,
        amountForeign: 1900,
        ...extra,
      });

      const conTasas = () => {
        prisma.order.findFirst
          .mockResolvedValueOnce({ id: 'o1', currencyLabel: null })
          .mockResolvedValueOnce({ id: 'o1', lines, payments: [{ amount: '7.6' }] });
        prisma.payment.create.mockResolvedValue({});
        ratesMock.latest.mockResolvedValue([
          { label: 'BCV Euro', currencyCode: 'VES', rate: 260 },
          { label: 'Binance / USDT', currencyCode: 'VES', rate: 700 },
        ]);
      };

      it('DERIVA el USD dividiendo los bolívares entre la tasa', async () => {
        conTasas();
        await service.addPayment(ORG, 'o1', enBs() as any, 'OWNER');
        expect(prisma.payment.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            amount: 7.6, // 1900 ÷ 250
            amountForeign: 1900,
            rate: 250,
            currencyCode: 'VES',
            currencyLabel: 'BCV Euro',
          }),
        });
      });

      /**
       * ⚠️ LA TASA ES LA QUE ESCRIBIÓ EL DUEÑO, no la vigente. Es el punto de
       * todo el cambio: cobró a 250 aunque la app tenga cargada 260.
       */
      it('usa la tasa del ABONO, no la vigente de la app', async () => {
        conTasas();
        await service.addPayment(ORG, 'o1', enBs() as any, 'OWNER');
        const data = prisma.payment.create.mock.calls[0][0].data;
        expect(data.rate).toBe(250);
        expect(data.amount).toBe(7.6); // con la vigente (260) daría 7.3077
      });

      it('guarda los bolívares EXACTOS que se escribieron', async () => {
        conTasas();
        await service.addPayment(ORG, 'o1', enBs({ amountForeign: 1900.5 }) as any, 'OWNER');
        expect(prisma.payment.create.mock.calls[0][0].data.amountForeign).toBe(1900.5);
      });

      /**
       * ⚠️ SEGURIDAD: el monto en USD no se toma del cuerpo ni aunque llegue.
       * El schema además lo rechaza; esto cierra la puerta del servicio, que
       * es la que de verdad escribe.
       */
      it('IGNORA un monto en USD metido en el cuerpo', async () => {
        conTasas();
        await service.addPayment(ORG, 'o1', enBs({ amount: 999999 }) as any, 'OWNER');
        expect(prisma.payment.create.mock.calls[0][0].data.amount).toBe(7.6);
      });

      /**
       * ⚠️ Bs 0,001 a tasa 250 son $0,000004, que `toMoney` redondea a 0: un
       * abono de $0 no baja el saldo y se colaba sin pasar por el `positive()`
       * del abono en USD. El motor lanza; el servicio lo traduce a 400 y no escribe.
       */
      it("un abono en Bs que convierte a $0 se rechaza con 400 y NO escribe", async () => {
        conTasas();
        await expect(
          service.addPayment(ORG, "o1", enBs({ amountForeign: 0.001 }) as any, 'OWNER'),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.payment.create).not.toHaveBeenCalled();
      });

      it("…y su hermano: un monto chico pero que da >= 0,0001 SÍ se registra", async () => {
        conTasas();
        await service.addPayment(ORG, "o1", enBs({ amountForeign: 0.025 }) as any, 'OWNER');
        expect(prisma.payment.create.mock.calls[0][0].data.amount).toBe(0.0001);
      });

      it('con una moneda que ya no existe corta ANTES de escribir', async () => {
        prisma.order.findFirst.mockResolvedValueOnce({ id: 'o1', currencyLabel: null });
        ratesMock.latest.mockResolvedValue([{ label: 'Dólar BCV', currencyCode: 'VES', rate: 667 }]);
        await expect(service.addPayment(ORG, 'o1', enBs() as any, 'OWNER')).rejects.toThrow(
          /Ya no existe la tasa/,
        );
        expect(prisma.payment.create).not.toHaveBeenCalled();
      });

      /**
       * El hermano alcanzable del test de arriba: sin él, un servicio que
       * rechazara SIEMPRE pasaría igual.
       */
      it('con la moneda cargada SÍ escribe', async () => {
        conTasas();
        await service.addPayment(ORG, 'o1', enBs() as any, 'OWNER');
        expect(prisma.payment.create).toHaveBeenCalled();
      });

      it('un abono en USD sigue sin guardar monto en moneda', async () => {
        prisma.order.findFirst
          .mockResolvedValueOnce({ id: 'o1', currencyLabel: null })
          .mockResolvedValueOnce({ id: 'o1', lines, payments: [] });
        prisma.payment.create.mockResolvedValue({});
        await service.addPayment(ORG, 'o1', { date: '2026-11-07', amount: 50 } as any, 'OWNER');
        expect(prisma.payment.create.mock.calls[0][0].data.amountForeign).toBeUndefined();
      });

      /**
       * ⚠️ PASARSE DEL SALDO NO SE BLOQUEA: con diferencia cambiaria es el
       * caso real. El saldo queda negativo y el panel lo avisa antes de
       * guardar.
       */
      it('deja pasar un abono mayor que el saldo', async () => {
        prisma.order.findFirst
          .mockResolvedValueOnce({ id: 'o1', currencyLabel: null })
          .mockResolvedValueOnce({ id: 'o1', lines, payments: [{ amount: '400' }] });
        prisma.payment.create.mockResolvedValue({});
        const out = await service.addPayment(ORG, 'o1', { date: '2026-11-07', amount: 400 } as any, 'OWNER');
        expect(out.balance).toBe(-100); // 300 - 400
      });
    });

    it('removePayment lanza NotFound si el abono no es del pedido/org', async () => {
      prisma.payment.findFirst.mockResolvedValue(null);
      await expect(service.removePayment(ORG, 'o1', 'p-x')).rejects.toThrow(NotFoundException);
      expect(prisma.payment.delete).not.toHaveBeenCalled();
    });
  });
});

/**
 * LA LÍNEA DE PRODUCTO: el servidor valida la ficha y CONGELA el costo.
 *
 * Caso #60 (Llaveros personalizados). El precio NO se valida (el dueño puede
 * cobrar lo que quiera); lo que se valida es que el producto sea de la
 * organización y que las opciones existan en la ficha.
 */
describe('OrdersService — líneas de producto', () => {
  const OTRA = 'org-2';
  const llav = {
    id: 'llav',
    organizationId: ORG,
    priceUsd: 2.5,
    costAtPublish: 0.3,
    input: { algo: true },
    optionGroups: [
      { name: 'Modelo', options: [{ value: 'Letra B' }, { value: 'Ficha de póker' }] },
      { name: 'Tamaño', options: [{ value: 'Grande' }] },
    ],
  };
  const sinCosteo = { ...llav, id: 'serv', input: null };
  const catalogo = { catalogo: true };

  let prisma: ReturnType<typeof makePrisma> & { storeProduct: { findMany: jest.Mock } };
  let service: OrdersService;
  /** Fake con la regla real de la base: respeta organizationId e id IN. */
  const productos = [llav, sinCosteo];

  const linea = (extra: Record<string, unknown> = {}) => ({
    description: 'Llavero',
    quantity: 10,
    unit: 'u',
    unitPrice: 1.9,
    productId: 'llav',
    options: [{ grupo: 'Modelo', valor: 'Letra B' }],
    ...extra,
  });
  const crear = (lineasDelPedido: unknown[], org = ORG) =>
    service.create(org, { clientId: 'c1', status: 'QUOTED', lines: lineasDelPedido } as any, 'OWNER');

  beforeEach(() => {
    prisma = {
      ...makePrisma(),
      storeProduct: {
        findMany: jest.fn(({ where }: any) =>
          productos.filter(
            (p) => (where.organizationId === undefined || p.organizationId === where.organizationId) && where.id.in.includes(p.id),
          ),
        ),
      },
    };
    recostMock.loadCatalog.mockReset().mockResolvedValue(catalogo);
    recostMock.recost
      .mockReset()
      .mockImplementation(async (_o: string, f: any) => (f.input ? { costNow: 0.36 } : null));
    service = new OrdersService(prisma as any, ratesMock as any, recostMock as any);
    prisma.order.findFirst.mockResolvedValue(null);
    prisma.order.create.mockResolvedValue({ id: 'o-new' });
    prisma.order.update.mockResolvedValue({ id: 'o1' });
  });

  const guardadas = () => prisma.order.create.mock.calls[0][0].data.lines as any[];

  describe('create', () => {
    it('congela el costo de hoy de la ficha cuando la línea no trae unitCost', async () => {
      await crear([linea()]);
      expect(guardadas()[0].unitCost).toBe(0.36);
      expect(recostMock.recost).toHaveBeenCalledWith(ORG, llav, catalogo);
    });

    it('carga el catálogo de recosteo y los productos UNA sola vez por pedido', async () => {
      await crear([linea(), linea({ options: [{ grupo: 'Tamaño', valor: 'Grande' }] })]);
      expect(recostMock.loadCatalog).toHaveBeenCalledTimes(1);
      expect(prisma.storeProduct.findMany).toHaveBeenCalledTimes(1);
    });

    it('una ficha sin costeo congela unitCost null', async () => {
      await crear([linea({ productId: 'serv', options: [] })]);
      expect(guardadas()[0].unitCost).toBeNull();
    });

    it('un null explícito se conserva aunque la ficha hoy tenga costo', async () => {
      await crear([linea({ unitCost: null })]);
      expect(guardadas()[0].unitCost).toBeNull();
    });

    it('un unitCost enviado (0.30) se conserva', async () => {
      await crear([linea({ unitCost: 0.3 })]);
      expect(guardadas()[0].unitCost).toBe(0.3);
    });

    it('el precio NO se valida: 0.2 se guarda tal cual', async () => {
      await crear([linea({ unitPrice: 0.2 })]);
      expect(guardadas()[0].unitPrice).toBe(0.2);
    });

    it('una línea sin productId pasa intacta y no toca la base de productos', async () => {
      const libre = { description: 'Libre', quantity: 1, unit: 'u', unitPrice: 5 };
      await crear([libre]);
      expect(guardadas()[0]).toEqual(libre);
      expect(prisma.storeProduct.findMany).not.toHaveBeenCalled();
    });

    describe('IDOR: el producto tiene que ser de la organización', () => {
      it('un producto de OTRA organización es 400', async () => {
        await expect(crear([linea()], OTRA)).rejects.toThrow(BadRequestException);
        expect(prisma.order.create).not.toHaveBeenCalled();
      });

      it('el hermano alcanzable: el mismo id desde su organización guarda', async () => {
        await crear([linea()]);
        expect(prisma.order.create).toHaveBeenCalledTimes(1);
      });

      it('busca los productos con organizationId en el where', async () => {
        await crear([linea()]);
        expect(prisma.storeProduct.findMany.mock.calls[0][0].where).toEqual(
          expect.objectContaining({ organizationId: ORG }),
        );
      });
    });

    describe('opciones', () => {
      it('un grupo desconocido es 400 y nombra el grupo', async () => {
        await expect(crear([linea({ options: [{ grupo: 'Acabado', valor: 'Mate' }] })])).rejects.toThrow(
          /Acabado/,
        );
      });

      it('un valor desconocido es 400 y nombra el valor', async () => {
        await expect(crear([linea({ options: [{ grupo: 'Modelo', valor: 'Estrella' }] })])).rejects.toThrow(
          /Estrella/,
        );
      });

      it('dos valores del MISMO grupo es 400 y nombra el grupo (los recargos se sumarían dos veces)', async () => {
        const pedido = crear([
          linea({
            options: [
              { grupo: 'Modelo', valor: 'Letra B' },
              { grupo: 'Modelo', valor: 'Ficha de póker' },
            ],
          }),
        ]);
        await expect(pedido).rejects.toThrow(BadRequestException);
        await expect(pedido).rejects.toThrow(/"Modelo"/);
        expect(prisma.order.create).not.toHaveBeenCalled();
      });

      it('el hermano: dos grupos DISTINTOS, uno por grupo, guarda', async () => {
        await crear([
          linea({
            options: [
              { grupo: 'Modelo', valor: 'Letra B' },
              { grupo: 'Tamaño', valor: 'Grande' },
            ],
          }),
        ]);
        expect(prisma.order.create).toHaveBeenCalledTimes(1);
      });

      it('el valor de OTRO grupo no vale', async () => {
        await expect(crear([linea({ options: [{ grupo: 'Modelo', valor: 'Grande' }] })])).rejects.toThrow(
          BadRequestException,
        );
      });
    });
  });

  describe('update', () => {
    const guardada = linea({ unitCost: 0.3 });
    const enUpdate = () => prisma.order.update.mock.calls[0][0].data.lines as any[];

    beforeEach(() => {
      prisma.order.findFirst.mockResolvedValue({ id: 'o1', lines: [guardada] });
    });

    it('una línea IGUAL a la guardada cuyo producto ya no existe guarda sin 400 y conserva su unitCost', async () => {
      const copia = [...productos];
      productos.length = 0; // el producto se borró
      try {
        await service.update(ORG, 'o1', { lines: [{ ...guardada }] } as any, 'OWNER');
        expect(enUpdate()[0].unitCost).toBe(0.3);
        expect(prisma.storeProduct.findMany).not.toHaveBeenCalled();
      } finally {
        productos.push(...copia);
      }
    });

    it('la misma línea con OTRAS opciones se valida (y si no existen, 400)', async () => {
      await expect(
        service.update(ORG, 'o1', {
          lines: [{ ...guardada, options: [{ grupo: 'Modelo', valor: 'Estrella' }] }],
        } as any, 'OWNER'),
      ).rejects.toThrow(BadRequestException);
    });

    it('una línea nueva se valida y se congela; la intacta conserva su costo', async () => {
      await service.update(ORG, 'o1', {
        lines: [{ ...guardada }, linea({ options: [{ grupo: 'Tamaño', valor: 'Grande' }] })],
      } as any, 'OWNER');
      expect(enUpdate()[0].unitCost).toBe(0.3);
      expect(enUpdate()[1].unitCost).toBe(0.36);
    });

    it('el orden de las opciones cuenta: otro orden es una línea cambiada', async () => {
      const dos = [
        { grupo: 'Modelo', valor: 'Letra B' },
        { grupo: 'Tamaño', valor: 'Grande' },
      ];
      prisma.order.findFirst.mockResolvedValue({ id: 'o1', lines: [linea({ options: dos, unitCost: 0.3 })] });
      await service.update(ORG, 'o1', {
        lines: [linea({ options: [...dos].reverse(), unitCost: 0.3 })],
      } as any, 'OWNER');
      expect(prisma.storeProduct.findMany).toHaveBeenCalledTimes(1);
    });

    it('la firma compara grupo/valor, no el objeto: otro orden de CLAVES es la misma línea', async () => {
      // JSONB no conserva el orden de las claves: la guardada puede volver como {valor, grupo}.
      const copia = [...productos];
      productos.length = 0; // si la revalidara, el producto borrado daría 400
      prisma.order.findFirst.mockResolvedValue({
        id: 'o1',
        lines: [{ ...guardada, options: [{ valor: 'Letra B', grupo: 'Modelo' }] }],
      });
      try {
        await service.update(ORG, 'o1', { lines: [{ ...guardada }] } as any, 'OWNER');
        expect(prisma.storeProduct.findMany).not.toHaveBeenCalled();
        expect(enUpdate()[0].unitCost).toBe(0.3);
      } finally {
        productos.push(...copia);
      }
    });

    it('una línea INTACTA que llega SIN la clave unitCost recupera el de la guardada', async () => {
      const sinClave = linea();
      expect(sinClave).not.toHaveProperty('unitCost');
      await service.update(ORG, 'o1', { lines: [sinClave] } as any, 'OWNER');
      expect(enUpdate()[0].unitCost).toBe(0.3);
      expect(recostMock.recost).not.toHaveBeenCalled();
    });

    it('…y una intacta guardada con unitCost null recupera ese null (no se recostea)', async () => {
      prisma.order.findFirst.mockResolvedValue({ id: 'o1', lines: [linea({ unitCost: null })] });
      await service.update(ORG, 'o1', { lines: [linea()] } as any, 'OWNER');
      expect(enUpdate()[0]).toHaveProperty('unitCost', null);
      expect(recostMock.recost).not.toHaveBeenCalled();
    });

    it('dos intactas iguales sin la clave recuperan CADA UNA el costo de su guardada, en orden', async () => {
      prisma.order.findFirst.mockResolvedValue({
        id: 'o1',
        lines: [linea({ unitCost: 0.3 }), linea({ unitCost: 0.4 })],
      });
      await service.update(ORG, 'o1', { lines: [linea(), linea()] } as any, 'OWNER');
      expect(enUpdate().map((l) => l.unitCost)).toEqual([0.3, 0.4]);
    });

    it('una línea CAMBIADA sin la clave unitCost sigue congelando el costo de hoy', async () => {
      await service.update(ORG, 'o1', {
        lines: [linea({ options: [{ grupo: 'Modelo', valor: 'Ficha de póker' }] })],
      } as any, 'OWNER');
      expect(enUpdate()[0].unitCost).toBe(0.36);
    });

    it('sin lines en el cuerpo no toca las líneas ni la base de productos', async () => {
      await service.update(ORG, 'o1', { notes: 'x' } as any, 'OWNER');
      expect(prisma.order.update.mock.calls[0][0].data.lines).toBeUndefined();
      expect(prisma.storeProduct.findMany).not.toHaveBeenCalled();
    });
  });
});

describe('OrdersService — cuándo quedó listo y cuándo se entregó (2026-11-30)', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let service: OrdersService;
  const ANTES = new Date('2026-11-20T10:00:00Z');

  beforeEach(() => {
    prisma = makePrisma();
    service = new OrdersService(prisma as any, ratesMock as any, recostMock as any);
    prisma.order.update.mockResolvedValue({ id: 'o1' });
    prisma.order.create.mockResolvedValue({ id: 'o1' });
  });
  const actual = (extra: Record<string, unknown>) =>
    prisma.order.findFirst.mockResolvedValue({ id: 'o1', organizationId: ORG, lines: [], readyAt: null, deliveredAt: null, ...extra });
  const datosDelUpdate = () => prisma.order.update.mock.calls[0][0].data;

  it('crear un encargo en DELIVERED fija readyAt y deliveredAt', async () => {
    prisma.order.findFirst.mockResolvedValue(null);
    await service.create(ORG, { clientId: 'c1', status: 'DELIVERED', lines: [] } as any, 'OWNER');
    const data = prisma.order.create.mock.calls[0][0].data;
    expect(data.readyAt).toBeInstanceOf(Date);
    expect(data.deliveredAt).toBeInstanceOf(Date);
  });

  it('crear un encargo cotizado no fija fechas', async () => {
    prisma.order.findFirst.mockResolvedValue(null);
    await service.create(ORG, { clientId: 'c1', status: 'QUOTED', lines: [] } as any, 'OWNER');
    const data = prisma.order.create.mock.calls[0][0].data;
    expect(data.readyAt).toBeNull();
    expect(data.deliveredAt).toBeNull();
  });

  it('actualizar a READY fija readyAt', async () => {
    actual({ status: 'IN_PRODUCTION' });
    await service.update(ORG, 'o1', { status: 'READY' } as any, 'OWNER');
    expect(datosDelUpdate().readyAt).toBeInstanceOf(Date);
    expect(datosDelUpdate().deliveredAt).toBeNull();
  });

  it('actualizar sin status no toca las fechas', async () => {
    actual({ status: 'DELIVERED', readyAt: ANTES, deliveredAt: ANTES });
    await service.update(ORG, 'o1', { notes: 'x' } as any, 'OWNER');
    expect(datosDelUpdate()).not.toHaveProperty('readyAt');
    expect(datosDelUpdate()).not.toHaveProperty('deliveredAt');
  });

  it('actualizar al mismo estado no mueve la fecha', async () => {
    actual({ status: 'DELIVERED', readyAt: ANTES, deliveredAt: ANTES });
    await service.update(ORG, 'o1', { status: 'DELIVERED' } as any, 'OWNER');
    expect(datosDelUpdate()).not.toHaveProperty('deliveredAt');
  });

  it('volver de DELIVERED a IN_PRODUCTION borra las dos', async () => {
    actual({ status: 'DELIVERED', readyAt: ANTES, deliveredAt: ANTES });
    await service.update(ORG, 'o1', { status: 'IN_PRODUCTION' } as any, 'OWNER');
    expect(datosDelUpdate().readyAt).toBeNull();
    expect(datosDelUpdate().deliveredAt).toBeNull();
  });

  it('pasar a DELIVERED conserva el readyAt que ya tenía', async () => {
    actual({ status: 'READY', readyAt: ANTES });
    await service.update(ORG, 'o1', { status: 'DELIVERED' } as any, 'OWNER');
    expect(datosDelUpdate().readyAt).toEqual(ANTES);
    expect(datosDelUpdate().deliveredAt).toBeInstanceOf(Date);
  });
});

describe('OrdersService — lo que el rol no alcanza no se escribe (2026-12-12)', () => {
  const armar = (status: string) => {
    const prisma = makePrisma();
    prisma.order.findFirst.mockResolvedValue({ id: 'o1', status, lines: [], payments: [], currencyLabel: null });
    return { prisma, service: new OrdersService(prisma as any, ratesMock as any, recostMock as any) };
  };

  it('un Operador no edita uno entregado', async () => {
    const { prisma, service } = armar('DELIVERED');
    await expect(service.update(ORG, 'o1', { notes: 'x' }, 'OPERATOR')).rejects.toThrow(ForbiddenException);
    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it('un Operador no crea uno ya cancelado', async () => {
    const { prisma, service } = armar('QUOTED');
    await expect(
      service.create(ORG, { clientId: 'c1', status: 'CANCELLED', lines: [] }, 'OPERATOR'),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it('un Operador no cobra uno cancelado', async () => {
    const { prisma, service } = armar('CANCELLED');
    await expect(
      service.addPayment(ORG, 'o1', { date: '2026-12-01', amount: 5 }, 'OPERATOR'),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.payment.create).not.toHaveBeenCalled();
  });
});
