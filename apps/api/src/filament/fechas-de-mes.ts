import { monthStart } from '@calc3d/shared';

/** Día 1 del mes SIGUIENTE a `month`: el límite EXCLUSIVO de "hasta el cierre del mes". */
export function finDelMes(month: string): Date {
  const desde = monthStart(month);
  return new Date(Date.UTC(desde.getUTCFullYear(), desde.getUTCMonth() + 1, 1));
}
