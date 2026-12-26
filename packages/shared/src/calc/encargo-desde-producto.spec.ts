import {
  aplicarPrecios,
  cambiosDeFicha,
  costoDelEncargo,
  descripcionDeLinea,
  diasDeProduccion,
  camposQueFaltan,
  exigePersonalizacion,
  faltaPersonalizacion,
  renglonesDeLinea,
  preciosDeEncargo,
  productosTocados,
  type ProductoParaEncargo,
} from './encargo-desde-producto';
import { orderTotal, type OrderLine } from './order';

const TRAMOS = [
  { minQty: 5, unitPriceUsd: 2.1 },
  { minQty: 10, unitPriceUsd: 1.9 },
  { minQty: 20, unitPriceUsd: 1.7 },
  { minQty: 50, unitPriceUsd: 1.45 },
  { minQty: 100, unitPriceUsd: 1.3 },
];

function llaveros(tramos: ProductoParaEncargo['priceTiers'] = TRAMOS): ProductoParaEncargo {
  return {
    id: 'llav',
    name: 'Llaveros personalizados',
    priceUsd: 2.5,
    minQty: 1,
    leadTimeDays: 3,
    priceTiers: tramos,
    custom: true,
    customRequired: false,
    optionGroups: [
      {
        name: 'Modelo',
        required: true,
        options: [
          { value: 'Letra B', priceDeltaUsd: 0, leadTimeDays: null },
          { value: 'Ficha de póker', priceDeltaUsd: 0, leadTimeDays: null },
        ],
      },
      {
        name: 'Tamaño',
        required: false,
        options: [{ value: 'Grande', priceDeltaUsd: 0.5, leadTimeDays: 5 }],
      },
    ],
  };
}

function linea(over: Partial<OrderLine> = {}): OrderLine {
  return {
    description: 'Llaveros personalizados',
    quantity: 25,
    unitPrice: 0,
    productId: 'llav',
    options: [{ grupo: 'Modelo', valor: 'Letra B' }],
    priceMode: 'SUGERIDO',
    ...over,
  };
}

const B25 = linea();
const P25 = linea({ options: [{ grupo: 'Modelo', valor: 'Ficha de póker' }] });

describe('preciosDeEncargo (caso #60)', () => {
  it('una línea de 25 → 1.70', () => {
    const [r] = preciosDeEncargo([B25], [llaveros()]);
    expect(r.sugerido).toBe(1.7);
    expect(r.cantidadDelProducto).toBe(25);
    expect(r.tramoDesde).toBe(20);
    expect(r.precioLista).toBe(2.5);
  });

  it('25 Letra B + 25 Ficha de póker → 1.45 las dos y orderTotal 72.50', () => {
    const lineas = [B25, P25];
    const r = preciosDeEncargo(lineas, [llaveros()]);
    expect(r.map((x) => x.sugerido)).toEqual([1.45, 1.45]);
    expect(r[0].cantidadDelProducto).toBe(50);
    expect(r[0].tramoDesde).toBe(50);
    const aplicadas = aplicarPrecios(lineas, [llaveros()], 'todos');
    expect(orderTotal(aplicadas)).toBe(72.5);
  });

  it('quitar una → la otra vuelve a 1.70', () => {
    const [r] = preciosDeEncargo([P25], [llaveros()]);
    expect(r.sugerido).toBe(1.7);
  });

  it('una ESPECIAL a 2.00 de 25 cuenta para el tramo: la otra de 25 SUGERIDO queda en 1.45', () => {
    const especial = linea({ priceMode: 'ESPECIAL', unitPrice: 2 });
    const r = aplicarPrecios([especial, P25], [llaveros()], 'todos');
    expect(r[1].unitPrice).toBe(1.45);
    expect(r[0].unitPrice).toBe(2);
  });

  it('recargo con precio fijo: 50 Grande → 1.45 + 0.5 = 1.95', () => {
    const grande = linea({
      quantity: 50,
      options: [
        { grupo: 'Modelo', valor: 'Letra B' },
        { grupo: 'Tamaño', valor: 'Grande' },
      ],
    });
    const [r] = preciosDeEncargo([grande], [llaveros()]);
    expect(r.sugerido).toBe(1.95);
    expect(r.precioLista).toBe(3);
  });

  it('tramo viejo por discountPct (lista 2.5, 10 u → 2.00)', () => {
    const p = llaveros([{ minQty: 10, discountPct: 0.2 }]);
    const [r] = preciosDeEncargo([linea({ quantity: 10 })], [p]);
    expect(r.sugerido).toBe(2);
  });

  it('producto que no está en la lista → sugerido null y aplicarPrecios no toca la línea', () => {
    const l = linea({ productId: 'borrado', unitPrice: 9 });
    const [r] = preciosDeEncargo([l], [llaveros()]);
    expect(r.sugerido).toBeNull();
    expect(r.precioLista).toBeNull();
    expect(r.tramoDesde).toBeNull();
    expect(aplicarPrecios([l], [llaveros()], 'todos')[0].unitPrice).toBe(9);
  });

  it('línea suelta (sin productId) → sugerido null', () => {
    const l = linea({ productId: null, unitPrice: 4 });
    expect(preciosDeEncargo([l], [llaveros()])[0].sugerido).toBeNull();
  });
});

