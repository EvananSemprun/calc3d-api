import Decimal from 'decimal.js';
import { D, sum, toMoney } from './money';

/**
 * CUÁNTO FILAMENTO SE CONSUMIÓ CADA MES.
 *
 * No se mide: se deduce. El consumo de un mes es lo que tenías al cerrar el
 * anterior, más lo que compraste, menos lo que te queda al cerrar este.
 *
 * El problema es que un rollo empezado vale lo que pesa en la balanza, y si
 * nadie lo pesó vale 0 (ver `valorDelInventario`). O sea que la regla **ya dio
 * ese rollo por consumido entero** el mes que apareció sin pesar. Cuando más
 * tarde se pesa, su valor reaparece en el inventario: sin corregir nada, el
 * consumo de ese mes saldría NEGATIVO y encendería la alarma de «conteo mal
 * tipeado» por algo que no es un error.
 *
 * ## El ajuste es un CRÉDITO PENDIENTE, no una comparación mes contra mes
 *
 * Esa es la idea entera, y es lo que dos arreglos anteriores no tuvieron:
 *
 * > El ajuste es un **crédito pendiente** que nace cuando la regla «un rollo
 * > sin pesar vale 0» ya dio ese rollo por consumido entero, y se **libera a
 * > medida que el rollo se gasta de verdad**. Un rollo que **nunca pasó por sin
 * > pesar** —se abrió de un sellado y se pesó al toque— **no genera crédito**,
 * > porque su valor nunca se dio por perdido.
 *
 * Por eso cada casilla arrastra su crédito de mes en mes (`Map<clave, credito>`)
 * y el ajuste del mes es la SUMA DE LOS CAMBIOS de esos créditos. El crédito
 * solo BAJA mientras el rollo sigue pesado (`min(credito, valor)`), así que se
 * va liberando con el peso y queda en 0 cuando el rollo se termina: ahí el
 * acumulado cierra exacto.
 *
 * ⚠️ **Son TRES estados por casilla, no dos** (`presente` × `pesado`):
 * *no hay rollo* · *hay rollo y nadie lo pesó* · *hay rollo pesado*. Con dos
 * estados —leyendo la casilla vacía como «un rollo sin pesar»— cualquier regla
 * que arregle un extremo rompe el otro: un rollo abierto desde un sellado y
 * pesado en el acto se leía como «valor que aparece de la nada» y costaba un
 * gasto fantasma de un rollo entero, cada vez (medido: −$6 por ciclo, y se
 * acumulaba). Si alguien vuelve a fundir los dos estados, vuelve ese defecto.
 *
 * ⚠️ **Lo que NO sirve y se descarta a propósito: quitar el ajuste.** Sería
 * internamente consistente, pero la primera medición de cada rollo daría
 * consumo negativo y encendería `mesesConConsumoNegativo` en un caso que no es
 * un error. El ajuste existe por eso; el problema siempre fue CÓMO se libera.
 */

/** Un rollo abierto identificado por ficha + casilla: `${materialId}:inUse` o `:running`. */
export interface RolloDelMes {
  clave: string;
  valor: number;
  /**
   * ¿Hay un rollo en esa casilla este mes? `false` = la casilla está VACÍA
   * (en la API, `x.rollos > 0`).
   *
   * ⚠️ No es lo mismo que `pesado: false`, y confundirlos es el defecto que esta
   * versión vino a cerrar: una casilla vacía no tiene valor que se haya dado por
   * perdido, así que no puede generar crédito; un rollo presente y sin pesar sí.
   */
  presente: boolean;
  pesado: boolean;
  /**
   * Fase 2 (2026-12-01): el rollo NO está pesado pero tiene gramos ESTIMADOS
   * congelados en el cierre, así que vale algo. Ausente o `false` = cierre viejo
   * (sin pesar vale 0), y el cálculo es exactamente el de antes.
   */
  estimado?: boolean;
  /**
   * Gramos estimados POR ROLLO sin pesar (lo congelado ÷ rollos sin peso). Identifica la
   * fracción con que se estimó: si cambia entre dos cierres (el dueño movió el % en
   * Configuración), es otra medición y va al ajuste, no al consumo (revisión final,
   * 2026-12-01: subir de 50 % a 60 % daba −$2 de consumo por rollo).
   */
  gramosPorRolloEstimado?: number;
}

/**
 * La BASE con la que se valuó una casilla. El principio del ajuste (spec de la
 * fase 2): si la base CAMBIA entre dos cierres, la diferencia de valor es una
 * corrección de MEDICIÓN (ajuste); si es la misma, es consumo.
 */
type Base = 'vacia' | 'sinValor' | 'estimada' | 'pesada';

function baseDe(r: RolloDelMes | undefined): Base {
  if (!r || !r.presente) return 'vacia';
  if (r.pesado) return 'pesada';
  if (r.estimado) return 'estimada';
  return 'sinValor';
}

export interface MesDeInventario {
  /** `AAAA-MM`. El texto ordena bien, así que se compara como texto. */
  mes: string;
  compras: number;
  sellados: number;
  abiertos: RolloDelMes[];
}

