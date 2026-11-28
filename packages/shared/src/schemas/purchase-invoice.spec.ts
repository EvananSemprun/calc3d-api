import {
  PurchaseInvoiceLineSchema,
  PurchaseInvoicePaymentSchema,
  PurchaseInvoiceUpsertSchema,
  PurchaseReceiveSchema,
  PurchaseInvoiceCreateSchema,
  PurchaseInvoiceExtraChargesSchema,
  MONTO_MAXIMO_DE_COMPRA,
  MONTO_MAXIMO_EN_MONEDA,
} from './api';

/**
 * ⚠️ **"Algo que todavía no tienes" tiene que decir QUÉ es.**
 *
 * Una impresora nueva es, por definición, la que no está en el catálogo: es el
 * caso normal al encargar una máquina, no el raro. Hasta shared 0.33.0 la línea
 * solo llevaba `nombreNuevo` y la recepción creaba **siempre** una ficha de
 * filamento: encargar una "Impresora A2" te dejaba un rollo con ese nombre.
 *
 * Las dos mitades del contrato son necesarias: si `nuevoTipo` fuera solo
 * opcional, la ambigüedad volvería por la misma puerta (una línea sin tipo
 * tendría que adivinarse); y si se aceptara en una línea del catálogo, diría
 * "impresora" sobre una ficha de filamento que ya existe.
 */
describe('PurchaseInvoiceLineSchema: qué nace cuando es algo nuevo', () => {
  it.each([
    ['filamento nuevo', 'MATERIAL'],
    ['impresora nueva', 'PRINTER'],
    ['insumo nuevo', 'COMPONENT'],
  ])('%s → se acepta', (_, nuevoTipo) => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({
        nombreNuevo: 'Impresora A2',
        nuevoTipo,
        // Un filamento nuevo EXIGE su tipo desde el 2026-10-20; a la impresora
        // y al insumo el campo no les aplica y se ignora.
        ...(nuevoTipo === 'MATERIAL' ? { nuevoTipoFilamento: 'PLA Basic' } : {}),
        quantity: 1,
        unitPrice: 300,
      }).success,
    ).toBe(true);
  });

  it('algo nuevo SIN decir qué es → se rechaza', () => {
    const r = PurchaseInvoiceLineSchema.safeParse({
      nombreNuevo: 'Impresora A2',
      quantity: 1,
      unitPrice: 300,
    });

    expect(r.success).toBe(false);
  });

  it('el mensaje dice que hay que elegir filamento, impresora o insumo', () => {
    const r = PurchaseInvoiceLineSchema.safeParse({
      nombreNuevo: 'Impresora A2',
      quantity: 1,
      unitPrice: 300,
    });

    expect(r.success).toBe(false);
    if (r.success) return;
    const texto = r.error.issues.map((i) => i.message).join(' | ');
    expect(texto).toMatch(/filamento,? .*impresora.*insumo/i);
  });

  // ⚠️ Este test usaba 'COMPONENT' como ejemplo de tipo inventado hasta el
  // 2026-10-20, cuando pasó a ser válido (una factura real traía una placa de
  // impresión). El ejemplo cambió; la regla —un tipo que el enum no conoce no
  // entra— es la misma.
  it('un tipo inventado → se rechaza', () => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({
        nombreNuevo: 'Algo',
        nuevoTipo: 'MARCIANO',
        quantity: 1,
        unitPrice: 1,
      }).success,
    ).toBe(false);
  });

  /**
   * La otra mitad: sin ella, una línea del catálogo podría declarar un tipo que
   * contradice a su propia ficha y nadie lo frenaría.
   */
  it.each([
    ['un filamento del catálogo', { materialId: 'mat-1' }],
    ['una impresora del catálogo', { printerId: 'imp-1' }],
    ['un insumo del catálogo', { componentId: 'ins-1' }],
  ])('%s con nuevoTipo → se rechaza', (_, ficha) => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({
        ...ficha,
        nuevoTipo: 'MATERIAL',
        quantity: 1,
        unitPrice: 10,
      }).success,
    ).toBe(false);
  });

  // Los hermanos alcanzables: sin esto, lo de arriba pasaría con un schema que
  // rechazara TODA línea del catálogo.
  it.each([
    ['un filamento del catálogo', { materialId: 'mat-1' }],
    ['una impresora del catálogo', { printerId: 'imp-1' }],
    ['un insumo del catálogo', { componentId: 'ins-1' }],
  ])('%s sin nuevoTipo → se acepta', (_, ficha) => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({ ...ficha, quantity: 1, unitPrice: 10 }).success,
    ).toBe(true);
  });
});