describe('aplicarPrecios', () => {
  const lineas = [B25, linea({ productId: 'otro', unitPrice: 7 })];
  const otro: ProductoParaEncargo = { ...llaveros(), id: 'otro', priceTiers: [] };

  it('con Set vacío no toca nada', () => {
    const r = aplicarPrecios(lineas, [llaveros(), otro], new Set());
    expect(r.map((l) => l.unitPrice)).toEqual([0, 7]);
  });

  it("con {'llav'} solo toca llav", () => {
    const r = aplicarPrecios(lineas, [llaveros(), otro], new Set(['llav']));
    expect(r.map((l) => l.unitPrice)).toEqual([1.7, 7]);
  });

  it('no muta el arreglo de entrada', () => {
    aplicarPrecios(lineas, [llaveros(), otro], 'todos');
    expect(lineas[0].unitPrice).toBe(0);
  });
});

describe('productosTocados', () => {
  const suelta = linea({ productId: null, quantity: 1, unitPrice: 3 });
  const antes = [B25, P25, suelta];

  it('cambiar 25 → 30 → {llav}', () => {
    const ahora = [linea({ quantity: 30 }), P25, suelta];
    expect([...productosTocados(antes, ahora)]).toEqual(['llav']);
  });

  it('cambiar solo una línea suelta → vacío', () => {
    const ahora = [B25, P25, { ...suelta, quantity: 9, unitPrice: 5 }];
    expect(productosTocados(antes, ahora).size).toBe(0);
  });

  it('reordenar líneas → vacío', () => {
    expect(productosTocados(antes, [suelta, P25, B25]).size).toBe(0);
  });

  it('agregar una línea de llav → {llav}', () => {
    expect([...productosTocados(antes, [...antes, linea({ quantity: 5 })])]).toEqual(['llav']);
  });

  it('quitar una línea de llav → {llav}', () => {
    expect([...productosTocados(antes, [B25, suelta])]).toEqual(['llav']);
  });

  it('cambiar opciones → {llav}', () => {
    const ahora = [linea({ options: P25.options }), P25, suelta];
    expect([...productosTocados(antes, ahora)]).toEqual(['llav']);
  });

  it('cambiar solo el precio no cuenta', () => {
    expect(productosTocados(antes, [{ ...B25, unitPrice: 5 }, P25, suelta]).size).toBe(0);
  });
});