export interface ConsumoDelMes {
  mes: string;
  compras: number;
  inventarioFinal: number;
  consumo: number;
  ajuste: number;
  /**
   * Rollos cuya corrección pendiente CRECIÓ (en tamaño) este mes: cambiaron de base
   * (sin valor → estimado/pesado, estimado ↔ pesado, o estimado con otro %).
   * ⚠️ Desde la fase 2 el crédito tiene SIGNO, así que estos rollos NO implican un
   * ajuste positivo: un estimado que resultó alto al pesarlo da una corrección negativa.
   */
  rollosConCreditoNuevo: number;
  /**
   * Rollos cuya corrección pendiente se ACHICÓ este mes: se gastaron, se terminaron o
   * quedaron sin valor. Tampoco dicen el signo: liberar una corrección negativa SUBE el
   * consumo de este mes (es el gasto que el estimado alto había escondido).
   */
  rollosConCreditoLiberado: number;
}

/**
 * Una fila de la tabla mes a mes de Filamento → Análisis
 * (`GET /filament/consumo`, shared 0.100.0).
 *
 * ⚠️ El tramo ABIERTO (lo posterior al último cierre) NO tiene consumo ni
 * ajuste conocidos: ahí `consumo` y `ajuste` viajan en `null`, no en 0. Un 0
 * diría «no se consumió nada», que es una afirmación; `null` dice «todavía no se
 * sabe», que es lo cierto. Ese tramo solo informa lo comprado y lo que sigue en
 * el estante.
 */
export interface FilaDeConsumoPorMes {
  mes: string;
  abierto: boolean;
  compras: number;
  inventarioFinal: number;
  consumo: number | null;
  ajuste: number | null;
  rollosConCreditoNuevo: number;
  rollosConCreditoLiberado: number;
}

const inventarioDe = (m: MesDeInventario) =>
  sum([D(m.sellados), ...m.abiertos.map((r) => D(r.valor))]);

/**
 * `consumo = inventarioFinal(N−1) + compras(N) − inventarioFinal(N) + ajuste(N)`
 *
 * - El primer mes arranca con inventario inicial 0.
 * - Los meses se ORDENAN por `mes` antes de trabajar: el mes N−1 es la base de
 *   toda la cuenta, y si llegaran al revés el resultado sería basura sin error.
 * - Los huecos del calendario NO se rellenan con ceros: si falta un mes (no se
 *   hizo conteo), el «anterior» es el último cierre que existe. Inventar un mes
 *   en 0 daría un consumo gigante seguido de uno negativo.
 *
 * ## El crédito, regla por regla
 *
 * Para cada casilla (`clave`), con `v` = su valor de este mes y su BASE
 * (*vacía* · *sin valor* · *estimada* · *pesada*, ver `baseDe`):
 *
 * 1. `credito = 0` si la casilla está **vacía** o **sin valor** (cierre viejo:
 *    sin pesar valía 0 y ya se dio por consumido). Lo pendiente se libera.
 * 2. **Cambio de base** desde una casilla NO vacía (sin valor → estimada/pesada,
 *    estimada ↔ pesada): `credito = credito_anterior + (v − v_anterior)`. La
 *    diferencia es una corrección de MEDICIÓN y va entera al ajuste del mes
 *    (principio de la fase 2, 2026-12-01). Desde «sin valor» da `v`: ahí NACE
 *    el crédito de siempre. Puede quedar NEGATIVO (el estimado era alto).
 * 3. **Misma base** (o venía vacía): `credito = min(credito_anterior, v)`: baja
 *    con el valor y **nunca sube**. Un rollo que se abrió de un sellado entra por
 *    acá con crédito 0 — y por eso NO fabrica un gasto fantasma. Un crédito
 *    negativo ya es menor que `v`, así que se conserva hasta vaciarse.
 * 4. `ajuste(mes) = Σ_claves (credito_mes − credito_mes_anterior)`.
 *
 * Costo aceptado (spec): el mes en que una casilla cambia de base, lo que de
 * verdad se gastó de ESE rollo ese mes queda dentro del ajuste, no del consumo.
 * Preferible a un consumo negativo falso.
 *
 * Una clave que este mes **no viene en la lista** (la ficha no tiene fila de
 * conteo) se trata como vacía: su crédito cae a 0 y aporta su delta negativo.
 * ⚠️ Eso es necesario, no cosmético: si un crédito quedara colgado en el mapa
 * para siempre, `Σ ajustes` dejaría de telescopar contra el inventario final y
 * el acumulado no cerraría nunca.
 *
 * ⚠️ **Granularidad de CASILLA, no de rollo físico**, y eso corta para los DOS
 * lados. El acumulado cierra igual en los dos (medido); lo que se desplaza es en
 * qué mes cae el consumo. Para arreglarlo haría falta una tabla de rollos
 * individuales, que el spec descartó a propósito.
 *
 * 1. **UN rollo partido en DOS claves — el caso FRECUENTE.** `running` es, por el
 *    esquema, «por acabarse (menos de un cuarto)»: **un rollo migra de `inUse` a
 *    `running` cuando se vacía**, o sea que esto no es raro, es **el final de la
 *    vida de todo rollo**. Al migrar, el crédito de `inUse` se libera de golpe
 *    aunque el rollo siga ahí, y el de `running` nace en 0 porque su casilla
 *    venía vacía. Medido: sin pesar → pesado $5 → pasa a `running` con $2 da
 *    consumo **−2** con ajuste **−5**, cuando lo real fueron **+3**. En el
 *    respaldo del 16/11 hay **23 filas con `running > 0`** y **2 migraciones ya
 *    ocurridas**. Por eso `mesesConConsumoNegativo` avisa solo por lo que el
 *    ajuste NO explica (ver `consumo.service.ts`): sin eso, la app acusaba al
 *    dueño de un error de tipeo que no cometió.
 * 2. **DOS rollos sucesivos en UNA clave.** Si en la misma casilla se termina un
 *    rollo y se abre otro, el crédito del primero se le atribuye al segundo.
 *
 * ⚠️ `unir` fichas sigue sin generar ajuste, y por la razón de siempre:
 * `materials.service.ts` suma los conteos de TODOS los meses y borra la ficha
 * absorbida, así que su clave desaparece de la cadena entera y nunca hay un mes
 * donde comparar. Si algún día `unir` dejara de reescribir el pasado, hay que
 * mirar allá.
 */
