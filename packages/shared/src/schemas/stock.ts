import { z } from 'zod';
// ⚠️ El TIPO de contraparte no se redeclara acá: `PayerKind` es el que usa el
// motor de caja para decidir si lo que alguien puso genera una obligación. Dos
// listas de tipos de contraparte terminan divergiendo el día que se agregue
// una, y la que mueve plata es esa.
import type { PayerKind } from '../calc/cash';

/**
 * Contratos del CONTROL DE FILAMENTO: compras y conteo mensual de rollos.
 * Equivalen a las hojas "Inventario" y "Stock mensual" del Excel.
 */

/** Un color que se sigue comprando, o uno que se decidió no reponer más. */
export const MaterialStatusSchema = z.enum(['ACTIVE', 'DISCONTINUED', 'SOLO_PEDIDO_ESPECIAL']);
export type MaterialStatus = z.infer<typeof MaterialStatusSchema>;

/**
 * Descontinuar o reactivar una ficha (`PATCH /materials/:id/status`). Va aparte
 * del formulario de la ficha a propósito: guardar un precio nunca cambia el estado.
 */
export const MaterialStatusUpdateSchema = z.object({ status: MaterialStatusSchema });
export type MaterialStatusUpdateDto = z.infer<typeof MaterialStatusUpdateSchema>;

/**
 * Cambiar el estado de VARIAS fichas de una vez (`POST /materials/status-batch`):
 * «descontinuar toda la marca». Son ids y no una marca a propósito: el panel ya
 * mostró y confirmó CUÁLES fichas son, y el servidor actúa sobre esas, no sobre
 * una consulta que pudo cambiar entre la confirmación y el clic.
 * El tope evita un lote desmesurado por un cliente roto; no es regla de negocio.
 */
export const MaterialStatusBatchSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
  status: MaterialStatusSchema,
});
export type MaterialStatusBatchDto = z.infer<typeof MaterialStatusBatchSchema>;

/**
 * Corregir una ficha (`PATCH /materials/:id`). Nombre, color, **marca y tipo**.
 *
 * ⚠️ Marca y tipo entraron el 2026-10-09, revirtiendo la decisión del
 * 2026-09-14 de dejarlos como nacieron: sin eso, un rollo cargado como "PLA
 * mate" que resultó ser otra cosa no tenía arreglo. Corregirlos **reagrupa el
 * análisis** por marca y por tipo, que es justamente para lo que sirve.
 *
 * ⚠️ **Los gramos del rollo NO se pueden corregir acá, y es a propósito**: el
 * costo POR GRAMO de todas las compras pasadas de esa ficha se calcula con
 * ellos, así que cambiarlos reescribe el histórico. El precio del rollo
 * tampoco: sale SIEMPRE de la compra. Lo que no está acá se descarta, como en
 * el resto de los schemas.
 */
const textoOpcional = z
  .string()
  .trim()
  .nullable()
  .optional()
  .transform((v) => (v === '' ? null : v));

export const MaterialCorrectionSchema = z.object({
  name: z.string().trim().min(1, 'El nombre es obligatorio').optional(),
  color: textoOpcional,
  brand: textoOpcional,
  type: textoOpcional,
});
export type MaterialCorrectionDto = z.infer<typeof MaterialCorrectionSchema>;

/** Mes del conteo, como `AAAA-MM`. */
export const MonthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'El mes debe ser AAAA-MM (ej. 2026-08)');

const rolls = z.number().int().min(0, 'No puede haber rollos negativos');

/**
 * Las tres casillas que se cuentan a mano al cierre de mes. El TOTAL no está
 * acá a propósito: se deriva con `stockTotal`, para que no pueda contradecir a
 * sus partes.
 */
export const StockCountPartsSchema = z.object({
  /** sellado, sin abrir */
  sealed: rolls.default(0),
  /** abierto y con material */
  inUse: rolls.default(0),
  /** le queda menos de un cuarto */
  running: rolls.default(0),
});
export type StockCountParts = z.infer<typeof StockCountPartsSchema>;