describe('cambiosDeFicha', () => {
  const fichaNueva = llaveros(TRAMOS.map((t) => (t.minQty === 50 ? { ...t, unitPriceUsd: 1.5 } : t)));
  const antes = [linea({ unitPrice: 1.45 }), linea({ unitPrice: 1.45, options: P25.options })];

  it('ficha con tramo 50 subido a 1.50: 25+25 → 30+25 recalculado → 2 cambios', () => {
    const ahora = aplicarPrecios(
      [linea({ quantity: 30, unitPrice: 1.45 }), { ...antes[1] }],
      [fichaNueva],
      'todos',
    );
    const c = cambiosDeFicha(antes, ahora, antes, [fichaNueva]);
    expect(c).toHaveLength(2);
    expect(c.map((x) => [x.antes, x.despues])).toEqual([
      [1.45, 1.5],
      [1.45, 1.5],
    ]);
    expect(c[0].indice).toBe(0);
    expect(c[0].descripcion).toBe('Llaveros personalizados · Letra B');
  });

  it('ficha SIN cambiar y 25+25 → 25+75 (tramo 100 → 1.30) → 0 cambios', () => {
    const ahora = aplicarPrecios(
      [antes[0], linea({ quantity: 75, unitPrice: 1.45, options: P25.options })],
      [llaveros()],
      'todos',
    );
    expect(ahora.map((l) => l.unitPrice)).toEqual([1.3, 1.3]);
    expect(cambiosDeFicha(antes, ahora, antes, [llaveros()])).toEqual([]);
  });

  it('línea nueva (precioAnterior undefined) → no aparece', () => {
    const ahora = aplicarPrecios([antes[0], antes[1], linea({ quantity: 5 })], [fichaNueva], 'todos');
    const c = cambiosDeFicha(antes, ahora, [antes[0], antes[1], undefined], [fichaNueva]);
    expect(c.map((x) => x.indice)).toEqual([0, 1]);
  });

  it('una línea ESPECIAL nunca avisa', () => {
    const ahora = [{ ...antes[0], priceMode: 'ESPECIAL' as const, unitPrice: 9 }];
    expect(cambiosDeFicha(antes, ahora, [antes[0]], [fichaNueva])).toEqual([]);
  });

  it('ficha sin cambiar, una línea pasa a Grande → 0 cambios', () => {
    const previas = [
      linea({ quantity: 50, unitPrice: 1.45 }),
    ];
    const ahora = aplicarPrecios(
      [
        linea({
          quantity: 50,
          unitPrice: 1.45,
          options: [
            { grupo: 'Modelo', valor: 'Letra B' },
            { grupo: 'Tamaño', valor: 'Grande' },
          ],
        }),
      ],
      [llaveros()],
      'todos',
    );
    expect(ahora[0].unitPrice).toBe(1.95);
    expect(cambiosDeFicha(previas, ahora, previas, [llaveros()])).toEqual([]);
  });

  it('línea guardada ESPECIAL a 2,00 y el dueño pulsa «Usar el sugerido» → 0 cambios', () => {
    // La línea era especial al abrir la edición: su precio no venía de la ficha, así que
    // compararlo con la ficha de hoy no dice nada de si la ficha cambió.
    const previas = [linea({ quantity: 50, unitPrice: 2, priceMode: 'ESPECIAL' })];
    const ahora = aplicarPrecios(
      [{ ...previas[0], priceMode: 'SUGERIDO' as const }],
      [llaveros()],
      'todos',
    );
    expect(ahora[0].unitPrice).toBe(1.45);
    expect(cambiosDeFicha(previas, ahora, previas, [llaveros()])).toEqual([]);
  });

  it('línea vieja SIN priceMode que pasa a SUGERIDO → 0 cambios', () => {
    const previas = [linea({ quantity: 50, unitPrice: 2, priceMode: undefined })];
    const ahora = aplicarPrecios(
      [{ ...previas[0], priceMode: 'SUGERIDO' as const }],
      [llaveros()],
      'todos',
    );
    expect(ahora[0].unitPrice).toBe(1.45);
    expect(cambiosDeFicha(previas, ahora, previas, [llaveros()])).toEqual([]);
  });
});

describe('descripcionDeLinea', () => {
  it('con opciones y nota', () => {
    const l = linea({
      options: [
        { grupo: 'Modelo', valor: 'Ficha de póker' },
        { grupo: 'Color', valor: 'Negro y blanco' },
      ],
      customNote: 'THE MONEY BAG',
    });
    expect(descripcionDeLinea(l)).toBe(
      'Llaveros personalizados · Ficha de póker · Negro y blanco · "THE MONEY BAG"',
    );
  });

  it('sin opciones ni nota → la descripción tal cual', () => {
    expect(descripcionDeLinea({ description: 'Algo viejo', quantity: 1, unitPrice: 1 })).toBe('Algo viejo');
  });

  it('con nota sola', () => {
    expect(descripcionDeLinea(linea({ options: [], customNote: 'Hola' }))).toBe(
      'Llaveros personalizados · "Hola"',
    );
  });
});

