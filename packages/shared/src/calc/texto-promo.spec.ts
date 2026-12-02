import { avisosDeTextoPromo, DATOS_DE_PROMO, rellenarTextoPromo, type ProductoParaPromo } from './texto-promo';
import { StoreProductCreateSchema } from '../schemas/store';

const URL_TIENDA = 'https://bananolab-3d.com';
const llaveros: ProductoParaPromo = {
  name: 'Llaveros personalizados',
  slug: 'llaveros-personalizados',
  priceUsd: 2.5,
  visible: true,
  priceTiers: [
    { minQty: 5, unitPriceUsd: 2.1 },
    { minQty: 10, unitPriceUsd: 1.9 },
  ],
};

/** El caso del dueño: cuatro tamaños que cambian el precio, dos con otros días. */
const reno: ProductoParaPromo = {
  name: 'Reno navideño',
  slug: 'reno-navideno',
  priceUsd: 6,
  visible: true,
  priceTiers: [],
  leadTimeDays: 2,
  optionGroups: [
    {
      name: 'Tamaño',
      options: [
        { value: '15 cm', priceDeltaUsd: 0, leadTimeDays: null },
        { value: '20 cm', priceDeltaUsd: 4, leadTimeDays: null },
        { value: '25 cm', priceDeltaUsd: 9, leadTimeDays: 3 },
        { value: '30 cm', priceDeltaUsd: 14, leadTimeDays: 3 },
      ],
    },
    {
      name: 'Color',
      options: [
        { value: 'rojo', priceDeltaUsd: 0 },
        { value: 'verde', priceDeltaUsd: 0 },
        { value: 'marrón', priceDeltaUsd: 0 },
        { value: 'blanco', priceDeltaUsd: 0 },
      ],
    },
  ],
};

const rellenar = (texto: string, p: ProductoParaPromo) => rellenarTextoPromo(texto, p, URL_TIENDA);

describe('rellenarTextoPromo', () => {
  it('rellena nombre, precio y enlace', () => {
    expect(rellenar('🔑 {nombre} a {precio} · {enlace}', llaveros)).toBe(
      '🔑 Llaveros personalizados a $2,50 · https://bananolab-3d.com/producto/llaveros-personalizados',
    );
  });

  it('un dato desconocido queda tal cual', () => {
    expect(rellenar('{precios}', llaveros)).toBe('{precios}');
  });

  it('un precio entero sale sin decimales, y uno con centavos con dos', () => {
    expect(rellenar('{precio}', { ...llaveros, priceUsd: 4 })).toBe('$4');
    expect(rellenar('{precio}', { ...llaveros, priceUsd: 1.1 })).toBe('$1,10');
    // 5,999 se cobra $6,00: no puede salir «$6,00» por un lado y «$6» por otro.
    expect(rellenar('{precio}', { ...llaveros, priceUsd: 5.999 })).toBe('$6');
  });
});

describe('{tramos}', () => {
  it('sale un tramo por línea', () => {
    expect(rellenar('{tramos}', llaveros)).toBe('• Desde 5 u: $2,10 c/u\n• Desde 10 u: $1,90 c/u');
  });

  it('el caso del dueño: los identificadores', () => {
    const identificadores = {
      ...llaveros,
      priceUsd: 1.5,
      priceTiers: [
        { minQty: 10, unitPriceUsd: 1.25 },
        { minQty: 20, unitPriceUsd: 1.1 },
      ],
    };
    expect(rellenar('{tramos}', identificadores)).toBe('• Desde 10 u: $1,25 c/u\n• Desde 20 u: $1,10 c/u');
  });

  it('ordena los tramos por cantidad', () => {
    const p = { ...llaveros, priceTiers: [llaveros.priceTiers[1], llaveros.priceTiers[0]] };
    expect(rellenar('{tramos}', p)).toBe('• Desde 5 u: $2,10 c/u\n• Desde 10 u: $1,90 c/u');
  });

  it('un tramo viejo por porcentaje sale en precio', () => {
    const p = { ...llaveros, priceTiers: [{ minQty: 10, discountPct: 0.2 }] };
    expect(rellenar('{tramos}', p)).toBe('• Desde 10 u: $2 c/u');
  });

  it('sin tramos queda vacío', () => {
    expect(rellenar('a{tramos}b', { ...llaveros, priceTiers: [] })).toBe('ab');
  });
});

