import { precioDeLineaDeCompra, precioNetoConDescuento } from './purchase-invoice';

/**
 * DESCUENTO POR LÍNEA (fase 3, tarea 5). Los números del dueño, puestos a
 * mano: un rollo de $25 con $5 de descuento cuesta $20, y con 20 % también.
 */
describe('precioNetoConDescuento', () => {
  it('$25 con $5 de descuento → $20', () => {
    expect(precioNetoConDescuento(25, 'AMOUNT', 5)).toBe(20);
  });

  it('$25 con 20 % de descuento → $20', () => {
    expect(precioNetoConDescuento(25, 'PERCENT', 20)).toBe(20);
  });

  it('el porcentaje va en PUNTOS, no en fracción: 20 es 20 %, no 2000 %', () => {
    expect(precioNetoConDescuento(10, 'PERCENT', 20)).toBe(8);
  });

  it('redondea a 4 decimales, como el precio guardado (Decimal 12,4)', () => {
    // 0,0986 con 15 % = 0,08381 → 0,0838
    expect(precioNetoConDescuento(0.0986, 'PERCENT', 15)).toBe(0.0838);
  });

  it('100 % deja la línea en 0 (un regalo): es un neto válido', () => {
    expect(precioNetoConDescuento(25, 'PERCENT', 100)).toBe(0);
  });

  it('un descuento mayor que el precio da un neto NEGATIVO: no se recorta acá, lo rechaza el contrato', () => {
    expect(precioNetoConDescuento(25, 'AMOUNT', 30)).toBe(-5);
  });
});

describe('precioDeLineaDeCompra', () => {
  it('con precio de lista y descuento, el unitPrice es el NETO y se guardan los tres', () => {
    expect(
      precioDeLineaDeCompra({ listPrice: 25, discountType: 'AMOUNT', discountValue: 5 }),
    ).toEqual({ unitPrice: 20, listPrice: 25, discountType: 'AMOUNT', discountValue: 5 });
  });

  it('⚠️ el unitPrice que mande el cliente junto al descuento se IGNORA', () => {
    expect(
      precioDeLineaDeCompra({ unitPrice: 1, listPrice: 25, discountType: 'PERCENT', discountValue: 20 })
        .unitPrice,
    ).toBe(20);
  });

  it('sin descuento, los tres en null y el unitPrice como siempre', () => {
    expect(precioDeLineaDeCompra({ unitPrice: 7 })).toEqual({
      unitPrice: 7,
      listPrice: null,
      discountType: null,
      discountValue: null,
    });
  });

  it('un precio de lista sin descuento es el precio de la línea, y no se guarda aparte', () => {
    expect(precioDeLineaDeCompra({ unitPrice: 1, listPrice: 25 })).toEqual({
      unitPrice: 25,
      listPrice: null,
      discountType: null,
      discountValue: null,
    });
  });

  it('un descuento de 0 no es un descuento: los tres en null', () => {
    expect(
      precioDeLineaDeCompra({ listPrice: 25, discountType: 'AMOUNT', discountValue: 0 }),
    ).toEqual({ unitPrice: 25, listPrice: null, discountType: null, discountValue: null });
  });
});