describe('diasDeProduccion', () => {
  it('Letra B → 3; con Grande → 5', () => {
    expect(diasDeProduccion(B25, llaveros())).toBe(3);
    const grande = linea({
      options: [
        { grupo: 'Modelo', valor: 'Letra B' },
        { grupo: 'Tamaño', valor: 'Grande' },
      ],
    });
    expect(diasDeProduccion(grande, llaveros())).toBe(5);
  });

  it('sin ningún plazo → null', () => {
    expect(diasDeProduccion(B25, { ...llaveros(), leadTimeDays: null })).toBeNull();
  });
});

describe('costoDelEncargo', () => {
  it('50 × 0.36 + línea de producto sin costo → {18, 1, 1}', () => {
    const r = costoDelEncargo([linea({ quantity: 50, unitCost: 0.36 }), linea({ unitCost: null })]);
    expect(r).toEqual({ costo: 18, lineasConCosto: 1, lineasSinCosto: 1 });
  });

  it('una línea suelta sin costo no cuenta como sin costeo', () => {
    const r = costoDelEncargo([linea({ productId: null, unitCost: undefined })]);
    expect(r).toEqual({ costo: 0, lineasConCosto: 0, lineasSinCosto: 0 });
  });
});

describe('faltaPersonalizacion', () => {
  const obligatorio = { ...llaveros(), customRequired: true };

  it.each([undefined, null, '', '  \n '])('obligatoria y con la nota %j: falta', (customNote) => {
    expect(faltaPersonalizacion(linea({ customNote }), obligatorio)).toBe(true);
  });

  it('obligatoria y escrita: no falta', () => {
    expect(faltaPersonalizacion(linea({ customNote: 'Y y J' }), obligatorio)).toBe(false);
  });

  it('opcional: nunca falta', () => {
    expect(faltaPersonalizacion(linea(), llaveros())).toBe(false);
  });

  it('una ficha que ya no es personalizable no exige nada', () => {
    expect(faltaPersonalizacion(linea(), { ...obligatorio, custom: false })).toBe(false);
  });
});

describe('campos de personalización en la línea', () => {
  const base = { type: 'LIST' as const, maxLength: null, options: ['Rojo'], hint: null, required: true, onlyFor: null };
  const COLOR = { ...base, id: 'c', label: 'Color 1' };
  const ENLACE = { ...base, id: 'u', label: 'Enlace', type: 'LINK' as const, options: [], onlyFor: { group: 'Modelo', value: 'Letra B' } };
  const ficha = { ...llaveros(), customFields: [COLOR, ENLACE] };
  const datos = [{ campo: 'Color 1', valor: 'Rojo' }];

  it('cada dato va en su renglón, y en uno solo donde no hay lugar', () => {
    const l = linea({ customFields: datos });
    expect(renglonesDeLinea(l)).toEqual(['Llaveros personalizados · Letra B', 'Color 1: Rojo']);
    expect(descripcionDeLinea(l)).toBe('Llaveros personalizados · Letra B · Color 1: Rojo');
  });

  it('dice qué falta, y lo que depende de una opción solo con esa opción', () => {
    expect(camposQueFaltan(linea(), ficha)).toEqual(['Color 1', 'Enlace']);
    expect(camposQueFaltan(P25, ficha)).toEqual(['Color 1']);
    expect(camposQueFaltan({ ...P25, customFields: datos }, ficha)).toEqual([]);
    expect(camposQueFaltan(linea(), { ...ficha, custom: false })).toEqual([]);
  });

  it('con campos, el cuadro único deja de ser obligatorio', () => {
    expect(exigePersonalizacion({ ...ficha, customRequired: true })).toBe(false);
    expect(exigePersonalizacion({ ...ficha, customFields: [], customRequired: true })).toBe(true);
  });
});
