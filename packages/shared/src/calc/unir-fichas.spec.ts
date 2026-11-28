import {
  UnirFichaSchema,
  costoPorUnidadDeCompraDeInsumo,
  costoPorUnidadDeInsumo,
  paqueteDesdeCompraDeInsumo,
  type CompraDeInsumo,
} from './unir-fichas';

/**
 * EL COSTO POR UNIDAD DE UNA COMPRA DE INSUMO (28/11). `Expense.quantity` NO
 * cuenta siempre lo mismo: depende de por qué puerta entró la compra.
 *
 * - Recibida por FACTURA (`purchaseInvoiceLineId`): la línea cuenta UNIDADES.
 * - Importada del Excel (`EXCEL_IMPORT`): UNIDADES (`quantity = cantidad`).
 * - Registrar compra (`MANUAL` sin factura): PAQUETES de la ficha, porque el
 *   panel guarda `monto / cantidad` como precio del paquete.
 *
 * Los números son las 9 compras de insumos de PRODUCCIÓN (consulta de solo
 * lectura del 28/11). Tratar todo como unidades dejaba el paquete de 100 de
 * «Argolla llavero» en $984 con una compra de $9,84 por 1 paquete.
 */
const compra = (
  amount: number,
  quantity: number | null,
  source: CompraDeInsumo['source'],
  factura = false,
): CompraDeInsumo => ({ amount, quantity, source, purchaseInvoiceLineId: factura ? 'linea' : null });

describe('costoPorUnidadDeCompraDeInsumo — importadas del Excel: por UNIDAD', () => {
  it.each([
    ['Imanes: $10 por 100', compra(10, 100, 'EXCEL_IMPORT'), 100, 0.1],
    ['Papel de burbujas: $9 por 3', compra(9, 3, 'EXCEL_IMPORT'), 3, 3],
    ['Clicks: $15 por 20', compra(15, 20, 'EXCEL_IMPORT'), 40, 0.75],
    ['Clicks: $20 por 40', compra(20, 40, 'EXCEL_IMPORT'), 40, 0.5],
    // Era «Argollas» (paquete de 25) y ya está unida a «Argolla llavero» (100):
    // el tamaño de paquete de la ficha NO entra en la cuenta.
    ['Argolla llavero 17/09: $7,27 por 25', compra(7.27, 25, 'EXCEL_IMPORT'), 100, 0.2908],
  ])('%s', (_, c, unidades, esperado) => {
    expect(costoPorUnidadDeCompraDeInsumo(c, unidades)).toBeCloseTo(esperado, 10);
  });
});

describe('costoPorUnidadDeCompraDeInsumo — Registrar compra (MANUAL): por PAQUETE', () => {
  it.each([
    ['Argolla llavero 12/11: $9,84 por 1 paquete de 100', compra(9.84, 1, 'MANUAL'), 100, 0.0984],
    ['Papel de burbujas 12/11: $7,26 por 1 paquete de 3', compra(7.26, 1, 'MANUAL'), 3, 2.42],
    ['Caja de embalar 16/11: $9,18 por 1 paquete de 10', compra(9.18, 1, 'MANUAL'), 10, 0.918],
  ])('%s', (_, c, unidades, esperado) => {
    expect(costoPorUnidadDeCompraDeInsumo(c, unidades)).toBeCloseTo(esperado, 10);
  });
});

describe('costoPorUnidadDeCompraDeInsumo — recibida por FACTURA: por UNIDAD', () => {
  it('C-0009: 100 × $0,0986 = $9,86 → $0,0986 la unidad, sin dividir por el paquete', () => {
    expect(costoPorUnidadDeCompraDeInsumo(compra(9.86, 100, 'MANUAL', true), 100)).toBeCloseTo(0.0986, 10);
  });

  it('C-0001: Bambu Plate $40 por 1 (paquete de 1)', () => {
    expect(costoPorUnidadDeCompraDeInsumo(compra(40, 1, 'MANUAL', true), 1)).toBe(40);
  });

  it('la factura manda aunque el origen diga MANUAL: su `source` es el de la fila, no el de la puerta', () => {
    // Mismo monto y cantidad: con factura es por unidad, sin factura por paquete.
    expect(costoPorUnidadDeCompraDeInsumo(compra(9.84, 1, 'MANUAL', true), 100)).toBe(9.84);
    expect(costoPorUnidadDeCompraDeInsumo(compra(9.84, 1, 'MANUAL'), 100)).toBeCloseTo(0.0984, 10);
  });
});