/**
 * EL PRECIO QUE TE COBRARON, al recibir.
 *
 * ⚠️ Es **opcional** a propósito: el caso normal es que llegue a lo pactado, y
 * entonces no hay nada que informar y se usa el de la línea. Exigirlo obligaría
 * a retipear el mismo número en cada recepción, que es como se cuela un error.
 *
 * ⚠️ Y lo que NO viaja sigue siendo el **monto**: sale de cantidad × precio. Si
 * el cliente mandara el total, dos recepciones podrían sumar algo distinto de
 * la factura y nadie se enteraría.
 */
describe('PurchaseReceiveSchema: el precio real de la entrega', () => {
  it('sin precio se acepta: llegó a lo pactado', () => {
    const r = PurchaseReceiveSchema.safeParse({ quantity: 6 });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.unitPrice ?? null).toBeNull();
  });

  it('con el precio que te cobraron se acepta y llega como número', () => {
    const r = PurchaseReceiveSchema.safeParse({ quantity: 6, unitPrice: 7.5 });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.unitPrice).toBe(7.5);
  });

  /** Un rollo regalado es un dato verdadero: $0 entra. */
  it('un precio de 0 se acepta', () => {
    expect(PurchaseReceiveSchema.safeParse({ quantity: 1, unitPrice: 0 }).success).toBe(true);
  });

  /** Una factura no es el lugar para una devolución. */
  it('un precio negativo se rechaza', () => {
    expect(PurchaseReceiveSchema.safeParse({ quantity: 1, unitPrice: -1 }).success).toBe(false);
  });

  it('un precio que no es número se rechaza', () => {
    expect(PurchaseReceiveSchema.safeParse({ quantity: 1, unitPrice: '7.5' }).success).toBe(false);
  });

  /** ⚠️ El MONTO no viaja: un `amount` en el cuerpo se descarta. */
  it('un monto en el cuerpo no se guarda: el precio lo decide la cantidad', () => {
    const r = PurchaseReceiveSchema.safeParse({ quantity: 6, unitPrice: 7.5, amount: 1 });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect('amount' in r.data).toBe(false);
  });
});

/**
 * ⚠️ **UN ABONO TOMADO DEL SALDO A FAVOR NO SALE DE NINGÚN BOLSILLO.**
 *
 * Esa plata ya salió el día que pagaste de más. Por eso el abono dice **de qué
 * factura** sale el saldo (`tomadoDeFacturaId`) y **no puede** traer contraparte
 * ni cuenta: con una contraparte, la Caja lo contaría como aporte y le quedaría
 * debiendo plata que nunca puso; con una cuenta, diría que salió de un banco
 * del que no salió nada.
 */
describe('PurchaseInvoicePaymentSchema: el abono tomado del saldo a favor', () => {
  const base = { date: '2026-10-10', amount: 15 };

  it('un abono normal sigue entrando igual, sin decir nada del saldo', () => {
    const r = PurchaseInvoicePaymentSchema.safeParse(base);
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.tomadoDeFacturaId ?? null).toBeNull();
  });

  it('con la factura de origen se acepta', () => {
    const r = PurchaseInvoicePaymentSchema.safeParse({ ...base, tomadoDeFacturaId: 'f-vieja' });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.tomadoDeFacturaId).toBe('f-vieja');
  });

  it('un abono normal SÍ puede decir quién puso la plata', () => {
    expect(
      PurchaseInvoicePaymentSchema.safeParse({ ...base, counterpartyId: 'cp-1', accountId: 'cu-1' })
        .success,
    ).toBe(true);
  });

  it('tomado del saldo Y con contraparte se RECHAZA', () => {
    expect(
      PurchaseInvoicePaymentSchema.safeParse({
        ...base,
        tomadoDeFacturaId: 'f-vieja',
        counterpartyId: 'cp-1',
      }).success,
    ).toBe(false);
  });

  it('tomado del saldo Y con cuenta se RECHAZA', () => {
    expect(
      PurchaseInvoicePaymentSchema.safeParse({
        ...base,
        tomadoDeFacturaId: 'f-vieja',
        accountId: 'cu-1',
      }).success,
    ).toBe(false);
  });

  /** El monto sigue siendo obligatorio y positivo: tomar $0 no es tomar nada. */
  it('un monto de 0 se rechaza igual que en un abono normal', () => {
    expect(
      PurchaseInvoicePaymentSchema.safeParse({ ...base, amount: 0, tomadoDeFacturaId: 'f-vieja' })
        .success,
    ).toBe(false);
  });
});