describe('{dias}', () => {
  it('dice los días de producción de la ficha', () => {
    expect(rellenar('{dias}', { ...llaveros, leadTimeDays: 2 })).toBe('Listo en 2 días');
  });

  it('un día va en singular', () => {
    expect(rellenar('{dias}', { ...llaveros, leadTimeDays: 1 })).toBe('Listo en 1 día');
  });

  it('el caso del dueño: las opciones con otros días van entre paréntesis', () => {
    expect(rellenar('{dias}', reno)).toBe('Listo en 2 días (25 cm y 30 cm: 3 días)');
  });

  it('opciones con días DISTINTOS entre sí se agrupan por días, de menos a más', () => {
    const p: ProductoParaPromo = {
      ...reno,
      optionGroups: [
        {
          name: 'Tamaño',
          options: [
            { value: '40 cm', priceDeltaUsd: 0, leadTimeDays: 5 },
            { value: '25 cm', priceDeltaUsd: 0, leadTimeDays: 3 },
            { value: '30 cm', priceDeltaUsd: 0, leadTimeDays: 3 },
            { value: '35 cm', priceDeltaUsd: 0, leadTimeDays: 3 },
          ],
        },
      ],
    };
    expect(rellenar('{dias}', p)).toBe('Listo en 2 días (25 cm, 30 cm y 35 cm: 3 días; 40 cm: 5 días)');
  });

  it('una opción con los MISMOS días que la ficha no se repite', () => {
    const p: ProductoParaPromo = {
      ...reno,
      optionGroups: [{ name: 'Tamaño', options: [{ value: '15 cm', priceDeltaUsd: 0, leadTimeDays: 2 }] }],
    };
    expect(rellenar('{dias}', p)).toBe('Listo en 2 días');
  });

  it('sin días en ningún lado: entrega a convenir', () => {
    expect(rellenar('{dias}', llaveros)).toBe('Entrega a convenir');
    expect(rellenar('{dias}', { ...llaveros, leadTimeDays: null })).toBe('Entrega a convenir');
    // 0 días no es «listo hoy»: es el campo vacío del formulario.
    expect(rellenar('{dias}', { ...llaveros, leadTimeDays: 0 })).toBe('Entrega a convenir');
  });

  it('sin días en la ficha pero con días en una opción, se dice igual', () => {
    const p: ProductoParaPromo = {
      ...llaveros,
      optionGroups: [{ name: 'Tamaño', options: [{ value: 'Grande', priceDeltaUsd: 0, leadTimeDays: 4 }] }],
    };
    expect(rellenar('{dias}', p)).toBe('Entrega a convenir (Grande: 4 días)');
  });
});