describe('costoPorUnidadDeCompraDeInsumo — lo que no dice cuánto costó la unidad', () => {
  it('sin cantidad, o con cantidad 0, no hay costo (null), no un costo de 0', () => {
    expect(costoPorUnidadDeCompraDeInsumo(compra(9.84, null, 'MANUAL'), 100)).toBeNull();
    expect(costoPorUnidadDeCompraDeInsumo(compra(9.84, 0, 'EXCEL_IMPORT'), 100)).toBeNull();
  });

  it('una compra MANUAL de una ficha sin unidades por paquete no se adivina', () => {
    expect(costoPorUnidadDeCompraDeInsumo(compra(9.84, 1, 'MANUAL'), 0)).toBeNull();
  });

  it.each(['RECONCILIATION', 'MIGRATION'] as const)('un origen que no es una compra (%s) no se adivina', (source) => {
    expect(costoPorUnidadDeCompraDeInsumo(compra(9.84, 1, source), 100)).toBeNull();
  });
});

describe('paqueteDesdeCompraDeInsumo — el paquete del destino', () => {
  it('Argolla llavero: la compra de $9,84 por 1 paquete deja el paquete de 100 en $9,84, NO en $984', () => {
    expect(paqueteDesdeCompraDeInsumo(compra(9.84, 1, 'MANUAL'), 100, 100)).toBe(9.84);
  });

  it('C-0009 recibida: 100 × $0,0986 deja el paquete de 100 en $9,86 (lo que el dueño puso a mano)', () => {
    expect(paqueteDesdeCompraDeInsumo(compra(9.86, 100, 'MANUAL', true), 100, 100)).toBe(9.86);
  });

  it('la importada de «Argollas» ($7,27 por 25) en un paquete de 100: $29,08', () => {
    expect(paqueteDesdeCompraDeInsumo(compra(7.27, 25, 'EXCEL_IMPORT'), 25, 100)).toBe(29.08);
  });

  it('una MANUAL se divide por el paquete de SU ficha, no por el del destino', () => {
    // 1 paquete de 25 por $9,84 = $0,3936 la unidad → el paquete de 100 cuesta $39,36.
    expect(paqueteDesdeCompraDeInsumo(compra(9.84, 1, 'MANUAL'), 25, 100)).toBe(39.36);
  });

  it('redondea a 4 decimales, que es lo que guarda la base', () => {
    expect(paqueteDesdeCompraDeInsumo(compra(10, 3, 'EXCEL_IMPORT'), 3, 1)).toBe(3.3333);
  });

  it('sin costo por unidad, no hay paquete que calcular (null)', () => {
    expect(paqueteDesdeCompraDeInsumo(compra(9.84, null, 'MANUAL'), 100, 100)).toBeNull();
  });
});

describe('costoPorUnidadDeInsumo', () => {
  it('es el precio del paquete entre sus unidades', () => {
    expect(costoPorUnidadDeInsumo(50, 100)).toBe(0.5);
    expect(costoPorUnidadDeInsumo(7.27, 25)).toBeCloseTo(0.2908, 4);
  });
});

describe('UnirFichaSchema', () => {
  it('pide el destino', () => {
    expect(UnirFichaSchema.safeParse({}).success).toBe(false);
    expect(UnirFichaSchema.safeParse({ destinoId: '' }).success).toBe(false);
    expect(UnirFichaSchema.parse({ destinoId: 'm2' })).toEqual({ destinoId: 'm2' });
  });

  it('descarta cualquier otro campo (no se cuela precio ni estado)', () => {
    expect(UnirFichaSchema.parse({ destinoId: 'm2', rollPrice: 0, status: 'ACTIVE' })).toEqual({ destinoId: 'm2' });
  });
});