/**
 * UNA LÍNEA ES UNA SOLA COSA (ampliado el 2026-10-20 con el insumo).
 *
 * ⚠️ Sin esto, una línea podría apuntar a un filamento Y a un insumo a la vez,
 * y `receive()` tendría que elegir: el gasto saldría enlazado a uno de los dos
 * según el orden del código, que es la peor forma de decidir.
 */
describe('PurchaseInvoiceLineSchema: una línea es UNA sola cosa', () => {
  it.each([
    ['filamento + insumo', { materialId: 'mat-1', componentId: 'ins-1' }],
    ['impresora + insumo', { printerId: 'imp-1', componentId: 'ins-1' }],
    ['insumo + algo nuevo', { componentId: 'ins-1', nombreNuevo: 'Placa', nuevoTipo: 'COMPONENT' }],
  ])('%s → se rechaza', (_, linea) => {
    expect(PurchaseInvoiceLineSchema.safeParse({ ...linea, quantity: 1, unitPrice: 10 }).success).toBe(false);
  });

  it('una línea sin NADA tampoco entra: algo hay que comprar', () => {
    expect(PurchaseInvoiceLineSchema.safeParse({ quantity: 1, unitPrice: 10 }).success).toBe(false);
  });
});

/**
 * RECARGA O CON CARRETE EN LA LÍNEA (2026-10-20).
 *
 * ⚠️ Son TRES valores. `null` es "el proveedor no lo dijo", NO "con carrete":
 * la misma regla que `Expense.isRefill`, y la razón por la que la columna es
 * nullable sin default.
 */
describe('PurchaseInvoiceLineSchema: recarga o con carrete', () => {
  const base = { materialId: 'mat-1', quantity: 1, unitPrice: 20 };

  it.each([
    ['recarga', true],
    ['con carrete', false],
    ['no lo dijo', null],
  ])('%s → se acepta y se conserva', (_, isRefill) => {
    const r = PurchaseInvoiceLineSchema.parse({ ...base, isRefill });
    expect(r.isRefill).toBe(isRefill);
  });

  it('ausente queda ausente: no se rellena con un default', () => {
    expect(PurchaseInvoiceLineSchema.parse(base).isRefill).toBeUndefined();
  });

  it('un texto no entra: "refill" no es un booleano', () => {
    expect(PurchaseInvoiceLineSchema.safeParse({ ...base, isRefill: 'refill' }).success).toBe(false);
  });
});

/**
 * LA FICHA QUE NACE, CON SU TIPO (2026-10-20).
 *
 * ⚠️ Hasta ese día `receive()` creaba la ficha solo con nombre y precio. Una
 * ficha sin tipo queda **FUERA del precio de cotización** —`preciosPorTipo`
 * hace `if (!type) continue`—, así que la calculadora cotizaba sin contar lo
 * que costó ese rollo, **sin avisar**. Además salía como "Sin especificar" en
 * Análisis y no agrupaba en la reposición por color: el mismo desorden que se
 * había limpiado a mano en las 23 fichas de Bambu dos días antes.
 */