/**
 * El peso de UN rollo empezado en una casilla (`inUse` o `running`). Los cuatro
 * campos existen para poder explicar el número sin depender de una configuración
 * que pudo cambiar: lo que marcó la balanza, el tipo de carrete elegido, el peso
 * de ese carrete CONGELADO y los gramos resultantes. Todo null = sin pesar.
 *
 * ⚠️ Una casilla admite pesar UN rollo (decisión medida: 0 de 57 filas tenían
 * más de uno abierto); si hay más, el resto cuenta como sin pesar.
 * Todavía NO está enganchado a `StockMonthCloseSchema`: el contrato existe
 * antes que el comportamiento, y cerrar el mes se comporta igual que antes.
 */
export const PesoDeCasillaSchema = z.object({
  pesoBalanza: z.number().int().min(0).nullable(),
  carreteTipoId: z.string().min(1).nullable(),
  carretePeso: z.number().int().min(0).nullable(),
  gramos: z.number().int().min(0).nullable(),
});
export type PesoDeCasilla = z.infer<typeof PesoDeCasillaSchema>;

/** Techo de cualquier peso en gramos (balanza o carrete): una tonelada, muy por encima de lo real. */
const PESO_BALANZA_MAXIMO = 1_000_000;

/** Tipo de carrete vacío del catálogo (cuánto pesa el carrete). */
export const TipoDeCarreteSchema = z.object({
  id: z.string(),
  nombre: z.string().trim().min(1, 'El tipo necesita un nombre').max(80, 'El nombre no puede pasar de 80 letras'),
  gramos: z
    .number()
    .int()
    .min(0, 'El peso no puede ser negativo')
    .max(PESO_BALANZA_MAXIMO, 'El peso no puede pasar de 1.000.000 g'),
});
export type TipoDeCarrete = z.infer<typeof TipoDeCarreteSchema>;

/** Alta y edición: lo que ENTRA no lleva `id` (lo pone la base / la ruta). */
export const TipoDeCarreteCreateSchema = TipoDeCarreteSchema.omit({ id: true });
export const TipoDeCarreteUpdateSchema = TipoDeCarreteCreateSchema.partial();
export type TipoDeCarreteCreate = z.infer<typeof TipoDeCarreteCreateSchema>;
export type TipoDeCarreteUpdate = z.infer<typeof TipoDeCarreteUpdateSchema>;

/**
 * Lo que el dueño MIDIÓ de un rollo empezado: la balanza y el tipo de carrete.
 * Es lo único que viaja: el peso del carrete lo copia el SERVIDOR del catálogo
 * al cerrar y los gramos los calcula él (`pesoBalanza − carretePeso`). Si el
 * cliente mandara esos dos, un valor viejo o inventado quedaría congelado.
 * Sin tipo de carrete NO hay peso utilizable: el rollo cuenta como sin pesar.
 */
export const PesoMedidoSchema = z.object({
  // Tope: la columna es Int de 32 bits y un valor enorme sería un 500 que revierte.
  // 1.000.000 g (una tonelada) está muy por encima de cualquier balanza real.
  pesoBalanza: z.number().int().min(0).max(PESO_BALANZA_MAXIMO, 'La balanza no puede marcar más de 1.000.000 g').nullable(),
  carreteTipoId: z.string().min(1).nullable(),
});
export type PesoMedido = z.infer<typeof PesoMedidoSchema>;

/**
 * CERRAR el conteo de un mes: la única forma de escribir conteos. Lo que no
 * viene en `counts` se guarda en 0 (casillas vacías = no hay, como el Excel).
 */
