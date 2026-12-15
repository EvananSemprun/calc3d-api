import { Injectable } from '@nestjs/common';
import {
  D,
  businessDateKey,
  consumoPorMes,
  monthKey,
  promedioPorFicha,
  toMoney,
  valorDelInventario,
  type FichaValorizable,
  type FilaDeConsumoPorMes,
  type MesDeInventario,
  type RolloDelMes,
} from '@calc3d/shared';
import { PrismaService } from '../prisma/prisma.service';
import { finDelMes } from './fechas-de-mes';

/** Opciones de lectura. `ahora` y `excluirMes` existen para poder probar y para el aviso de reabrir. */
export interface OpcionesDeConsumo {
  /** «Ahora», para decidir cuál es el mes abierto. Entra como parámetro: un test contra el reloj falla solo algún día. */
  ahora?: Date;
  /** Trata ese mes como si NO estuviera cerrado (lo que pasa al reabrirlo). */
  excluirMes?: string;
}

/** Un mes cuyo consumo dio NEGATIVO: casi seguro un error de conteo, no un hecho. */
export interface MesConConsumoNegativo {
  mes: string;
  /** El consumo calculado (negativo). */
  consumo: number;
}

export interface ConsumoEnRango {
  consumo: number;
  filamentoEnEstante: number;
  mesesConConsumoNegativo: MesConConsumoNegativo[];
}

/** Lo mismo que `ConsumoEnRango` más lo que hace falta para DECIR qué se contó y qué no. */
export interface DetalleDeConsumoEnRango extends ConsumoEnRango {
  /** Los meses cerrados que caen ENTEROS dentro del rango: los únicos cuyo consumo se conoce. */
  mesesCompletos: string[];
  /** Los meses del rango (AAAA-MM) cuyo filamento NO entró en el número. Vacío = el rango está entero cubierto. */
  mesesSinContar: string[];
  /** Lo comprado en esos meses (dentro del rango). Es parte de `filamentoEnEstante`. */
  compradoSinContar: number;
  /** El último mes con conteo cerrado, de toda la historia. `null` = ninguno. */
  ultimoCierre: string | null;
  /** Suma de los ajustes de los meses contados: valor de rollos que recién se pesaron, no plata nueva. */
  ajustePorMedicion: number;
}

interface CompraDeFilamento {
  materialId: string;
  amount: number;
  quantity: number | null;
  date: Date;
}

interface ConteoDeMes {
  materialId: string;
  sealed: number;
  inUse: number;
  running: number;
  inUseGramos: number | null;
  runningGramos: number | null;
  inUseGramosEstimados?: number | null;
  runningGramosEstimados?: number | null;
}

/**
 * EL FILAMENTO COMO INVENTARIO: cuánto se consumió y cuánto hay en el estante.
 *
 * Hasta acá cada rollo se restaba del resultado del negocio el día que se
 * compraba, aunque siguiera en el estante. Esta clase une lo que ya existe —los
 * conteos cerrados, el peso congelado de los rollos empezados y el promedio
 * ponderado de las compras— y deja que `shared` (`consumoPorMes`) haga la cuenta.
 *
 * ⚠️ Es una LECTURA: no escribe nada y ninguna fila de `Expense` se reclasifica.
 * Por eso Caja y Deuda no se mueven: ellas leen el ledger, no esto.
 *
 * ⚠️ **Compra de filamento = `Expense` con `materialId` y `isInvestment: false`.**
 * Incluye las que nacieron de una factura. Es la misma pregunta para el consumo
 * y para lo que `PrintersService.recovery` le resta a los gastos: con dos
 * filtros distintos, restarle al gasto lo que el consumo no vio fabricaría
 * ganancia.
 */