describe('PurchaseInvoiceLineSchema: la ficha nueva trae su tipo', () => {
  const nuevo = { nombreNuevo: 'PLA Basic Bambu Lab Magenta', nuevoTipo: 'MATERIAL', quantity: 1, unitPrice: 20 };

  it('un filamento nuevo SIN tipo se RECHAZA: nacería mudo', () => {
    expect(PurchaseInvoiceLineSchema.safeParse(nuevo).success).toBe(false);
  });

  it('el mensaje dice por qué: sin tipo la calculadora no puede cotizarlo', () => {
    const r = PurchaseInvoiceLineSchema.safeParse(nuevo);
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error.issues.map((i) => i.message).join(' | ')).toMatch(/tipo.*cotizar|cotizar.*tipo/i);
  });

  it('con su tipo entra, y la marca y el color viajan con él', () => {
    const r = PurchaseInvoiceLineSchema.parse({
      ...nuevo,
      nuevoTipoFilamento: 'PLA Basic',
      nuevaMarca: 'Bambu Lab',
      nuevoColor: 'Magenta',
    });
    expect(r.nuevoTipoFilamento).toBe('PLA Basic');
    expect(r.nuevaMarca).toBe('Bambu Lab');
    expect(r.nuevoColor).toBe('Magenta');
  });

  /**
   * ⚠️ La marca y el color SÍ son opcionales: vacíos molestan menos y no rompen
   * ninguna cuenta. Es el tipo el único cuya ausencia miente en silencio.
   */
  it('sin marca ni color entra igual: solo el tipo es obligatorio', () => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({ ...nuevo, nuevoTipoFilamento: 'PLA Basic' }).success,
    ).toBe(true);
  });

  it.each([
    ['una impresora nueva', { nombreNuevo: 'Impresora A2', nuevoTipo: 'PRINTER' }],
    ['un insumo nuevo', { nombreNuevo: 'Placa', nuevoTipo: 'COMPONENT' }],
  ])('%s no necesita tipo de filamento', (_, linea) => {
    expect(PurchaseInvoiceLineSchema.safeParse({ ...linea, quantity: 1, unitPrice: 40 }).success).toBe(true);
  });

  /**
   * La otra mitad. En una línea del catálogo estos campos contradecirían a la
   * ficha que ya existe, y nadie sabría cuál manda.
   */
  it('una línea del catálogo con marca/tipo/color se RECHAZA', () => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({
        materialId: 'mat-1',
        nuevoTipoFilamento: 'PETG',
        quantity: 1,
        unitPrice: 10,
      }).success,
    ).toBe(false);
  });

  /** Su hermano alcanzable: sin él, un schema que rechazara TODA línea del catálogo pasaría. */
  it('…y sin ellos entra', () => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({ materialId: 'mat-1', quantity: 1, unitPrice: 10 }).success,
    ).toBe(true);
  });
});

/**
 * EL CÓDIGO PROPIO NO VIAJA EN EL BODY (2026-11-01).
 *
 * ⚠️ `code` es la identidad de la compra y la asigna el servidor. Si el
 * cliente pudiera mandarlo, podría pisar el correlativo de otra compra o
 * reventar el UNIQUE de la base desde afuera. Es el mismo patrón que el saldo:
 * **un campo que decide identidad o plata no sale nunca del body.**
 */
describe('PurchaseInvoiceUpsertSchema: el código lo pone el servidor', () => {
  const ALTA = { date: '2026-11-01', lines: [{ materialId: 'm1', quantity: 1, unitPrice: 10 }] };

  it('descarta un `code` mandado desde afuera', () => {
    const r = PurchaseInvoiceUpsertSchema.parse({ ...ALTA, code: 999 });
    expect(r).not.toHaveProperty('code');
  });

  it('el número del proveedor sí se acepta', () => {
    expect(PurchaseInvoiceUpsertSchema.parse({ ...ALTA, reference: 'A-001' }).reference).toBe('A-001');
  });
});

/**
 * EL ABONO EN OTRA MONEDA (fase B, tarea 5).
 *
 * ⚠️ El cliente manda lo que el dueño escribió —la tasa por su NOMBRE y los
 * bolívares— y **el servidor calcula el USD**. Nunca viaja la tasa ni el monto
 * en USD como verdad: con cualquiera de los dos, el dueño (o quien tenga el
 * token) elegiría cuánto vale lo que pagó.
 */