export const StockMonthCloseSchema = z.object({
  month: MonthSchema,
  counts: z
    .array(
      StockCountPartsSchema.extend({
        materialId: z.string().min(1, 'Falta el material'),
        /** Peso del rollo de la casilla `inUse` (uno solo por casilla). */
        inUsePeso: PesoMedidoSchema.nullish(),
        /** Peso del rollo de la casilla `running` (uno solo por casilla). */
        runningPeso: PesoMedidoSchema.nullish(),
      }),
    )
    .max(500, 'Demasiadas fichas en un solo cierre')
    .default([]),
});
export type StockMonthCloseDto = z.infer<typeof StockMonthCloseSchema>;

/** Reabrir un mes cerrado para corregirlo. */
export const StockMonthReopenSchema = z.object({ month: MonthSchema });
export type StockMonthReopenDto = z.infer<typeof StockMonthReopenSchema>;

/** Un rollo pesado que pesa más que un rollo lleno de su ficha. */
export interface PesoSobreElRolloLleno {
  materialId: string;
  nombre: string;
  casilla: 'inUse' | 'running';
  gramos: number;
  /** Gramos de un rollo nuevo de esa ficha (`Material.rollGrams`). */
  gramosDelRollo: number;
}

/** Estado del cierre de un mes (`GET /filament/stock/status`). */
export interface StockMonthStatus {
  /** `AAAA-MM` */
  month: string;
  closed: boolean;
  /** ISO; null si está abierto */
  closedAt: string | null;
  /** ISO de la última reapertura; null si nunca se reabrió */
  reopenedAt: string | null;
  /** hoy, en la zona del negocio, ya es el último día del mes o después */
  canClose: boolean;
  /**
   * ROLLOS abiertos del mes cerrado que valen 0 por no tener un peso utilizable
   * (sin balanza, sin tipo de carrete, balanza por debajo del carrete, o más de
   * un rollo en la casilla). 0 si el mes está abierto: no hay dato final.
   */
  rollosSinPesar: number;
  /**
   * Casillas pesadas cuyos gramos superan el rollo lleno. NO se recortan (hay
   * rollos reales de 1,02 kg: recortar sería inventar): se guardan y se avisan.
   */
  pesosSobreElRolloLleno: PesoSobreElRolloLleno[];
  /** `'AAAA-MM-DD'`: desde qué día se puede cerrar */
  closableFrom: string;
}

