import {
  cargoPorUnidad,
  invoiceTotals,
  montoDeRecepcion,
  repartirCargo,
  repartirCargoEntreLineas,
} from './purchase-invoice';

/**
 * ENVÍO / OTROS CARGOS DE UNA FACTURA (fase 3, tarea 6, 2026-11-28).
 *
 * El número del dueño, puesto a mano: una factura de $10 con $2 de envío
 * cuesta $12, y el costo por unidad de cada ítem sube 20 %. El cargo se
 * reparte entre las líneas en proporción a su valor NETO.
 */
describe('repartirCargo', () => {
  it('$2 sobre líneas de $6 y $4 → $1,20 y $0,80', () => {
    expect(repartirCargo([6, 4], 2)).toEqual([1.2, 0.8]);
  });

  it('la suma repartida cuadra con el cargo: el resto del redondeo va a la línea de MAYOR valor', () => {
    // $1 entre tres líneas iguales: 0,3333 × 3 = 0,9999 → falta 0,0001.
    const r = repartirCargo([5, 7, 5], 1);
    expect(r.reduce((s: number, x: number) => s + x, 0)).toBeCloseTo(1, 10);
    // 1 × 5/17 = 0,2941; 1 × 7/17 = 0,4118 (+ el resto); 0,2941.
    expect(r).toEqual([0.2941, 0.4118, 0.2941]);
  });

  it('con dos líneas de igual valor, el resto va a la PRIMERA (no se reparte al azar)', () => {
    expect(repartirCargo([1, 1, 1], 1)).toEqual([0.3334, 0.3333, 0.3333]);
  });

  it('sin cargo, todo en cero', () => {
    expect(repartirCargo([6, 4], 0)).toEqual([0, 0]);
  });

  it('una línea de $0 (un regalo) no lleva envío', () => {
    expect(repartirCargo([10, 0], 2)).toEqual([2, 0]);
  });

  it('⚠️ si TODAS valen 0 el cargo no desaparece: va entero a la primera línea', () => {
    // El servidor rechaza fijar un envío sobre una factura que vale $0; esto
    // es el respaldo para que el total nunca pierda plata.
    expect(repartirCargo([0, 0], 2)).toEqual([2, 0]);
  });
});

describe('montoDeRecepcion y cargoPorUnidad', () => {
  it('recibir 1 de 2 unidades de $3 con $1,20 de envío en la línea → $3,60', () => {
    expect(montoDeRecepcion(1, 3, 1.2, 2)).toBe(3.6);
  });

  it('el costo por unidad sube 20 % en cada ítem de la factura de $10 con $2', () => {
    // Línea A: 2 × $3 (vale 6) → lleva 1,20 → 0,60 por unidad → $3,60 (+20 %).
    // Línea B: 1 × $4 (vale 4) → lleva 0,80 → $4,80 (+20 %).
    const [a, b] = repartirCargo([6, 4], 2);
    expect(3 + cargoPorUnidad(a, 2)).toBe(3.6);
    expect(4 + cargoPorUnidad(b, 1)).toBe(4.8);
  });

  it('sin envío el monto es cantidad × precio, como siempre', () => {
    expect(montoDeRecepcion(6, 7, 0, 10)).toBe(42);
  });
});