describe('PurchaseInvoicePaymentSchema: el abono en otra moneda', () => {
  const enBs = { date: '2026-11-12', currencyLabel: 'Binance / USDT', amountForeign: 1900 };

  it('moneda + monto en esa moneda, sin monto en USD, se acepta', () => {
    const r = PurchaseInvoicePaymentSchema.safeParse(enBs);
    expect(r.success).toBe(true);
  });

  it('un abono en USD sigue exigiendo su monto', () => {
    expect(PurchaseInvoicePaymentSchema.safeParse({ date: '2026-11-12' }).success).toBe(false);
    expect(PurchaseInvoicePaymentSchema.safeParse({ date: '2026-11-12', amount: 7.6 }).success).toBe(true);
  });

  it.each([
    ['sin la moneda', { date: '2026-11-12', amountForeign: 1900 }],
    ['sin el monto en esa moneda', { date: '2026-11-12', currencyLabel: 'Binance / USDT' }],
  ])('el par va completo: %s se rechaza', (_, cuerpo) => {
    expect(PurchaseInvoicePaymentSchema.safeParse(cuerpo).success).toBe(false);
  });

  it('el monto en esa moneda tiene que ser positivo', () => {
    expect(PurchaseInvoicePaymentSchema.safeParse({ ...enBs, amountForeign: 0 }).success).toBe(false);
  });

  it('la TASA no viaja: si llega, el schema la descarta', () => {
    const r = PurchaseInvoicePaymentSchema.safeParse({ ...enBs, rate: 1 });
    expect(r.success).toBe(true);
    if (r.success) expect('rate' in r.data).toBe(false);
  });

  it('tomado del saldo a favor PROHÍBE el par foráneo (no hubo pago en otra moneda)', () => {
    expect(
      PurchaseInvoicePaymentSchema.safeParse({ ...enBs, tomadoDeFacturaId: 'f-vieja' }).success,
    ).toBe(false);
  });

  it('…y su hermano alcanzable: tomado del saldo sin par foráneo SÍ entra', () => {
    expect(
      PurchaseInvoicePaymentSchema.safeParse({
        date: '2026-11-12',
        amount: 15,
        tomadoDeFacturaId: 'f-vieja',
      }).success,
    ).toBe(true);
  });

  it('`refundable` es un booleano opcional', () => {
    expect(
      PurchaseInvoicePaymentSchema.safeParse({ date: '2026-11-12', amount: 5, refundable: false }).success,
    ).toBe(true);
    expect(
      PurchaseInvoicePaymentSchema.safeParse({ date: '2026-11-12', amount: 5, refundable: 'no' }).success,
    ).toBe(false);
  });
});

/**
 * DESCUENTO POR LÍNEA (fase 3, tarea 5): lo que el contrato deja pasar y lo
 * que rechaza. El NETO no lo valida el cliente: lo calcula el servidor, y un
 * neto negativo no entra.
 */
describe('PurchaseInvoiceLineSchema: el descuento', () => {
  const base = { materialId: 'mat', quantity: 1 };

  it('precio de lista + $5 de descuento → se acepta sin unitPrice', () => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({ ...base, listPrice: 25, discountType: 'AMOUNT', discountValue: 5 })
        .success,
    ).toBe(true);
  });

  it('20 % → se acepta', () => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({ ...base, listPrice: 25, discountType: 'PERCENT', discountValue: 20 })
        .success,
    ).toBe(true);
  });

  it('un descuento NEGATIVO → se rechaza', () => {
    const r = PurchaseInvoiceLineSchema.safeParse({
      ...base,
      listPrice: 25,
      discountType: 'AMOUNT',
      discountValue: -5,
    });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error.issues.map((i) => i.message).join(' | ')).toMatch(/descuento no puede ser negativo/i);
  });

  it('un porcentaje mayor que 100 → se rechaza', () => {
    const r = PurchaseInvoiceLineSchema.safeParse({
      ...base,
      listPrice: 25,
      discountType: 'PERCENT',
      discountValue: 120,
    });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error.issues.map((i) => i.message).join(' | ')).toMatch(/más de 100 ?%/i);
  });

  it('…y 100 % exacto sí entra (un regalo)', () => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({ ...base, listPrice: 25, discountType: 'PERCENT', discountValue: 100 })
        .success,
    ).toBe(true);
  });

  it('un descuento en $ mayor que el precio (neto negativo) → se rechaza', () => {
    const r = PurchaseInvoiceLineSchema.safeParse({
      ...base,
      listPrice: 25,
      discountType: 'AMOUNT',
      discountValue: 30,
    });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error.issues.map((i) => i.message).join(' | ')).toMatch(/mayor que el precio/i);
  });

  it('…y uno igual al precio sí entra (neto 0)', () => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({ ...base, listPrice: 25, discountType: 'AMOUNT', discountValue: 25 })
        .success,
    ).toBe(true);
  });

  it('un tipo de descuento sin valor → se rechaza', () => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({ ...base, listPrice: 25, discountType: 'AMOUNT' }).success,
    ).toBe(false);
  });

  it('un descuento sin precio de lista → se rechaza: no hay sobre qué descontar', () => {
    expect(
      PurchaseInvoiceLineSchema.safeParse({ ...base, unitPrice: 25, discountType: 'AMOUNT', discountValue: 5 })
        .success,
    ).toBe(false);
  });

  it('sin precio de lista NI unitPrice → se rechaza', () => {
    expect(PurchaseInvoiceLineSchema.safeParse({ ...base }).success).toBe(false);
  });

  it('una línea vieja (solo unitPrice) sigue entrando igual', () => {
    expect(PurchaseInvoiceLineSchema.safeParse({ ...base, unitPrice: 7 }).success).toBe(true);
  });
});