export function consumoPorMes(meses: MesDeInventario[]): ConsumoDelMes[] {
  const ordenados = [...meses].sort((a, b) => (a.mes < b.mes ? -1 : a.mes > b.mes ? 1 : 0));
  const resultado: ConsumoDelMes[] = [];

  /** Crédito pendiente por casilla al cierre del mes anterior (con signo). Solo guarda los ≠ 0. */
  let creditos = new Map<string, Decimal>();
  let previo: MesDeInventario | null = null;

  for (const actual of ordenados) {
    const finalActual = inventarioDe(actual);
    const inicial = previo ? inventarioDe(previo) : D(0);
    const delPrevio = new Map((previo?.abiertos ?? []).map((r) => [r.clave, r]));

    const siguientes = new Map<string, Decimal>();
    let nuevos = 0;
    let liberados = 0;

    for (const r of actual.abiertos) {
      const antes = delPrevio.get(r.clave);
      const creditoAntes = creditos.get(r.clave) ?? D(0);
      const base = baseDe(r);
      const baseAntes = baseDe(antes);
      let credito: Decimal;
      if (base === 'vacia' || base === 'sinValor') {
        // (1) Vacía o sin valor: nada reservado (y un crédito pendiente se libera).
        credito = D(0);
      } else if (
        baseAntes !== 'vacia' &&
        (baseAntes !== base ||
          (base === 'estimada' && antes?.gramosPorRolloEstimado !== r.gramosPorRolloEstimado))
      ) {
        // (2) CAMBIO DE BASE (sin valor → estimada/pesada, estimada ↔ pesada): la
        // diferencia de valor es una corrección de MEDICIÓN, no consumo. Va al ajuste
        // y se arrastra con signo para que el acumulado siga cerrando contra el
        // estante honesto. Desde «sin valor» el crédito previo es 0 y el valor previo
        // 0, así que NACE en `v`: es la regla de siempre (y el re-cierre de noviembre).
        // ⚠️ El guardián de los estados es el `baseAntes !== 'vacia'`: con una casilla
        // vacía leída como cambio de base, un rollo abierto de un sellado fabricaría
        // crédito (el gasto fantasma de la historia 7).
        credito = creditoAntes.plus(D(r.valor).minus(antes?.valor ?? 0));
      } else {
        // (3) Misma base (o la casilla venía vacía): el crédito baja con el valor y
        // nunca sube. Un crédito NEGATIVO (el estimado se había quedado alto) ya es
        // menor que cualquier valor, así que `min` lo conserva tal cual: se libera
        // recién cuando la casilla se vacía o queda sin valor (historia F3).
        credito = Decimal.min(creditoAntes, D(r.valor));
      }
      if (!credito.isZero()) siguientes.set(r.clave, credito);
      // Los contadores miden el TAMAÑO de la corrección pendiente, no su signo.
      if (credito.abs().gt(creditoAntes.abs())) nuevos += 1;
      else if (credito.abs().lt(creditoAntes.abs())) liberados += 1;
    }

    // Una clave que este mes no viene en la lista cuenta como vacía: su crédito cae a 0.
    const enElMes = new Set(actual.abiertos.map((r) => r.clave));
    for (const [clave, c] of creditos) if (!enElMes.has(clave) && !c.isZero()) liberados += 1;

    const ajuste = sum([...siguientes.values()]).minus(sum([...creditos.values()]));

    resultado.push({
      mes: actual.mes,
      compras: toMoney(D(actual.compras)),
      inventarioFinal: toMoney(finalActual),
      consumo: toMoney(inicial.plus(actual.compras).minus(finalActual).plus(ajuste)),
      ajuste: toMoney(ajuste),
      rollosConCreditoNuevo: nuevos,
      rollosConCreditoLiberado: liberados,
    });

    creditos = siguientes;
    previo = actual;
  }

  return resultado;
}