describe('invoiceTotals con envío', () => {
  const LINEAS = [
    { quantity: 2, unitPrice: 3 },
    { quantity: 1, unitPrice: 4 },
  ];

  it('factura de $10 con $2 de envío → total $12 y falta $12', () => {
    const t = invoiceTotals(LINEAS, [], 0, 2);
    expect(t.total).toBe(12);
    expect(t.saldo).toBe(12);
    expect(t.cargoExtra).toBe(2);
    // Nada llegó: todo el total es compromiso.
    expect(t.comprometido).toBe(12);
    expect(t.valorRecibido).toBe(0);
  });

  it('sin envío da lo mismo que ayer: $10', () => {
    const t = invoiceTotals(LINEAS, []);
    expect(t.total).toBe(10);
    expect(t.cargoExtra).toBe(0);
  });

  it('recibida entera (gastos con su parte del envío) y pagada $12: sin deuda ni anticipo', () => {
    const t = invoiceTotals(
      [
        { quantity: 2, unitPrice: 3, received: 2, recepciones: [{ quantity: 2, unitPrice: 3.6 }] },
        { quantity: 1, unitPrice: 4, received: 1, recepciones: [{ quantity: 1, unitPrice: 4.8 }] },
      ],
      [{ amount: 12 }],
      0,
      2,
    );
    expect(t.total).toBe(12);
    expect(t.valorRecibido).toBe(12);
    expect(t.deuda).toBe(0);
    expect(t.anticipo).toBe(0);
    expect(t.saldo).toBe(0);
  });

  it('a medio recibir: lo que llegó vale con su envío y lo pendiente también lleva el suyo', () => {
    // Llegó 1 de las 2 unidades de A ($3,60); falta 1 de A y toda B.
    const t = invoiceTotals(
      [
        { quantity: 2, unitPrice: 3, received: 1, recepciones: [{ quantity: 1, unitPrice: 3.6 }] },
        { quantity: 1, unitPrice: 4 },
      ],
      [{ amount: 5 }],
      0,
      2,
    );
    expect(t.total).toBe(12); // 3,60 + 3,60 + 4,80, sin contar el envío dos veces
    expect(t.valorRecibido).toBe(3.6);
    expect(t.anticipo).toBe(1.4);
    expect(t.deuda).toBe(0);
    expect(t.comprometido).toBe(7);
  });

  it('una entrega a precio INFORMADO lleva el envío encima del precio del proveedor', () => {
    // Pediste 1 a $10 con $2 de envío y te cobraron $11: la entrega vale 13.
    const t = invoiceTotals(
      [{ quantity: 1, unitPrice: 10, received: 1, recepciones: [{ quantity: 1, unitPrice: 13 }] }],
      [],
      0,
      2,
    );
    expect(t.total).toBe(13);
    expect(t.deuda).toBe(13);
  });
});

/**
 * EL REPARTO SOBRE LAS LÍNEAS, en Decimal (revisión de la fase 3, 2026-11-28).
 *
 * El servidor calculaba el valor de cada línea con `cantidad × precio` en
 * coma flotante y el motor en Decimal. Casi siempre da lo mismo, pero no en el
 * desempate: 3 × 0,1 en flotante es 0,30000000000000004, MAYOR que 0,3, así que
 * el resto del redondeo se iba a otra línea según quién hiciera la cuenta. Una
 * sola función para los dos.
 */
describe('repartirCargoEntreLineas', () => {
  it('3 × $0,10 vale lo mismo que 1 × $0,30: el resto va a la PRIMERA, no a la de flotante «mayor»', () => {
    const lineas = [
      { quantity: 1, unitPrice: 0.3 },
      { quantity: 3, unitPrice: 0.1 },
      { quantity: 1, unitPrice: 0.3 },
    ];
    expect(repartirCargoEntreLineas(lineas, 1)).toEqual([0.3334, 0.3333, 0.3333]);
  });

  it('da lo mismo que repartirCargo sobre los valores netos exactos', () => {
    const lineas = [
      { quantity: 2, unitPrice: 3 },
      { quantity: 1, unitPrice: 4 },
    ];
    expect(repartirCargoEntreLineas(lineas, 2)).toEqual(repartirCargo([6, 4], 2));
  });

  it('cantidades o precios negativos valen 0, como en el total', () => {
    expect(
      repartirCargoEntreLineas(
        [
          { quantity: -1, unitPrice: 5 },
          { quantity: 1, unitPrice: 5 },
        ],
        2,
      ),
    ).toEqual([0, 2]);
  });
});