/** Una fila del conteo, como la ve la pantalla. */
export interface StockCountRow extends StockCountParts {
  materialId: string;
  name: string;
  type: string | null;
  brand: string | null;
  color: string | null;
  status: MaterialStatus;
  /** rollos totales de esa ficha (derivado) */
  total: number;
  /**
   * El conteo se importó del Excel sin saber la marca del rollo. Se apaga al
   * CERRAR el mes (el cierre escribe `needsBrandCheck: false` en todas las
   * fichas), no al moverlo al material correcto.
   */
  needsBrandCheck: boolean;
  /**
   * true si el mes está CERRADO (lo no marcado vale 0); false si está
   * abierto o reabierto.
   */
  counted: boolean;
  /** La ficha no tiene compras ni conteos: es la única que se puede borrar. */
  canDelete: boolean;
  /**
   * No hay: el mes ANTERIOR cerró sin ella (en 0 o fuera de su conteo), no se
   * compró en este y no tiene rollos anotados. La pantalla la esconde (al cerrar queda en 0, que es la verdad).
   * Con el mes anterior sin cerrar es siempre false: no hay dato final.
   */
  exhausted: boolean;
  /**
   * Cómo cerró la ficha el mes ANTERIOR, de referencia para contar. null si ese
   * mes no está cerrado o la ficha no estaba en su conteo.
   */
  previous: StockCountParts | null;
  /**
   * El tipo de carrete que se eligió para cada casilla el mes ANTERIOR, para
   * ofrecerlo sin volver a preguntar. `null` = ese mes no está cerrado, la ficha
   * no estaba en su conteo, o esa casilla no se pesó.
   *
   * ⚠️ Es la ÚNICA preselección que existe, porque es la única que no inventa
   * nada: lo eligió el dueño. «Con carrete / recarga» de la compra NO sirve (casi
   * siempre es null) y el tipo de carrete no tiene marca con qué emparejarlo.
   */
  carretesPrevios: { inUse: string | null; running: string | null } | null;
  /**
   * Los gramos CONGELADOS de cada casilla abierta el mes ANTERIOR (balanza − carrete),
   * de referencia para el modo rápido. `null` = ese mes no está cerrado o la ficha no
   * estaba en su conteo; `null` en una casilla = no se pesó.
   *
   * ⚠️ Es REFERENCIA, nunca un valor a copiar: un peso es la medición de ese día y
   * arrastrarlo valoraría como medido un rollo ya gastado (decisión 2026-11-30).
   */
  gramosPrevios: { inUse: number | null; running: number | null } | null;
  /**
   * Los pesos ya GUARDADOS de ESTE mes, por casilla, con la forma que el panel
   * necesita para editarlos: lo que marcó la balanza y el tipo de carrete. El
   * peso del carrete y los gramos NO van: los pone el servidor al cerrar.
   *
   * ⚠️ `null` en una casilla = «esa casilla no se pesó» (sin balanza), NO cero.
   * Existe porque reabrir es la única forma de corregir un mes cerrado: sin esto
   * la pantalla mostraba las casillas en blanco y contaba como sin pesar rollos
   * que SÍ estaban pesados. Re-enviar estos mismos valores al cerrar no mueve
   * nada: con balanza y tipo idénticos el servidor conserva el peso congelado.
   */
  pesosGuardados: { inUse: PesoMedido | null; running: PesoMedido | null };
  /**
   * Rollos que ENTRARON en este mes (recepciones de factura y compras cargadas
   * a mano), para ofrecerlos como punto de partida al contar.
   *
   * ⚠️ **`null` cuando no hubo ninguna recepción, NUNCA 0.** "No sé" y "cero"
   * no son lo mismo, y 0 es un conteo válido: con un 0 la pantalla estaría
   * ofreciendo una respuesta en vez de una referencia. Ver
   * `rollosRecibidosPorFicha` en shared, donde está la decisión del dueño de
   * sugerir SOLO lo recibido (y no el cierre anterior más lo recibido).
   */
  received: number | null;
  /**
   * Lo que costó el rollo la ÚLTIMA vez que se compró, para proponerlo como
   * precio al armar el pedido con lo que falta.
   *
   * Es `Material.rollPrice`, que `recalcularPrecioDelRollo` mantiene al día con
   * la última compra por fecha: **no es otra fuente de verdad**, es la misma que
   * usa la calculadora.
   *
   * ⚠️ **null cuando la ficha no tiene NINGUNA compra con rollos.** `rollPrice`
   * es obligatorio en la base, así que una ficha sin compras igual trae un
   * número —el que le tocó al nacer—, y proponerlo sería inventar un precio que
   * nadie pagó. La línea entra en blanco y el formulario lo pide.
   */
  lastRollPrice: number | null;
}

/**
 * LA FACTURA de la que nació una compra, vista por una sola pregunta: ¿queda
 * plata por pagarle al proveedor?
 *
 * ⚠️ **El saldo es de LA FACTURA, no del rollo.** Un rollo que entró por
 * factura **no tiene pagador propio**: lo que se paga es la factura, y una
 * factura puede tener varias líneas. Por eso viaja `lineas`: con más de una, el
 * texto de la pantalla tiene que decir que esos $10 son de la factura entera.
 * **Repartir el saldo entre las líneas sería una convención, no un hecho**, y
 * escrita como si fuera del rollo es una mentira chiquita que después alguien
 * usa para cuadrar algo.
 *
 * ⚠️ **No viaja el nombre del proveedor**, y no es un olvido: el gasto que nace
 * al recibir una línea guarda como proveedor **al de la factura**, así que el
 * `providerName` de la compra ya ES ese nombre. Mandarlo otra vez acá sería el
 * mismo dato por dos caminos, listo para divergir — y la nota se dibuja justo
 * debajo de él, en la misma celda.
 */