/**
 * ENVÍO / OTROS CARGOS (fase 3, tarea 6): en USD, o en otra moneda con el
 * NOMBRE de la tasa (la tasa la resuelve el servidor, igual que en un abono).
 */
describe('PurchaseInvoiceExtraChargesSchema', () => {
  it('en USD → se acepta', () => {
    expect(PurchaseInvoiceExtraChargesSchema.safeParse({ extraCharges: 2 }).success).toBe(true);
  });

  it('en Bs: nombre de la tasa + lo pagado en ella → se acepta', () => {
    expect(
      PurchaseInvoiceExtraChargesSchema.safeParse({
        extraChargesCurrencyLabel: 'Binance / USDT',
        extraChargesForeign: 500,
      }).success,
    ).toBe(true);
  });

  it('sin nada → se acepta: es quitar el envío', () => {
    expect(PurchaseInvoiceExtraChargesSchema.safeParse({}).success).toBe(true);
  });

  it('la tasa sin el monto (o al revés) → se rechaza', () => {
    expect(
      PurchaseInvoiceExtraChargesSchema.safeParse({ extraChargesCurrencyLabel: 'Binance / USDT' }).success,
    ).toBe(false);
    expect(PurchaseInvoiceExtraChargesSchema.safeParse({ extraChargesForeign: 500 }).success).toBe(false);
  });

  it('un envío negativo → se rechaza', () => {
    const r = PurchaseInvoiceExtraChargesSchema.safeParse({ extraCharges: -2 });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error.issues.map((i) => i.message).join(' | ')).toMatch(/envío no puede ser negativo/i);
  });

  it('lo pagado en Bs en cero o negativo → se rechaza', () => {
    expect(
      PurchaseInvoiceExtraChargesSchema.safeParse({
        extraChargesCurrencyLabel: 'Binance / USDT',
        extraChargesForeign: 0,
      }).success,
    ).toBe(false);
  });

  it('⚠️ la TASA no viaja: si el cliente la manda, se descarta', () => {
    const r = PurchaseInvoiceExtraChargesSchema.parse({
      extraChargesCurrencyLabel: 'Binance / USDT',
      extraChargesForeign: 500,
      extraChargesRate: 1,
    } as never);
    expect('extraChargesRate' in r).toBe(false);
  });
});

describe('El envío entra al CREAR; al corregir la factura no viaja', () => {
  const factura = { date: '2026-11-28', lines: [{ materialId: 'mat', quantity: 1, unitPrice: 10 }] };

  it('PurchaseInvoiceCreateSchema lo acepta', () => {
    expect(PurchaseInvoiceCreateSchema.parse({ ...factura, extraCharges: 2 }).extraCharges).toBe(2);
  });

  it('PurchaseInvoiceUpsertSchema (corregir) lo descarta: el envío tiene su propia puerta', () => {
    const r = PurchaseInvoiceUpsertSchema.parse({ ...factura, extraCharges: 2 } as never);
    expect('extraCharges' in r).toBe(false);
  });
});

