import type { Prisma } from '@prisma/client';
import type { CompraDeInsumo } from '@calc3d/shared';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Los orígenes que `paqueteDesdeCompraDeInsumo` sabe leer cuando la compra NO
 * entró por factura (con factura siempre se lee, por unidad).
 */
const ORIGENES_QUE_SE_LEEN = ['MANUAL', 'EXCEL_IMPORT'] as const satisfies readonly CompraDeInsumo['source'][];

/**
 * LA COMPRA MÁS RECIENTE DE UN INSUMO que sirve para fijar su precio (28/11).
 * La usan Unir, Recibir y Deshacer, y solo debe existir esta consulta.
 *
 * - Más reciente por fecha y, si hay empate, por `createdAt`: la misma regla
 *   del precio del rollo.
 * - Solo cuenta una compra con cantidad: sin ella no hay costo por unidad.
 * - ⚠️ Solo cuenta una compra que la regla sabe leer: con factura, o `MANUAL`
 *   o `EXCEL_IMPORT`. Una `RECONCILIATION` o `MIGRATION` no dice cuánto costó
 *   la unidad. Si contara como «la última», TAPARÍA a la última válida y el
 *   precio quedaría congelado sin que nadie lo decidiera.
 */
export function ultimaCompraDeInsumo(
  db: Prisma.TransactionClient | PrismaService,
  organizationId: string,
  componentIds: string[],
) {
  return db.expense.findFirst({
    where: {
      organizationId,
      componentId: { in: componentIds },
      quantity: { gt: 0 },
      OR: [{ purchaseInvoiceLineId: { not: null } }, { source: { in: [...ORIGENES_QUE_SE_LEEN] } }],
    },
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    select: { id: true, amount: true, quantity: true, componentId: true, purchaseInvoiceLineId: true, source: true },
  });
}