describe('{opciones}', () => {
  it('el caso del dueño: lo que cambia el precio va en lista con el precio FINAL', () => {
    expect(rellenar('{opciones}', reno)).toBe(
      'Tamaño:\n• 15 cm: $6\n• 20 cm: $10\n• 25 cm: $15\n• 30 cm: $20\nColor: rojo, verde, marrón o blanco',
    );
  });

  it('un grupo que no cambia el precio sale en una línea', () => {
    const p: ProductoParaPromo = { ...reno, optionGroups: [reno.optionGroups![1]] };
    expect(rellenar('{opciones}', p)).toBe('Color: rojo, verde, marrón o blanco');
  });

  it('una lista de dos se une con «o», y una de una va sola', () => {
    const grupo = (valores: string[]) => ({
      name: 'Color',
      options: valores.map((value) => ({ value, priceDeltaUsd: 0 })),
    });
    expect(rellenar('{opciones}', { ...reno, optionGroups: [grupo(['rojo', 'verde'])] })).toBe('Color: rojo o verde');
    expect(rellenar('{opciones}', { ...reno, optionGroups: [grupo(['rojo'])] })).toBe('Color: rojo');
  });

  it('los nombres salen como están escritos en la ficha', () => {
    const p: ProductoParaPromo = {
      ...reno,
      optionGroups: [{ name: 'Material', options: [{ value: 'PLA', priceDeltaUsd: 0 }, { value: 'PETG', priceDeltaUsd: 0 }] }],
    };
    expect(rellenar('{opciones}', p)).toBe('Material: PLA o PETG');
  });

  it('con dos grupos que cambian el precio, cada lista suma solo SU recargo', () => {
    const p: ProductoParaPromo = {
      ...reno,
      priceUsd: 10,
      optionGroups: [
        { name: 'Tamaño', options: [{ value: 'Chico', priceDeltaUsd: 0 }, { value: 'Grande', priceDeltaUsd: 5 }] },
        { name: 'Acabado', options: [{ value: 'Liso', priceDeltaUsd: 0 }, { value: 'Pintado', priceDeltaUsd: 2.5 }] },
      ],
    };
    expect(rellenar('{opciones}', p)).toBe(
      'Tamaño:\n• Chico: $10\n• Grande: $15\nAcabado:\n• Liso: $10\n• Pintado: $12,50',
    );
  });

  it('un recargo negativo también cuenta como cambio de precio', () => {
    const p: ProductoParaPromo = {
      ...reno,
      optionGroups: [{ name: 'Versión', options: [{ value: 'Completa', priceDeltaUsd: 0 }, { value: 'Sin base', priceDeltaUsd: -1 }] }],
    };
    expect(rellenar('{opciones}', p)).toBe('Versión:\n• Completa: $6\n• Sin base: $5');
  });

  it('una opción a medio escribir (sin nombre) no sale', () => {
    const p: ProductoParaPromo = {
      ...reno,
      optionGroups: [{ name: 'Color', options: [{ value: 'rojo', priceDeltaUsd: 0 }, { value: '  ', priceDeltaUsd: 0 }] }],
    };
    expect(rellenar('{opciones}', p)).toBe('Color: rojo');
  });

  it('sin opciones queda vacío', () => {
    expect(rellenar('a{opciones}b', llaveros)).toBe('ab');
    expect(rellenar('a{opciones}b', { ...llaveros, optionGroups: [{ name: 'Color', options: [] }] })).toBe('ab');
  });
});

describe('avisosDeTextoPromo', () => {
  it('avisa de un dato desconocido y lista los que sí existen', () => {
    const avisos = avisosDeTextoPromo('{precios}', llaveros);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toContain('{precios}');
    for (const dato of DATOS_DE_PROMO) expect(avisos[0]).toContain(`{${dato}}`);
  });

  it('los datos son seis, con los tres nuevos', () => {
    expect([...DATOS_DE_PROMO].sort()).toEqual(['dias', 'enlace', 'nombre', 'opciones', 'precio', 'tramos']);
  });

  it('avisa del enlace con la ficha en borrador', () => {
    const avisos = avisosDeTextoPromo('{enlace}', { ...llaveros, visible: false });
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toContain('{enlace}');
  });

  it('avisa de {tramos} sin tramos', () => {
    const avisos = avisosDeTextoPromo('{tramos}', { ...llaveros, priceTiers: [] });
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toContain('{tramos}');
  });

  it('avisa de {opciones} sin opciones', () => {
    const avisos = avisosDeTextoPromo('{opciones}', llaveros);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toContain('{opciones}');
  });

  it('avisa de {dias} cuando va a decir «Entrega a convenir»', () => {
    const avisos = avisosDeTextoPromo('{dias}', llaveros);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toContain('Entrega a convenir');
  });

  it('un texto limpio no avisa nada', () => {
    const completo = { ...reno, priceTiers: llaveros.priceTiers };
    expect(avisosDeTextoPromo('{nombre} {precio} {tramos} {opciones} {dias} {enlace}', completo)).toEqual([]);
  });
});

describe('promoText en el contrato de la ficha', () => {
  const base = { name: 'X', priceUsd: 1 };
  it('rechaza más de 2000 caracteres', () => {
    expect(StoreProductCreateSchema.safeParse({ ...base, promoText: 'a'.repeat(2001) }).success).toBe(false);
  });
  it('acepta 2000 y null', () => {
    expect(StoreProductCreateSchema.safeParse({ ...base, promoText: 'a'.repeat(2000) }).success).toBe(true);
    expect(StoreProductCreateSchema.safeParse({ ...base, promoText: null }).success).toBe(true);
  });
});
