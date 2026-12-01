// FICHAS QUE YA NO SE USAN (2026-11-30, conteo rápido fase 1).
//
// Al cerrar noviembre «Hay que reponer» marcaba 34 colores y la mayoría eran fichas
// viejas que el dueño ya no compra. Esta función propone cuáles descontinuar; la
// decisión sigue siendo suya (la pantalla las ofrece con casillas).
//
// Criterio: ficha ACTIVE, CERO rollos en el mes que se cierra y NINGUNA compra en
// ese mes ni en los dos anteriores. Una ficha creada dentro de esa ventana tampoco
// se sugiere: no tuvo tiempo de usarse.
import type { MaterialStatus } from '../schemas/stock';
import { entraEnReposicion } from './estado-de-ficha';
import { monthKey, monthStart, previousMonth } from './stock';

export interface FichaParaSinUso {
  id: string;
  status: MaterialStatus;
  /** Día en que se creó la ficha, `'AAAA-MM-DD'` en la zona del negocio. */
  creadaEl: string;
}

export interface CompraParaSinUso {
  materialId: string;
  /** Fecha de negocio de la compra, `'AAAA-MM-DD'`. */
  date: string;
}

/**
 * Ids de las fichas que conviene descontinuar al cerrar `mes` (`'AAAA-MM'`).
 * La ventana empieza el día 1 de hace dos meses, inclusive (cerrando noviembre:
 * desde el 1 de septiembre). Las fechas se comparan como texto `AAAA-MM-DD`.
 */
export function fichasSinUso(
  mes: string,
  fichas: FichaParaSinUso[],
  rollosPorFicha: Record<string, number>,
  compras: CompraParaSinUso[],
): string[] {
  const desde = `${monthKey(monthStart(previousMonth(previousMonth(mes))))}-01`;
  const compradas = new Set(compras.filter((c) => c.date >= desde).map((c) => c.materialId));
  return fichas
    .filter(
      (f) =>
        // Las que entran en la reposición, que son las que la inflan: «solo pedido
        // especial» ya está fuera a propósito y una descontinuada no hay que sugerirla.
        entraEnReposicion(f.status) &&
        (rollosPorFicha[f.id] ?? 0) === 0 &&
        !compradas.has(f.id) &&
        f.creadaEl < desde,
    )
    .map((f) => f.id);
}
