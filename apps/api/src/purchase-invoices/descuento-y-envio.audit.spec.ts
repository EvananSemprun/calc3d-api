/**
 * DESCUENTO Y ENVÍO EN LAS FACTURAS DE COMPRA (fase 3, 2026-11-28): lo que el
 * PIPE REAL de cada ruta rechaza antes de tocar la base.
 *
 * Son DTOs de entrada con dinero, así que cada regla se prueba contra el
 * `ZodValidationPipe` que cuelga de la ruta (leído de la metadata de Nest) y no
 * contra el schema suelto: un schema cerrado con la ruta sin pipe no cierra
 * nada. Cada rechazo va con su HERMANO que pasa, para que un pipe que
 * rechazara todo no apruebe el test. Y se afirma el MENSAJE: un 400 pelado no
 * dice qué guarda saltó.
 */
import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PurchaseInvoicesController } from './purchase-invoices.module';

function pipeDe(metodo: string): ZodValidationPipe<Record<string, any>> {
  const meta = Reflect.getMetadata(ROUTE_ARGS_METADATA, PurchaseInvoicesController, metodo) as
    | Record<string, { pipes: unknown[] }>
    | undefined;
  const body = Object.entries(meta ?? {}).find(([k]) => k.startsWith('3:'))?.[1]; // 3 = BODY
  const pipe = body?.pipes.find((p) => p instanceof ZodValidationPipe);
  if (!pipe) throw new Error(`falta @Body(new ZodValidationPipe(...)) en ${metodo}`);
  return pipe as ZodValidationPipe<Record<string, any>>;
}

/** El mensaje del 400, para saber QUÉ guarda saltó. */
function rechazo(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof BadRequestException)) throw e;
    const r = e.getResponse() as { errors?: { message: string }[] };
    return (r.errors ?? []).map((x) => x.message).join(' | ');
  }
  throw new Error('no rechazó');
}

const factura = (linea: Record<string, unknown>) => ({
  date: '2026-11-28',
  lines: [{ materialId: 'mat', quantity: 1, ...linea }],
});

describe.each(['create', 'update'])('%s — el descuento por línea, en el pipe real', (metodo) => {
  it('un descuento NEGATIVO → 400', () => {
    expect(
      rechazo(() =>
        pipeDe(metodo).transform(factura({ listPrice: 25, discountType: 'AMOUNT', discountValue: -5 })),
      ),
    ).toMatch(/descuento no puede ser negativo/i);
  });

  it('un porcentaje mayor que 100 → 400', () => {
    expect(
      rechazo(() =>
        pipeDe(metodo).transform(factura({ listPrice: 25, discountType: 'PERCENT', discountValue: 101 })),
      ),
    ).toMatch(/más de 100/i);
  });

  it('un NETO negativo ($30 de descuento sobre $25) → 400', () => {
    expect(
      rechazo(() =>
        pipeDe(metodo).transform(factura({ listPrice: 25, discountType: 'AMOUNT', discountValue: 30 })),
      ),
    ).toMatch(/mayor que el precio de lista/i);
  });

  it('hermano: $5 sobre $25 pasa, y el descuento llega al servicio', () => {
    const dto = pipeDe(metodo).transform(factura({ listPrice: 25, discountType: 'AMOUNT', discountValue: 5 }));
    expect(dto.lines[0]).toMatchObject({ listPrice: 25, discountType: 'AMOUNT', discountValue: 5 });
  });
});


describe('PUT /purchase-invoices/:id/extra-charges — el envío, en el pipe real', () => {
  it('un envío NEGATIVO → 400', () => {
    expect(rechazo(() => pipeDe('fijarCargo').transform({ extraCharges: -2 }))).toMatch(
      /envío no puede ser negativo/i,
    );
  });

  it('la moneda sin lo pagado en ella → 400', () => {
    expect(
      rechazo(() => pipeDe('fijarCargo').transform({ extraChargesCurrencyLabel: 'Binance / USDT' })),
    ).toMatch(/hacen falta la moneda y lo pagado/i);
  });

  it('⚠️ la TASA no viaja: la que mande el cliente no llega al servicio', () => {
    const dto = pipeDe('fijarCargo').transform({
      extraChargesCurrencyLabel: 'Binance / USDT',
      extraChargesForeign: 500,
      extraChargesRate: 1,
    });
    expect(dto).toEqual({ extraChargesCurrencyLabel: 'Binance / USDT', extraChargesForeign: 500 });
  });

  it('hermano: $2 en USD pasa', () => {
    expect(pipeDe('fijarCargo').transform({ extraCharges: 2 })).toEqual({ extraCharges: 2 });
  });
});

describe('el envío al cargar y al corregir la factura', () => {
  const factura = { date: '2026-11-28', lines: [{ materialId: 'mat', quantity: 1, unitPrice: 10 }] };

  it('al CARGAR viaja', () => {
    expect(pipeDe('create').transform({ ...factura, extraCharges: 2 }).extraCharges).toBe(2);
  });

  it('al cargar, un envío negativo → 400', () => {
    expect(rechazo(() => pipeDe('create').transform({ ...factura, extraCharges: -1 }))).toMatch(
      /envío no puede ser negativo/i,
    );
  });

  it('al CORREGIR no llega al servicio: el envío tiene su propia puerta (la del 409)', () => {
    const dto = pipeDe('update').transform({ ...factura, extraCharges: 2 });
    expect(dto).not.toHaveProperty('extraCharges');
  });
});
