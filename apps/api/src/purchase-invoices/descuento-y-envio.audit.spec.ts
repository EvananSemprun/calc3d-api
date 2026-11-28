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
