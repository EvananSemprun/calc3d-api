/**
 * LA LÍNEA DE PRODUCTO, CONTRA EL PIPE REAL.
 *
 * Que el schema de `shared` declare `productId`, `options`, `customNote`,
 * `priceMode` y `unitCost` no sirve si la ruta valida otro schema o ninguno:
 * Zod descarta en silencio lo que no conoce y el servicio recibiría una línea
 * sin producto. Por eso va contra el `ZodValidationPipe` REAL que la ruta
 * tiene puesto (metadata real de Nest), no contra un mock.
 */
import 'reflect-metadata';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { OrdersController } from './orders.module';

type Cuerpo = { lines?: Record<string, unknown>[] };

function pipeDe(metodo: string) {
  const meta = Reflect.getMetadata(ROUTE_ARGS_METADATA, OrdersController, metodo) as Record<
    string,
    { pipes: unknown[] }
  >;
  const body = Object.entries(meta ?? {}).find(([k]) => k.startsWith('3:'))?.[1];
  const pipe = body?.pipes.find((p) => p instanceof ZodValidationPipe) as
    | ZodValidationPipe<Cuerpo>
    | undefined;
  if (!pipe) throw new Error(`falta @Body(new ZodValidationPipe(...)) en OrdersController.${metodo}`);
  return pipe;
}

const linea = {
  description: 'Llavero',
  quantity: 10,
  unit: 'u',
  unitPrice: 1.9,
  productId: 'llav',
  options: [{ grupo: 'Modelo', valor: 'Letra B' }],
  customNote: 'Nombre: Ana',
  customFields: [{ campo: 'Color 1', valor: 'Rojo' }],
  priceMode: 'ESPECIAL',
};

describe.each(['create', 'update'])(
  'OrdersController.%s: la línea de producto llega al servicio',
  (metodo) => {
    const cuerpo = (l: Record<string, unknown>) => ({ clientId: 'c1', lines: [l] });

    it('conserva productId, options, customNote y priceMode', () => {
      const out = pipeDe(metodo).transform(cuerpo(linea)).lines![0];
      expect(out).toMatchObject({
        productId: 'llav',
        options: [{ grupo: 'Modelo', valor: 'Letra B' }],
        customNote: 'Nombre: Ana',
        customFields: [{ campo: 'Color 1', valor: 'Rojo' }],
        priceMode: 'ESPECIAL',
      });
    });

    it('unitCost AUSENTE y unitCost null llegan distintos (el servidor congela uno y respeta el otro)', () => {
      const pipe = pipeDe(metodo);
      const ausente = pipe.transform(cuerpo(linea)).lines![0];
      const nulo = pipe.transform(cuerpo({ ...linea, unitCost: null })).lines![0];
      const fijo = pipe.transform(cuerpo({ ...linea, unitCost: 0.3 })).lines![0];
      expect('unitCost' in ausente).toBe(false);
      expect(nulo.unitCost).toBeNull();
      expect(fijo.unitCost).toBe(0.3);
    });
  },
);
