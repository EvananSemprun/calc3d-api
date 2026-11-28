import Decimal from 'decimal.js';
import { z } from 'zod';

/**
 * UNIR DOS FICHAS DUPLICADAS (13/11): filamentos o insumos.
 *
 * ⚠️ **Unir repunta, no reescribe.** Cada compra pasada pasa a apuntar a la ficha
 * destino; su monto y su fecha NO se tocan. Lo único que se recalcula es el
 * precio de referencia de la ficha que sobrevive, y sale de la ÚLTIMA compra del
 * conjunto unido (la regla que ya existía: «el precio sigue a la última compra
 * por fecha»), no de elegir a mano el de una de las dos fichas.
 */
export const UnirFichaSchema = z.object({ destinoId: z.string().min(1, 'Falta la ficha destino') });
export type UnirFichaDto = z.infer<typeof UnirFichaSchema>;

/**
 * Lo que una unión va a mover (y lo que movió). Lo calcula UNA sola función de la
 * API, la misma para la vista previa y para la unión, así que el número que el
 * dueño confirma es el que se ejecuta.
 *
 * Los costeos de las fichas de la tienda NO apuntan a la ficha por id: llevan su
 * nombre dentro del snapshot y el recosteo la busca POR NOMBRE. Por eso unir
 * también renombra esa línea (solo el nombre: el costo congelado no se toca) y
 * `productos` cuenta cuántas fichas de la tienda se ven afectadas.
 */
export interface UnionVista {
  origen: { id: string; name: string };
  destino: { id: string; name: string };
  /** Compras (gastos) que pasan a la ficha destino. */
  compras: number;
  /** Líneas de factura que piden la ficha de origen y pasan a la destino. */
  lineasDeFactura: number;
  /** Fichas de la tienda cuyo costeo usa la ficha de origen: su línea pasa a llamarse como el destino. */
  productos: number;
  /** Conteos de rollos que pasan al destino (solo filamento; 0 en insumos). */
  conteos: number;
  /** De esos, los de un mes en que las DOS fichas tenían conteo: se suman. */
  conteosQueSeSuman: number;
  /**
   * Costo de referencia: por ROLLO en filamento, por UNIDAD en insumos. `despues`
   * es el de la última compra del conjunto; sin ninguna compra con cantidad, la
   * ficha destino conserva el suyo (`deLaUltimaCompra: false`).
   */
  precio: { antes: number; despues: number; deLaUltimaCompra: boolean };
  /**
   * Solo insumos (`null` en filamento): el precio del PAQUETE del destino, con
   * sus unidades. Va además del costo por unidad para que un error de orden de
   * magnitud ($9,84 contra $984) se vea antes de confirmar.
   */
  paquete: { unidades: number; antes: number; despues: number } | null;
}

/** Lo que cuesta cada unidad de un insumo. */
export function costoPorUnidadDeInsumo(packagePrice: number, unitsPerPackage: number): number {
  if (unitsPerPackage <= 0) return 0;
  return new Decimal(packagePrice).div(unitsPerPackage).toNumber();
}

/**
 * Una compra de insumo tal como la guarda `Expense`: lo que hace falta para
 * saber qué cuenta su `quantity`.
 */
export interface CompraDeInsumo {
  amount: number | string;
  quantity: number | null;
  /** Con línea de factura, la compra entró al RECIBIR una factura. */
  purchaseInvoiceLineId: string | null;
  /** `RecordSource` de Prisma. */
  source: 'MANUAL' | 'EXCEL_IMPORT' | 'RECONCILIATION' | 'MIGRATION';
}

/**
 * Lo que costó cada UNIDAD de una compra de insumo (28/11). ⚠️ `quantity` NO
 * cuenta siempre lo mismo, depende de por qué puerta entró la compra:
 *
 * - **Recibida por factura** (`purchaseInvoiceLineId`): la línea cuenta
 *   UNIDADES (`receive()` guarda `quantity: dto.quantity` y las fichas que nacen
 *   ahí tienen `unitsPerPackage: 1`).
 * - **Importada del Excel** (`EXCEL_IMPORT`): UNIDADES. `import-negocio.mjs`
 *   guardó `quantity = cantidad` y un paquete de `cantidad` unidades.
 * - **Registrar compra** (`MANUAL` sin factura): PAQUETES de la ficha dueña de
 *   la compra. El panel guarda `monto / cantidad` como precio del paquete, así
 *   que hay que dividir por `unitsPerPackageDeSuFicha`.
 *
 * Tratar todo como unidades dejó el paquete de 100 de «Argolla llavero» en $984
 * con una compra de $9,84 por 1 paquete. `null` = la compra no dice cuánto costó
 * la unidad (sin cantidad, o un origen que no es una compra): no se adivina.
 */
export function costoPorUnidadDeCompraDeInsumo(compra: CompraDeInsumo, unitsPerPackageDeSuFicha: number): number | null {
  const unidad = costoPorUnidadExacto(compra, unitsPerPackageDeSuFicha);
  return unidad === null ? null : unidad.toNumber();
}

/**
 * El precio del PAQUETE del destino que deja una compra: su costo por unidad ×
 * las unidades del paquete del destino. Se conserva el tamaño de paquete de la
 * ficha en vez de cambiarlo, porque «unidades por paquete» es lo que el dueño ve
 * y edita. Redondea a 4 decimales: es lo que guarda la base. La usan Unir y
 * Recibir factura: una sola cuenta para la misma pregunta.
 */
export function paqueteDesdeCompraDeInsumo(
  compra: CompraDeInsumo,
  unitsPerPackageDeSuFicha: number,
  unitsPerPackageDelDestino: number,
): number | null {
  const unidad = costoPorUnidadExacto(compra, unitsPerPackageDeSuFicha);
  if (unidad === null) return null;
  return unidad.mul(unitsPerPackageDelDestino).toDecimalPlaces(4).toNumber();
}

/** Sin redondear: el paquete se redondea una sola vez, al final. */
function costoPorUnidadExacto(compra: CompraDeInsumo, unitsPerPackageDeSuFicha: number): Decimal | null {
  if (compra.quantity == null || compra.quantity <= 0) return null;
  const porCantidad = new Decimal(compra.amount).div(compra.quantity);
  if (compra.purchaseInvoiceLineId) return porCantidad;
  switch (compra.source) {
    case 'EXCEL_IMPORT':
      return porCantidad;
    case 'MANUAL':
      return unitsPerPackageDeSuFicha > 0 ? porCantidad.div(unitsPerPackageDeSuFicha) : null;
    case 'RECONCILIATION':
    case 'MIGRATION':
      return null;
    default: {
      const nunca: never = compra.source;
      return nunca;
    }
  }
}