@Injectable()
export class ConsumoService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Los meses con conteo CERRADO, ya valuados, más —al final— el tramo abierto.
   *
   * - Un mes cerrado trae las compras desde el cierre anterior (no solo las de su
   *   calendario): si un mes no se contó, sus compras igual tienen que entrar en
   *   algún consumo, o la cuenta perdería plata en silencio.
   * - El tramo abierto (lo posterior al último cierre) **no estima nada**: lo
   *   comprado queda en el estante. Se arma con el inventario del último cierre
   *   MÁS esas compras y los mismos rollos abiertos, así que su consumo da 0 y su
   *   ajuste también. Sin cierres, todo lo comprado es estante.
   */
  async mesesDeInventario(organizationId: string, opciones: OpcionesDeConsumo = {}): Promise<MesDeInventario[]> {
    const ahora = opciones.ahora ?? new Date();
    const [cierres, compras, materiales] = await Promise.all([
      this.prisma.stockMonth.findMany({
        where: { organizationId, closedAt: { not: null } },
        orderBy: { month: 'asc' },
      }),
      this.comprasDeFilamento(organizationId),
      this.prisma.material.findMany({ where: { organizationId }, select: { id: true, rollGrams: true } }),
    ]);

    const cerrados = cierres.map((c) => monthKey(c.month)).filter((m) => m !== opciones.excluirMes);
    const conteos = cerrados.length
      ? ((await this.prisma.stockCount.findMany({
          where: { organizationId, month: { in: cerrados.map((m) => new Date(`${m}-01T00:00:00Z`)) } },
        })) as unknown as (ConteoDeMes & { month: Date })[])
      : [];
    const gramosDelRollo = new Map(materiales.map((m) => [m.id, Number(m.rollGrams)]));

    const meses: MesDeInventario[] = [];
    let desde: Date | null = null; // fin del cierre anterior
    for (const mes of cerrados) {
      const hasta = finDelMes(mes);
      const delMes = conteos.filter((c) => monthKey(c.month) === mes);
      const { sellados, abiertos } = this.valuarConteo(delMes, compras, hasta, gramosDelRollo);
      meses.push({ mes, compras: sumaDeCompras(compras, desde, hasta), sellados, abiertos });
      desde = hasta;
    }

    // El tramo abierto: lo que se compró después del último cierre.
    const hoy = businessDateKey(ahora).slice(0, 7);
    const ultimo = meses[meses.length - 1];
    const mesAbierto = ultimo ? mayor(hoy, monthKey(finDelMes(ultimo.mes))) : hoy;
    const comprasAbiertas = sumaDeCompras(compras, desde, null);
    meses.push({
      mes: mesAbierto,
      compras: comprasAbiertas,
      sellados: toMoney(D(ultimo?.sellados ?? 0).plus(comprasAbiertas)),
      abiertos: ultimo?.abiertos ?? [],
    });
    return meses;
  }

  /**
   * LA TABLA MES A MES de Filamento → Análisis: compras, inventario, consumo y
   * ajuste de cada mes, de TODA la historia.
   *
   * ⚠️ Es la misma `mesesDeInventario` + `consumoPorMes` que alimentan al
   * Dashboard y a la reposición de equipos: la tabla no calcula nada propio, así
   * que sus números son los que el resultado ya usa. El tramo abierto (el último)
   * sale con `consumo` y `ajuste` en `null`: ese tramo no estima nada.
   */
  async tablaPorMes(organizationId: string, opciones: OpcionesDeConsumo = {}): Promise<FilaDeConsumoPorMes[]> {
    const meses = await this.mesesDeInventario(organizationId, opciones);
    const abierto = meses[meses.length - 1].mes;
    return consumoPorMes(meses).map((c) => {
      const esAbierto = c.mes === abierto;
      return {
        mes: c.mes,
        abierto: esAbierto,
        compras: c.compras,
        inventarioFinal: c.inventarioFinal,
        consumo: esAbierto ? null : c.consumo,
        ajuste: esAbierto ? null : c.ajuste,
        rollosConCreditoNuevo: esAbierto ? 0 : c.rollosConCreditoNuevo,
        rollosConCreditoLiberado: esAbierto ? 0 : c.rollosConCreditoLiberado,
      };
    });
  }

  /**
   * Lo que hay HOY en el estante: el último cierre más lo comprado después.
   * Es el inventario final del último tramo, abierto o no.
   */
  async inventarioActual(organizationId: string, opciones: OpcionesDeConsumo = {}): Promise<number> {
    const meses = await this.mesesDeInventario(organizationId, opciones);
    return consumoPorMes(meses).at(-1)?.inventarioFinal ?? 0;
  }

  /**
   * El consumo que hay que restar en un rango: SOLO los meses cerrados que caen
   * ENTEROS adentro (sin prorratear: prorratear es estimar). `null` en un
   * extremo = sin límite.
   *
   * `filamentoEnEstante` = lo comprado en el rango menos ese consumo: es la
   * parte de los gastos que todavía no se gastó. Con el rango entero es
   * `inventario de hoy − Σ ajustes`, y por eso la ganancia sube EXACTAMENTE el
   * inventario solo cuando no hubo ajustes.
   */
  async consumoEnRango(
    organizationId: string,
    desde: Date | null,
    hasta: Date | null,
    opciones: OpcionesDeConsumo = {},
  ): Promise<ConsumoEnRango> {
    const { consumo, filamentoEnEstante, mesesConConsumoNegativo } = await this.detalleDeRango(
      organizationId,
      desde,
      hasta,
      opciones,
    );
    return { consumo, filamentoEnEstante, mesesConConsumoNegativo };
  }

  /**
   * `consumoEnRango` con el detalle de qué se contó y qué no. Es LA misma cuenta
   * (una sola): `consumoEnRango` la llama y recorta el resultado, así que el
   * Dashboard y la reposición de equipos no pueden divergir.
   */
  async detalleDeRango(
    organizationId: string,
    desde: Date | null,
    hasta: Date | null,
    opciones: OpcionesDeConsumo = {},
  ): Promise<DetalleDeConsumoEnRango> {
    const [meses, compras] = await Promise.all([
      this.mesesDeInventario(organizationId, opciones),
      this.comprasDeFilamento(organizationId),
    ]);
    // El tramo abierto (el último) nunca cuenta: no hay cierre del que deducir nada.
    const abierto = meses[meses.length - 1].mes;
    const adentro = consumoPorMes(meses).filter((c) => c.mes !== abierto && estaEntero(c.mes, desde, hasta));
    const consumo = adentro.reduce((s, c) => s.plus(c.consumo), D(0));
    // ⚠️ Dos convenciones de borde conviven, y las dos son a propósito:
    // `sumaDeCompras` (por cierre) usa `< hasta` porque `hasta` es el día 1 del mes
    // SIGUIENTE, un límite EXCLUSIVO; acá `hasta` es el último día que el
    // llamador quiere ver, INCLUSIVO. Unificarlas corre una compra de día 1 de
    // un mes al anterior.
    const enElRango = compras.filter(
      (c) => (desde === null || c.date >= desde) && (hasta === null || c.date <= hasta),
    );
    const comprado = enElRango.reduce((s, c) => s.plus(c.amount), D(0));
    const completos = adentro.map((c) => c.mes);
    const sinContar = mesesSinContar(meses.map((m) => m.mes), completos, compras, desde, hasta);
    const compradoSinContar = enElRango
      .filter((c) => sinContar.includes(monthKey(c.date)))
      .reduce((s, c) => s.plus(c.amount), D(0));
    return {
      consumo: toMoney(consumo),
      filamentoEnEstante: toMoney(comprado.minus(consumo)),
      mesesCompletos: completos,
      mesesSinContar: sinContar,
      compradoSinContar: toMoney(compradoSinContar),
      // El penúltimo tramo: el último de la cadena siempre es el abierto.
      ultimoCierre: meses.at(-2)?.mes ?? null,
      ajustePorMedicion: toMoney(adentro.reduce((s, c) => s.plus(c.ajuste), D(0))),
      // ⚠️ ALARMA, no tope. Un consumo negativo no existe: es un conteo mal
      // tipeado (un dígito de más en los sellados) que de otro modo FABRICARÍA
      // ganancia sin avisar. Recortarlo a 0 daría el dato malo por bueno y lo
      // esconde; se publica el mes y por cuánto para que la pantalla lo diga.
      //
      // ⚠️ **LA ALARMA AVISA POR LO QUE EL AJUSTE NO EXPLICA** (2026-11-16). Con
      // `consumo < 0` a secas acusaba al dueño de un error que no cometió, en el
      // caso MÁS FRECUENTE que hay: un rollo **migra de `inUse` a `running`**
      // cuando se vacía (el esquema define `running` como «menos de un cuarto»),
      // y como la clave del crédito es ficha+casilla, al migrar el crédito se
      // libera de golpe aunque el rollo siga ahí. Medido: sin pesar → pesado $5 →
      // pasa a `running` con $2 da consumo **−2** con ajuste **−5**, cuando lo
      // real fueron **+3** — y la pantalla pintaba el cartel ROJO que dice «casi
      // seguro es un error de tipeo y el resultado queda inflado».
      // Peor: había incentivo perverso, porque NO pesar el rollo en `running`
      // apagaba la alarma.
      //
      // `min(ajuste, 0)` descuenta SOLO la parte del ajuste que BAJA el consumo
      // (el crédito liberado) y pregunta si aun así queda negativo:
      //   - migración: `−2 − (−5) = +3` → no suena ✔
      //   - conteo mal tipeado (consumo −350, ajuste 0) → suena ✔
      //   - peso que SUBE sin que baje lo sellado (−2, ajuste 0) → suena ✔
      // Un ajuste POSITIVO no se descuenta: ahí el inventario reapareció por una
      // medición, y si el consumo igual quedó negativo el dato no cierra.
      mesesConConsumoNegativo: adentro
        .filter((c) => c.consumo < 0 && c.consumo - Math.min(c.ajuste, 0) < 0)
        .map((c) => ({ mes: c.mes, consumo: c.consumo })),
    };
  }

  /** Las compras de filamento: TODAS, de toda la historia. */
  private async comprasDeFilamento(organizationId: string): Promise<CompraDeFilamento[]> {
    const filas = await this.prisma.expense.findMany({
      where: { organizationId, materialId: { not: null }, isInvestment: false },
      select: { materialId: true, amount: true, quantity: true, date: true },
    });
    return filas.flatMap((c) =>
      c.materialId
        ? [{ materialId: c.materialId, amount: Number(c.amount ?? 0), quantity: c.quantity ?? null, date: c.date }]
        : [],
    );
  }

  /**
   * Valúa el conteo de UN mes con el MISMO motor que la tarjeta de Stock
   * (`valorDelInventario`), usando los gramos CONGELADOS del cierre y el promedio
   * ponderado de las compras hasta el fin de ese mes.
   */
  private valuarConteo(
    filas: ConteoDeMes[],
    compras: CompraDeFilamento[],
    hasta: Date,
    gramosDelRollo: Map<string, number>,
  ): { sellados: number; abiertos: RolloDelMes[] } {
    const promedios = promedioPorFicha(compras, hasta);
    const ficha = (c: ConteoDeMes, resto: Partial<FichaValorizable>): FichaValorizable => ({
      materialId: c.materialId,
      sealed: 0,
      abiertosSinPesar: 0,
      pesados: [],
      promedioDelRollo: promedios.get(c.materialId) ?? null,
      gramosDelRollo: gramosDelRollo.get(c.materialId) ?? 0,
      ...resto,
    });

    // Los sellados se valúan juntos: sumar y redondear UNA vez, como la tarjeta.
    const sellados = valorDelInventario(filas.map((c) => ficha(c, { sealed: c.sealed }))).total;

    const abiertos: RolloDelMes[] = [];
    for (const c of filas) {
      const casillas = [
        { clave: `${c.materialId}:inUse`, rollos: c.inUse, gramos: c.inUseGramos, estimados: c.inUseGramosEstimados ?? null },
        {
          clave: `${c.materialId}:running`,
          rollos: c.running,
          gramos: c.runningGramos,
          estimados: c.runningGramosEstimados ?? null,
        },
      ];
      for (const x of casillas) {
        // ⚠️ SON TRES ESTADOS Y LOS TRES SE EMITEN, cada uno con su `presente`.
        // Fundir «la casilla no tiene rollos» con «hay rollo y nadie lo pesó» —que
        // es lo que se hizo el 15/11— borra la diferencia de la que depende el
        // crédito del ajuste: un rollo abierto desde un sellado y pesado en el acto
        // se leía como «valor que apareció de la nada» y costaba un gasto fantasma
        // de casi un rollo entero, cada vez (ver la cabecera de `consumoPorMes`).
        //
        // La casilla VACÍA se emite igual, con `presente: false`, siempre que la
        // ficha tenga fila de conteo este mes: así la clave sigue en la cadena y su
        // crédito se libera en vez de quedar colgado.
        if (x.rollos <= 0) {
          abiertos.push({ clave: x.clave, valor: 0, presente: false, pesado: false });
          continue;
        }
        // Fase 2: los gramos ESTIMADOS congelados de los rollos sin peso de la casilla.
        // Suman al valor también en una casilla con un rollo pesado y otro no.
        const estimados = x.estimados !== null && x.estimados > 0 ? x.estimados : 0;
        // Hay rollo y nadie lo pesó. Sin estimado (cierre viejo) vale 0, pero está
        // PRESENTE, y por eso su valor perdido puede generar crédito cuando se lo valúe.
        if (x.gramos === null || x.gramos === undefined) {
          const v = valorDelInventario([ficha(c, { abiertosSinPesar: x.rollos, gramosEstimados: estimados })]);
          abiertos.push({
            clave: x.clave,
            valor: v.total,
            presente: true,
            pesado: false,
            // Estimada solo si el estimado se pudo valuar (con precio y rollo > 0 g): si
            // no, es «sin valor» y el consumo la lee como un cierre viejo. La clave va
            // solo cuando es verdadera: un cierre viejo emite exactamente lo de antes.
            ...(v.abiertosEstimados > 0
              ? { estimado: true, gramosPorRolloEstimado: Math.round(estimados / x.rollos) }
              : {}),
          });
          continue;
        }
        // Los gramos ya son el neto congelado: el «carrete» que se descuenta es 0.
        const v = valorDelInventario([
          ficha(c, {
            abiertosSinPesar: x.rollos - 1,
            gramosEstimados: estimados,
            pesados: [{ pesoEnBalanza: x.gramos, pesoDelCarrete: 0 }],
          }),
        ]);
        const pesadoUtil = valorDelInventario([ficha(c, { pesados: [{ pesoEnBalanza: x.gramos, pesoDelCarrete: 0 }] })]);
        const pesado = pesadoUtil.rollosSinPesar === 0 && pesadoUtil.sinPrecio === 0;
        abiertos.push({
          clave: x.clave,
          valor: v.total,
          presente: true,
          pesado,
          ...(!pesado && v.abiertosEstimados > 0
            ? { estimado: true, gramosPorRolloEstimado: Math.round(estimados / Math.max(1, x.rollos - 1)) }
            : {}),
        });
      }
    }
    return { sellados, abiertos };
  }
}

