// CUÁNDO UN ENCARGO QUEDÓ LISTO Y CUÁNDO SE ENTREGÓ (2026-11-30, conteo rápido fase 1).
//
// El estado del encargo no tenía fecha propia: «producido» y «entregado» eran solo
// estados. Sin fecha no se puede saber qué se produjo EN un mes, que es lo que
// necesita la comparación «consumo esperado según los encargos» (pospuesta en el
// spec 2026-11-30-conteo-rapido-filamento-design.md). Se empieza a guardar ya para
// que, cuando se construya, haya meses de datos. Sin backfill: no hay de dónde sacarlo.
import type { OrderStatusDto } from '../schemas/api';

export interface FechasDelEncargo {
  readyAt: Date | null;
  deliveredAt: Date | null;
}

/**
 * Las fechas que debe tener un encargo al pasar a `nuevo`. Quien llama decide
 * CUÁNDO llamar (solo si el estado cambia); esta función decide QUÉ fechas quedan.
 *
 * - Antes de estar listo (cotizado, confirmado, en producción): sin fechas. Volver
 *   atrás las borra: no puede quedar «entregado» algo que se rehace.
 * - Una fecha ya guardada NO se mueve: es cuándo pasó la primera vez.
 * - ⚠️ Cancelado CONSERVA `readyAt`: si se produjo, el filamento se gastó igual, y
 *   eso es justo lo que la comparación de consumo tiene que poder ver.
 */
export function fechasDelEncargo(
  nuevo: OrderStatusDto,
  actuales: FechasDelEncargo,
  ahora: Date,
): FechasDelEncargo {
  switch (nuevo) {
    case 'QUOTED':
    case 'CONFIRMED':
    case 'IN_PRODUCTION':
      return { readyAt: null, deliveredAt: null };
    case 'READY':
      return { readyAt: actuales.readyAt ?? ahora, deliveredAt: null };
    case 'DELIVERED':
      return { readyAt: actuales.readyAt ?? ahora, deliveredAt: actuales.deliveredAt ?? ahora };
    case 'CANCELLED':
      return { readyAt: actuales.readyAt, deliveredAt: null };
    default: {
      const nunca: never = nuevo;
      throw new Error(`Estado de encargo sin decidir para sus fechas: ${String(nunca)}`);
    }
  }
}