/**
 * EL TOPE DE LOS MONTOS (revisión de la fase 3, 2026-11-28).
 *
 * Las columnas son `Decimal(12,4)` (USD: hasta 99.999.999,9999) y
 * `Decimal(14,4)` (lo pagado en otra moneda). Un número que no entra hacía que
 * Postgres rechazara la escritura y el cliente recibiera un **500** sin decir
 * qué estaba mal. Ahora es un 400 con el campo y el motivo. Cada rechazo va con
 * su hermano en el tope exacto, que pasa.
 */
describe('el tope de los montos de una compra', () => {
  const mensajes = (r: { success: boolean; error?: { issues: { message: string; path: (string | number)[] }[] } }) =>
    r.success ? '' : r.error!.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(' | ');
  const linea = (over: Record<string, unknown>) => ({ materialId: 'mat', quantity: 1, ...over });
  const DE_MAS = MONTO_MAXIMO_DE_COMPRA + 1;

  it('los topes son los de las columnas: Decimal(12,4) y Decimal(14,4)', () => {
    expect(MONTO_MAXIMO_DE_COMPRA).toBe(99_999_999.9999);
    expect(MONTO_MAXIMO_EN_MONEDA).toBe(9_999_999_999.9999);
  });

  it.each([
    ['unitPrice', { unitPrice: DE_MAS }],
    ['listPrice', { listPrice: DE_MAS }],
    ['discountValue', { listPrice: 10, discountType: 'AMOUNT', discountValue: DE_MAS }],
  ])('una línea con %s más grande que el tope → se rechaza diciendo cuál', (campo, over) => {
    expect(mensajes(PurchaseInvoiceLineSchema.safeParse(linea(over)))).toMatch(
      new RegExp(`${campo}: .*demasiado grande`, 'i'),
    );
  });

  it.each([
    ['unitPrice', { unitPrice: MONTO_MAXIMO_DE_COMPRA }],
    ['listPrice', { listPrice: MONTO_MAXIMO_DE_COMPRA }],
    ['discountValue', { listPrice: MONTO_MAXIMO_DE_COMPRA, discountType: 'AMOUNT', discountValue: MONTO_MAXIMO_DE_COMPRA }],
  ])('hermano: %s justo en el tope pasa', (_, over) => {
    expect(PurchaseInvoiceLineSchema.safeParse(linea(over)).success).toBe(true);
  });

  it('el envío en USD más grande que el tope → se rechaza', () => {
    expect(mensajes(PurchaseInvoiceExtraChargesSchema.safeParse({ extraCharges: DE_MAS }))).toMatch(
      /extraCharges: .*demasiado grande/i,
    );
    expect(PurchaseInvoiceExtraChargesSchema.safeParse({ extraCharges: MONTO_MAXIMO_DE_COMPRA }).success).toBe(true);
  });

  it('lo pagado de envío en otra moneda más grande que SU tope (14,4) → se rechaza', () => {
    const en = (extraChargesForeign: number) =>
      PurchaseInvoiceExtraChargesSchema.safeParse({ extraChargesCurrencyLabel: 'Binance / USDT', extraChargesForeign });
    expect(mensajes(en(MONTO_MAXIMO_EN_MONEDA + 1))).toMatch(/extraChargesForeign: .*demasiado grande/i);
    // El de la moneda es más ancho que el del USD: 100 millones de Bs sí entran.
    expect(en(MONTO_MAXIMO_EN_MONEDA).success).toBe(true);
    expect(en(DE_MAS).success).toBe(true);
  });

  it('al CARGAR la factura el envío tiene el mismo tope', () => {
    const factura = { date: '2026-11-28', lines: [linea({ unitPrice: 10 })] };
    expect(PurchaseInvoiceCreateSchema.safeParse({ ...factura, extraCharges: DE_MAS }).success).toBe(false);
    expect(PurchaseInvoiceCreateSchema.safeParse({ ...factura, extraCharges: MONTO_MAXIMO_DE_COMPRA }).success).toBe(true);
  });

  it('el precio informado al recibir más grande que el tope → se rechaza', () => {
    expect(mensajes(PurchaseReceiveSchema.safeParse({ quantity: 1, unitPrice: DE_MAS }))).toMatch(
      /unitPrice: .*demasiado grande/i,
    );
    expect(PurchaseReceiveSchema.safeParse({ quantity: 1, unitPrice: MONTO_MAXIMO_DE_COMPRA }).success).toBe(true);
  });
});