export interface FilamentPurchaseInvoice {
  id: string;
  /**
   * Lo que falta pagar de la factura. Sale de **`invoiceTotals(...).saldo`**,
   * la única definición de ese número en el proyecto: nunca negativo (lo pagado
   * de más es `aFavor`, no un saldo al revés) y no se recalcula acá.
   */
  saldo: number;
  /**
   * Lo que cuesta la factura entera (`invoiceTotals(...).total`).
   *
   * ⚠️ Ya NO es el denominador del pie del KPI de Gastos (hasta shared 0.115.0
   * lo era): incluye mercadería que no llegó. Ver `valorRecibido` y `deuda`.
   */
  total: number;
  /**
   * Lo que vale la mercadería que YA llegó (`invoiceTotals(...).valorRecibido`).
   * Es la suma de los gastos de esta factura: cada recepción ES un gasto.
   */
  valorRecibido: number;
  /**
   * Lo recibido y todavía no pagado (`invoiceTotals(...).deuda`): el mismo
   * número que suman Deuda y Caja.
   *
   * ⚠️ **No es `saldo`**, que incluye lo pedido que no llegó. El pie del KPI de
   * Gastos prorratea ESTE: un gasto existe solo cuando la mercadería llegó, así
   * que repartirle un saldo con mercadería pendiente le imputaba deuda de más.
   */
  deuda: number;
  /** Cuántas líneas tiene la factura. Con más de 1, `saldo` NO es de este rollo. */
  lineas: number;
  /**
   * LO YA ABONADO, PARTIDO POR DE DÓNDE SALIÓ LA PLATA.
   *
   * Hasta shared 0.50.0 todo lo abonado se contaba como "de la caja", y el
   * diálogo de Abonar deja elegir otra cosa desde que existe: el día que el
   * dueño abonara una factura de su bolsillo, el pie del KPI iba a decir que
   * esa plata salió del negocio. No es un número que se vea mal — es un número
   * que miente sin avisar.
   *
   * ⚠️ **La caja NO está acá: es el RESIDUO** (`total − bolsillo −
   * saldoAFavor − prestamista`). Un quinto número que tuviera que coincidir
   * con la resta de los otros cuatro es una contradicción esperando el
   * redondeo que la active.
   */
  abonado: AbonadoPorOrigen;
  /**
   * Quiénes abonaron de su bolsillo, sin repetir y en el orden en que
   * aparecieron. Vacío cuando nadie lo hizo.
   */
  bolsillos: string[];
}

/**
 * De dónde salió la plata de los abonos de una factura. Los montos son de la
 * FACTURA entera, no de una línea.
 *
 * ⚠️ **EL ORDEN EN QUE SE CLASIFICA UN ABONO NO SE ELIGE ACÁ: lo fija
 * `cashEntries`** (`calc/cash.ts`), que es quien mueve la caja de verdad.
 * Primero `fromCredit`, después el prestamista, después la contraparte. Un
 * abono tomado del saldo a favor que ADEMÁS tenga contraparte es saldo a
 * favor. Clasificarlo distinto acá haría que Caja y el Dashboard dijeran dos
 * cosas del mismo abono, y nadie lo notaría hasta que la diferencia fuera
 * grande.
 */
export interface AbonadoPorOrigen {
  /** Σ de los abonos NO anulados. Es `invoiceTotals(...).pagado`. */
  total: number;
  /**
   * Lo que puso una persona de su bolsillo (`OWNER` o `PARTNER`). No salió de
   * la caja: el negocio se lo debe a esa persona.
   */
  bolsillo: number;
  /**
   * Lo tomado del **saldo a favor** con ese proveedor. **No mueve plata ahora**:
   * ya salió el día que se pagó de más, y el proveedor la reconoce. Contarla
   * otra vez es la misma doble carga que descuadraba la hoja del Excel.
   */
  saldoAFavor: number;
  /**
   * Lo que puso el **prestamista**. No toca la caja, y tampoco es un aporte que
   * el negocio devuelva por este lado: esa deuda ya vive en el saldo del
   * préstamo, así que sumarla acá sería contarla dos veces.
   */
  prestamista: number;
}