/** Suma de compras con `desde <= fecha < hasta` (`null` = sin ese límite). */
function sumaDeCompras(compras: CompraDeFilamento[], desde: Date | null, hasta: Date | null): number {
  return toMoney(
    compras
      .filter((c) => (desde === null || c.date >= desde) && (hasta === null || c.date < hasta))
      .reduce((s, c) => s.plus(c.amount), D(0)),
  );
}

/**
 * Los meses del rango cuyo filamento NO se cuenta Y que tienen algo que contar.
 *
 * Un mes calendario del rango está cubierto si el cierre que lo CONSUME
 * —el primer mes de la cadena que no sea anterior— cae entero dentro del rango:
 * un mes sin conteo (septiembre sin cerrar) lo absorbe el cierre siguiente.
 * Sin ese cierre adentro, o sin cierre posterior (el tramo abierto), no hay
 * consumo que deducir y las compras de ese mes quedan en el estante.
 *
 * ⚠️ **SE ENCIENDE POR LO QUE QUEDÓ AFUERA, NO POR EL CALENDARIO**: un mes sin
 * cubrir pero SIN compras en el rango no deja nada fuera del número, así que no
 * se lista. Avisar de la nada enseña a ignorar el aviso; y no avisar de una
 * compra que se salió del número es el silencio que esta fase persigue. Con
 * esto `tramosSueltos` y la redacción de la nota salen del MISMO dato.
 *
 * Los extremos `null` se recortan a la cadena por la derecha (lo posterior al
 * tramo abierto no existe todavía). Por la izquierda NO: antes del primer
 * cierre puede haber compras que ningún mes consume, y recortarlas las hacía
 * desaparecer del número sin decirlo. El recorrido es numérico (`mesesEntre`),
 * no de texto: ver ahí.
 */
