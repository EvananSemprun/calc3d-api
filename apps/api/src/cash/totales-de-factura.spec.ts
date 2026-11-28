import { repartoDeAbono } from './helpers-de-caja';
import { totalesDeFactura } from './datos-de-caja';

/**
 * LAS CUENTAS DE UNA FACTURA QUE USA CAJA, con envío (revisión de la fase 3,
 * 2026-11-28).
 *
 * El caso es sintético a propósito: una línea RECIBIDA SIN RECEPCIÓN (sin
 * gasto) en una factura con envío. Con el flujo de hoy no nace sola (ver el
 * comentario de `totalesDeFactura`), pero es la única forma de que el envío
 * cambie lo que Caja lee, y sin este test borrar el envío de la llamada no
 * tumbaba nada.
 */
describe('totalesDeFactura (Caja) con envío', () => {
  // 1 rollo de $10 que llegó (sin gasto registrado) + $2 de envío, pagado $12.
  const factura = {
    extraCharges: 2,
    lines: [
      { quantity: 1, unitPrice: 10, materialId: 'mat', received: 1, expenses: [] },
    ],
    payments: [{ amount: 12, voidedAt: null }],
  };

  it('el total y lo recibido llevan el envío: $12', () => {
    const t = totalesDeFactura(factura);
    expect(t.total).toBe(12);
    expect(t.valorRecibido).toBe(12);
  });

  it('⚠️ pagar los $12 no deja $2 de «anticipo» de mercadería que ya llegó entera', () => {
    const t = totalesDeFactura(factura);
    expect(t.anticipo).toBe(0);
    expect(repartoDeAbono(factura.lines, t)).toEqual({ filament: 1 });
  });

  it('hermano: sin envío, $12 pagados por $10 recibidos sí son $2 de anticipo', () => {
    const t = totalesDeFactura({ ...factura, extraCharges: null });
    expect(t.anticipo).toBe(2);
  });

  it('lo recibido CON recepción ya trae el envío en su gasto: no se cuenta dos veces', () => {
    const t = totalesDeFactura({
      ...factura,
      lines: [{ ...factura.lines[0], expenses: [{ quantity: 1, amount: 12 }] }],
    });
    expect(t.total).toBe(12);
    expect(t.anticipo).toBe(0);
  });
});
