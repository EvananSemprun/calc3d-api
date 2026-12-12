import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { StoreProductUpdateDto } from '@calc3d/shared';
import { camposDePrecioCambiados, exigirReglasDeProducto } from './reglas-de-producto';

const decimal = (n: number) => new Prisma.Decimal(n);
/** Como sale de Prisma: los montos son `Decimal` y el JSON viene con las claves en otro orden. */
const publicado = {
  visible: true,
  priceUsd: decimal(8.5),
  compareAtUsd: null,
  minQty: 1,
  priceTiers: [{ unitPriceUsd: 7, minQty: 10 }],
  input: { b: 2, a: 1 },
  optionGroups: [
    {
      id: 'g1',
      required: true,
      options: [
        { id: 'chico', priceDeltaUsd: decimal(0) },
        { id: 'grande', priceDeltaUsd: decimal(1.5) },
      ],
    },
  ],
};
const grupo = (options: { id?: string; value: string; priceDeltaUsd: number }[]) => [
  { id: 'g1', name: 'Tamaño', required: true, drivesPhoto: false, options },
];
const CHICO = { id: 'chico', value: 'Chico', priceDeltaUsd: 0 };
const GRANDE = { id: 'grande', value: 'Grande', priceDeltaUsd: 1.5 };
/** Lo que manda el formulario del panel: la ficha ENTERA, aunque solo cambie el nombre. */
const formulario: StoreProductUpdateDto = {
  name: 'Otro nombre',
  priceUsd: 8.5,
  compareAtUsd: null,
  minQty: 1,
  visible: true,
  priceTiers: [{ minQty: 10, unitPriceUsd: 7 }],
  optionGroups: grupo([CHICO, GRANDE]),
};

const operador = (dto: StoreProductUpdateDto, actual: Parameters<typeof exigirReglasDeProducto>[1] = publicado) =>
  () => exigirReglasDeProducto('OPERATOR', actual, dto);
const PRECIO = new ForbiddenException('Tu rol (Operador) no puede cambiar el precio de un producto publicado.');
const PUBLICAR = new ForbiddenException('Tu rol (Operador) no puede publicar u ocultar productos.');

describe('Reglas de un producto por rol', () => {
  it('reenviar el formulario completo de un publicado sin tocar el precio pasa', () => {
    expect(operador(formulario)).not.toThrow();
    expect(operador({ ...formulario, input: { a: 1, b: 2 } as never })).not.toThrow();
  });

  it('un tramo viejo por porcentaje, que el panel traduce a precio al abrir, no es un cambio', () => {
    const viejo = { ...publicado, priceUsd: decimal(1.5), priceTiers: [{ minQty: 10, discountPct: 0.17 }] };
    const traducido = { ...formulario, priceUsd: 1.5, priceTiers: [{ minQty: 10, unitPriceUsd: 1.245 }] };
    expect(camposDePrecioCambiados(viejo, traducido)).toEqual([]);
    expect(camposDePrecioCambiados(viejo, { ...traducido, priceTiers: [{ minQty: 10, unitPriceUsd: 1 }] })).toEqual([
      'priceTiers',
    ]);
  });

  it.each<[string, StoreProductUpdateDto]>([
    ['el precio', { priceUsd: 9 }],
    ['el precio tachado', { compareAtUsd: 12 }],
    ['el mínimo', { minQty: 2 }],
    ['el precio de un tramo', { priceTiers: [{ minQty: 10, unitPriceUsd: 6 }] }],
    ['desde cuántas unidades vale un tramo', { priceTiers: [{ minQty: 5, unitPriceUsd: 7 }] }],
    ['quitar los tramos', { priceTiers: [] }],
    ['el costeo', { input: { a: 1, b: 3 } as never }],
    ['el recargo de una opción', { optionGroups: grupo([CHICO, { ...GRANDE, priceDeltaUsd: 0 }]) }],
    ['una opción nueva con recargo', { optionGroups: grupo([CHICO, GRANDE, { value: 'Gigante', priceDeltaUsd: 2 }]) }],
    ['un id inventado con recargo', { optionGroups: grupo([CHICO, GRANDE, { id: 'x', value: 'Y', priceDeltaUsd: 2 }]) }],
    // Aparte, los dos recargos se sumarían en vez de elegirse uno.
    [
      'mover una opción con recargo a otro grupo',
      { optionGroups: [...grupo([CHICO]), { ...grupo([GRANDE])[0], id: undefined, name: 'Otro' }] },
    ],
    // Se podría pedir sin elegir, o sea sin pagar el recargo.
    ['volver opcional un grupo con recargos', { optionGroups: [{ ...grupo([CHICO, GRANDE])[0], required: false }] }],
    ['borrar una opción con recargo', { optionGroups: grupo([CHICO]) }],
  ])('en un publicado, el Operador no cambia: %s', (_que, dto) => {
    expect(operador(dto)).toThrow(PRECIO);
    expect(() => exigirReglasDeProducto('OWNER', publicado, dto)).not.toThrow();
  });

  it('agregar o quitar una opción sin recargo es editar la ficha, no el precio', () => {
    expect(
      operador({ optionGroups: grupo([GRANDE, { value: 'Mediano', priceDeltaUsd: 0 }]) }),
    ).not.toThrow();
  });

  it('una opción gratis en un grupo obligatorio donde todas tienen recargo sí baja el precio', () => {
    const todasConRecargo = {
      ...publicado,
      optionGroups: [{ id: 'g1', required: true, options: [{ id: 'grande', priceDeltaUsd: decimal(1.5) }] }],
    };
    expect(operador({ optionGroups: grupo([GRANDE]) }, todasConRecargo)).not.toThrow();
    expect(
      operador({ optionGroups: grupo([GRANDE, { value: 'Gratis', priceDeltaUsd: 0 }]) }, todasConRecargo),
    ).toThrow(PRECIO);
  });

  // El ataque: la comparación veía el +1,5 y no el 0 repetido, y al guardar ganaba el último.
  it.each<[string, StoreProductUpdateDto['optionGroups']]>([
    ['opción', grupo([CHICO, GRANDE, { ...GRANDE, priceDeltaUsd: 0 }])],
    ['grupo', [...grupo([CHICO, GRANDE]), ...grupo([CHICO])]],
  ])('repetir el id de una %s se rechaza, para cualquier rol', (_, optionGroups) => {
    for (const rol of ['OPERATOR', 'OWNER'] as const) {
      expect(() => exigirReglasDeProducto(rol, publicado, { ...formulario, optionGroups })).toThrow(BadRequestException);
    }
  });

  it('varias opciones nuevas, todavía sin id, no son repetidas', () => {
    const nuevas = [{ value: 'Mini', priceDeltaUsd: 0 }, { value: 'Micro', priceDeltaUsd: 0 }];
    expect(operador({ ...formulario, optionGroups: grupo([CHICO, GRANDE, ...nuevas]) })).not.toThrow();
  });

  it('en un borrador el precio es libre', () => {
    expect(operador({ priceUsd: 9 }, { ...publicado, visible: false })).not.toThrow();
  });

  it('publicar y ocultar es del Dueño', () => {
    expect(operador({ visible: true }, { ...publicado, visible: false })).toThrow(PUBLICAR);
    expect(operador({ visible: false })).toThrow(PUBLICAR);
    expect(() => exigirReglasDeProducto('OWNER', publicado, { visible: false })).not.toThrow();
  });
});