function mesesSinContar(
  cadena: string[],
  completos: string[],
  compras: CompraDeFilamento[],
  desde: Date | null,
  hasta: Date | null,
): string[] {
  if (cadena.length === 0) return [];
  const clave = (d: Date) => `${String(d.getUTCFullYear()).padStart(4, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  const ultimo = cadena[cadena.length - 1];
  const inicio = desde ? clave(desde) : cadena[0];
  // ⚠️ ESTE RECORTE YA NO ES LA PROTECCIÓN: solo ahorra trabajo. Lo que cierra
  // el cuelgue es `mesesEntre`, que recorre con ENTEROS y no puede ciclar.
  // Comprobado sacándolo: los 15 tests de `resultado-de-operacion` siguen en
  // verde, porque de los meses sin compras no se dice nada igual. Se queda
  // porque sin él un `?to=9999-12-31` recorre ~95.000 meses y arma otras tantas
  // cadenas para tirarlas — barato por consulta, caro si alguien insiste.
  // **No lo leas como una guarda de correctitud**: borrarlo no rompe ningún
  // número, y por eso ningún test lo sostiene.
  const fin = menor(hasta ? clave(hasta) : ultimo, ultimo);
  const compradoEnElMes = new Map<string, number>();
  for (const c of compras) {
    if ((desde !== null && c.date < desde) || (hasta !== null && c.date > hasta)) continue;
    const m = clave(c.date);
    compradoEnElMes.set(m, (compradoEnElMes.get(m) ?? 0) + c.amount);
  }
  return mesesEntre(inicio, fin).filter((m) => {
    const dueno = cadena.find((c) => c >= m);
    const sinCubrir = !dueno || !completos.includes(dueno);
    return sinCubrir && (compradoEnElMes.get(m) ?? 0) !== 0;
  });
}

/**
 * Los meses `AAAA-MM` de `inicio` a `fin`, ambos inclusive.
 *
 * ⚠️ Aritmética con enteros, NO con el texto: el paso anterior daba por hecho un
 * año de cuatro dígitos (`slice(0, 4)`), así que de `'9999-12'` pasaba a
 * `'10000-01'` y de ahí RETROCEDÍA a `'1000-01'`: el recorrido ciclaba y
 * `?to=9999-12-31` colgaba la API entera. Acá no hay forma de retroceder.
 */
export function mesesEntre(inicio: string, fin: string): string[] {
  const indice = (m: string) => {
    const [a, mes] = m.split('-').map(Number);
    return a * 12 + (mes - 1);
  };
  const meses: string[] = [];
  for (let i = indice(inicio); i <= indice(fin); i++) {
    meses.push(`${String(Math.floor(i / 12)).padStart(4, '0')}-${String((i % 12) + 1).padStart(2, '0')}`);
  }
  return meses;
}

const mayor = (a: string, b: string) => (a > b ? a : b);
const menor = (a: string, b: string) => (a < b ? a : b);

/** ¿El mes cae ENTERO dentro de [desde, hasta]? El último día se compara contra `hasta` (inclusivo). */
function estaEntero(mes: string, desde: Date | null, hasta: Date | null): boolean {
  const inicio = new Date(`${mes}-01T00:00:00Z`);
  const ultimoDia = new Date(finDelMes(mes).getTime() - 24 * 60 * 60 * 1000);
  return (desde === null || inicio >= desde) && (hasta === null || ultimoDia <= hasta);
}
