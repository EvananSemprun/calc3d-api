import { businessDateKey } from './stock';

/**
 * CLIENTES NUEVOS: un cliente es nuevo en el mes en que LLEGÓ, o sea el de su
 * primera actividad —su primer encargo CREADO o su primera venta de
 * mostrador—, no el de su primera entrega (decisión del dueño, 2026-12-08).
 *
 * Por qué: contando por entrega, diciembre de 2026 marcaba 8 clientes nuevos
 * cuando llegaron 5. Los encargos #46, #60 y #62 se tomaron en noviembre y
 * contaban en diciembre solo porque se entregaban en diciembre. ⚠️ Las VENTAS
 * de la meta siguen contando por entrega: esto cambia solo el conteo de
 * clientes nuevos.
 *
 * Dos clases de fecha, como en todo el proyecto:
 *  - `createdAt` es un INSTANTE: su día sale en hora de Venezuela
 *    (`businessDateKey`). Con `toISOString` un encargo tomado el 30/11 a las
 *    20:28 caería en diciembre.
 *  - `deliveryDate` y `Sale.date` son DÍAS de negocio guardados a medianoche
 *    UTC: se leen con `toISOString().slice(0, 10)`.
 *
 * ⚠️ El día de un encargo es el MENOR entre su creación y su entrega. Un
 * encargo no se entrega antes de existir, así que si la entrega es anterior el
 * registro se cargó después de los hechos: los encargos importados del Excel
 * se crearon el 07/09 con entregas de febrero a agosto, y por creación todos
 * esos clientes serían "nuevos" en septiembre.
 */
export interface ActividadDeCliente {
  clientId: string;
  name: string;
  orders: { code: number; createdAt: Date; deliveryDate: Date | null }[];
  sales: { date: Date }[];
}

export interface ClienteNuevo {
  clientId: string;
  name: string;
  /** El día en que llegó, `AAAA-MM-DD`. */
  day: string;
  /** El número del encargo con el que llegó; `null` si llegó con una venta de mostrador. */
  orderCode: number | null;
}

const diaGuardado = (d: Date) => d.toISOString().slice(0, 10);

interface Actividad {
  day: string;
  /** Para desempatar dentro del mismo día: el instante real, o la medianoche de la venta. */
  instante: number;
  orderCode: number | null;
}

function actividades(c: ActividadDeCliente): Actividad[] {
  const deEncargos = c.orders.map((o) => {
    const creado = businessDateKey(o.createdAt);
    const entregado = o.deliveryDate ? diaGuardado(o.deliveryDate) : null;
    const day = entregado && entregado < creado ? entregado : creado;
    return { day, instante: o.createdAt.getTime(), orderCode: o.code };
  });
  // Una venta y un encargo del mismo día: gana el encargo, que tiene número que mostrar.
  const deVentas = c.sales.map((s) => ({ day: diaGuardado(s.date), instante: Infinity, orderCode: null }));
  return [...deEncargos, ...deVentas];
}

const antes = (a: Actividad, b: Actividad) =>
  a.day !== b.day ? a.day < b.day : a.instante < b.instante;

function primeraActividad(c: ActividadDeCliente): Actividad | null {
  return actividades(c).reduce<Actividad | null>((min, a) => (min && !antes(a, min) ? min : a), null);
}

const comoNuevo = (c: ActividadDeCliente, a: Actividad): ClienteNuevo => ({
  clientId: c.clientId,
  name: c.name,
  day: a.day,
  orderCode: a.orderCode,
});

/** El día en que llegó el cliente y con qué; `null` si nunca tuvo actividad. */
export function llegadaDeCliente(c: ActividadDeCliente): ClienteNuevo | null {
  const primera = primeraActividad(c);
  return primera ? comoNuevo(c, primera) : null;
}

/** Los clientes que llegaron en el mes `AAAA-MM`, en el orden en que llegaron. */
export function clientesNuevosDelMes(clientes: ActividadDeCliente[], mes: string): ClienteNuevo[] {
  return clientes
    .map((c) => ({ c, primera: primeraActividad(c) }))
    .filter((x): x is { c: ActividadDeCliente; primera: Actividad } => x.primera?.day.slice(0, 7) === mes)
    .sort((a, b) => (antes(a.primera, b.primera) ? -1 : antes(b.primera, a.primera) ? 1 : 0))
    .map((x) => comoNuevo(x.c, x.primera));
}