/** Una compra de filamento, con lo que costó de verdad. */
export interface FilamentPurchase {
  id: string;
  date: string;
  materialId: string | null;
  materialName: string | null;
  /** Marca, tipo y color de la ficha: es con lo que se agrupa el análisis. */
  brand: string | null;
  type: string | null;
  color: string | null;
  /** rollos comprados */
  quantity: number;
  /** lo pagado, en USD base (si se pagó en Bs, ya viene convertido) */
  amount: number;
  costPerRoll: number;
  costPerGram: number;
  providerName: string | null;
  note: string | null;
  /**
   * Los ids de quién la vendió y quién la pagó.
   *
   * Van además de los nombres porque la pantalla deja CORREGIR la compra: con
   * solo el nombre, el formulario no puede marcar lo que ya estaba elegido y
   * guardar lo borraría sin avisar.
   */
  providerId: string | null;
  counterpartyId: string | null;
  /**
   * CÓMO SE LLAMA quien la pagó de su bolsillo. `null` = la pagó la caja del
   * negocio (igual que `counterpartyId`).
   *
   * Va además del id porque la pantalla lo DICE ("Lo puso Evanan"): sin el
   * nombre habría que pedir la lista de contrapartes solo para dibujar una
   * línea de texto, y hasta que llegara la fila diría "lo puso alguien".
   */
  counterpartyName: string | null;
  /**
   * QUÉ ES quien la pagó, no quién. `null` = la caja del negocio.
   *
   * ⚠️ No alcanza con saber que la pagó "alguien": lo que puso el
   * **prestamista** no es un aporte que el negocio le devuelva por este lado
   * —esa deuda ya vive en el saldo del préstamo— y contarlo junto al bolsillo
   * del dueño sería contarla dos veces. Es la misma distinción que hace
   * `generaObligacion` en `calc/cash.ts`.
   */
  counterpartyKind: PayerKind | null;
  /** tasa y moneda si el pago fue en bolívares */
  rate: number | null;
  currencyCode: string | null;
  /**
   * RECARGA (sin carrete) o rollo CON CARRETE.
   *
   * ⚠️ **`null` NO es "con carrete": es "no se registró".** Toda compra
   * anterior al 2026-10-20 vale `null`, y teñirlas de `false` sería afirmar
   * algo que nadie decidió — la misma trampa del `DEFAULT 'BUSINESS'` de
   * `paidBy`, que dejó 71 gastos diciendo que los pagó el negocio.
   *
   * Explica diferencias de precio que si no parecen inexplicables: el mismo
   * color puede costar distinto según venga con carrete o sin él.
   */
  isRefill: boolean | null;
  /**
   * La FACTURA de la que nació, o `null` si se cargó a mano.
   *
   * ⚠️ Con esto distinto de `null` la compra **no se corrige ni se borra desde
   * acá**: su monto y su cantidad son el espejo de la línea recibida, así que
   * tocarla dejaría a la factura mintiendo y la API la rechaza con un 400. Va
   * en el contrato y no como tipo del front porque es la pantalla la que tiene
   * que dejar de ofrecer lo que sabe que va a fallar.
   *
   * ⚠️ **Reemplazó al booleano `fromInvoice` (2026-10-11, shared 0.49.0)** en
   * vez de sumarse a su lado: "esta compra vino de una factura" tiene que
   * tener **una sola** definición en el objeto, o el día que una de las dos se
   * calcule distinto la pantalla ofrecería un lápiz que solo sabe fallar.
   */
  invoice: FilamentPurchaseInvoice | null;
}
