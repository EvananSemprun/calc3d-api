import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  businessDateKey,
  canCloseMonth,
  FRACCION_ESTIMADA_EN_USO,
  MESES_DEL_PRONOSTICO,
  pronosticoPorColor,
  FRACCION_ESTIMADA_POR_ACABARSE,
  gramosEstimadosDeCasilla,
  fichasSinUso,
  monthCloseDay,
  monthConsumption,
  monthKey,
  monthStart,
  previousMonth,
  purchaseCostPerGram,
  purchaseCostPerRoll,
  preciosPorTipo,
  rollosRecibidosPorFicha,
  stockTotal,
  valorDelInventario,
  type ValorDelInventario,
  type FilamentPurchase,
  type PrecioPorTipo,
  type MaterialStatus,
  type StockCountRow,
  type StockMonthCloseDto,
  type StockMonthReopenDto,
  type StockMonthStatus,
  promedioPorFicha,
  restockByColor,
  type PesoMedido,
  type PesoSobreElRolloLleno,
  type RestockGroup,
} from '@calc3d/shared';
import { INCLUIR_FACTURA, facturaDeLaCompra } from '../common/factura-de-la-compra';
import { tipoDeContraparte } from '../common/tipo-de-contraparte';
import { PrismaService } from '../prisma/prisma.service';
import { ConsumoService } from './consumo.service';
import { finDelMes } from './fechas-de-mes';

/** Fila del conteo tal como sale de la base. */
interface CountRow {
  materialId: string;
  sealed: number;
  inUse: number;
  running: number;
  needsBrandCheck: boolean;
  inUsePesoBalanza?: number | null;
  inUseCarreteTipoId?: string | null;
  inUseCarretePeso?: number | null;
  inUseGramos?: number | null;
  runningPesoBalanza?: number | null;
  runningCarreteTipoId?: string | null;
  runningCarretePeso?: number | null;
  runningGramos?: number | null;
  inUseGramosEstimados?: number | null;
  runningGramosEstimados?: number | null;
}

/** Lo que se guarda de una casilla abierta: el juego de cuatro datos, todo null = sin pesar. */
interface PesoGuardado {
  pesoBalanza: number | null;
  carreteTipoId: string | null;
  carretePeso: number | null;
  gramos: number | null;
}

const SIN_PESAR: PesoGuardado = { pesoBalanza: null, carreteTipoId: null, carretePeso: null, gramos: null };

/** El peso que una casilla ya tenía guardado, tal cual (nada se recalcula contra el catálogo). */
function guardadoDe(previo: CountRow | undefined, casilla: 'inUse' | 'running'): PesoGuardado {
  if (!previo) return SIN_PESAR;
  const p = previo as unknown as Record<string, number | string | null | undefined>;
  return {
    pesoBalanza: (p[`${casilla}PesoBalanza`] as number | null | undefined) ?? null,
    carreteTipoId: (p[`${casilla}CarreteTipoId`] as string | null | undefined) ?? null,
    carretePeso: (p[`${casilla}CarretePeso`] as number | null | undefined) ?? null,
    gramos: (p[`${casilla}Gramos`] as number | null | undefined) ?? null,
  };
}

/**
 * El peso de una casilla como lo edita el panel (`pesoBalanza` + tipo). `null` =
 * no se pesó: sin balanza no hay nada que mostrar (el tipo suelto no es un peso).
 */
function pesoGuardadoDe(fila: CountRow | undefined, casilla: 'inUse' | 'running'): PesoMedido | null {
  if (!fila) return null;
  const g = guardadoDe(fila, casilla);
  return g.pesoBalanza === null ? null : { pesoBalanza: g.pesoBalanza, carreteTipoId: g.carreteTipoId };
}

/** Sin rollos en la casilla no hay nada que conservar: un peso viejo reaparecería en un re-cierre 0 → 1. */
function conservado(rollos: number, guardado: PesoGuardado): PesoGuardado {
  return rollos <= 0 ? SIN_PESAR : guardado;
}

/**
 * Qué se congela de UNA casilla abierta al cerrar (decisión 10).
 *
 * - Sin rollos en la casilla, o sin balanza: no hay nada que pesar.
 * - Con balanza pero SIN tipo de carrete: cuenta como sin pesar. Asumir «sin
 *   carrete» pesaría 0 y daría el peso entero como material: estimar, y de la
 *   peor forma, porque inflaría el inventario. Se guarda lo que marcó la
 *   balanza (es un dato) y nada más.
 * - Con tipo: se COPIA su peso del catálogo AHORA y no se vuelve a leer nunca.
 *   Si mañana corrigen el peso de ese tipo, los meses cerrados no se mueven.
 *   Los gramos son `balanza − carrete`; si dan negativo el dato está roto y
 *   queda sin pesar (sin gramos), igual que en `valorDelInventario`.
 * - Un peso MAYOR que el rollo lleno NO se recorta: hay rollos reales de 1,02 kg.
 *   Se guarda tal cual y se avisa (`pesosSobreElRolloLleno`).
 */
function pesoACongelar(
  rollos: number,
  medido: PesoMedido | null | undefined,
  carretes: Map<string, number>,
  guardado: PesoGuardado,
): PesoGuardado {
  if (rollos <= 0 || !medido || medido.pesoBalanza === null) return SIN_PESAR;
  if (medido.carreteTipoId === null) return { ...SIN_PESAR, pesoBalanza: medido.pesoBalanza };
  // ⚠️ La MISMA medición (balanza y tipo idénticos a los guardados) conserva el
  // `carretePeso` y los `gramos` que ya estaban: el catálogo se vuelve a leer SOLO
  // si la medición cambió de verdad. Es el flujo normal —corregir un mes es
  // reabrirlo y re-cerrarlo, y el panel re-envía los pesos tal cual—, y sin esto
  // cambiar el peso de un tipo de carrete movería meses ya cerrados.
  if (
    guardado.carretePeso !== null &&
    guardado.pesoBalanza === medido.pesoBalanza &&
    guardado.carreteTipoId === medido.carreteTipoId
  ) {
    return guardado;
  }
  const carretePeso = carretes.get(medido.carreteTipoId);
  if (carretePeso === undefined) return { ...SIN_PESAR, pesoBalanza: medido.pesoBalanza };
  const neto = medido.pesoBalanza - carretePeso;
  return {
    pesoBalanza: medido.pesoBalanza,
    carreteTipoId: medido.carreteTipoId,
    carretePeso,
    gramos: neto >= 0 ? neto : null,
  };
}

/** Lo que se sabe con verdad de un mes antes de reabrirlo. */
export interface AvisoDeReapertura {
  /**
   * Valor del inventario del mes ahora (USD). Lo que se congela es la MEDICIÓN
   * (los gramos de cada rollo); el dinero SIEMPRE se deriva —regla central de
   * este repo: nada guardado que pueda contradecir a sus partes—, de los gramos
   * congelados más el promedio ponderado de las compras y los gramos del rollo.
   * Esos últimos no se mueven por accidente: `rollGrams` no se puede corregir
   * desde el panel (`MaterialCorrectionSchema` lo prohíbe a propósito, porque
   * reescribiría el histórico). Un precio promedio sí cambia si se corrige una
   * compra vieja.
   */
  valorDelMes: number;
  /** Rollos pesados que se desbloquean: al re-cerrar se congelan de nuevo. */
  rollosPesadosDesbloqueados: number;
  /**
   * Cuánto se mueve la ganancia acumulada (USD, con signo) MIENTRAS el mes siga
   * abierto: lo que vale con el mes cerrado menos lo que valdrá sin él. Al
   * re-cerrar queda lo que diga el conteo nuevo, que hoy no se puede saber.
   * Positivo = la ganancia sube; negativo = baja. Es la diferencia de
   * `filamentoEnEstante`, la misma cuenta que usa `recovery()`.
   */
  gananciaAcumuladaSeMueve: number;
}

export interface FilamentSummary {
  month: string;
  /** rollos del mes cerrado; 0 si está abierto */
  totalRolls: number;
  /** de esos, cuántos están por acabarse */
  running: number;
  /** rollos consumidos en el mes; null si alguno de los dos meses no está cerrado */
  consumption: number | null;
  /** rollos comprados en el mes (entran en el consumo) */
  purchased: number;
  /**
   * Qué comprar, POR TIPO + COLOR (todas las marcas juntas), de más comprado a
   * menos: sin rollos, por acabarse y "conviene reponer" (de los que más se
   * compran y con 1 rollo o menos). Ver `restockByColor` en shared.
   */
  restock: RestockGroup[];
  /** rollos importados del Excel sin saber su marca */
  pendingBrandCheck: number;
  /** colores contados: todos si el mes está cerrado, ninguno si está abierto */
  countedColors: number;
  /** colores que se siguen reponiendo */
  totalColors: number;
  /** rollos comprados por color, en promedio: el umbral de "los que más se compran" */
  averagePurchased: number;
  /**
   * Cuánto vale en dinero el filamento que queda. Es una ESTIMACIÓN
   * (el conteo no sabe gramos): trae el desglose y el rango para que la
   * pantalla pueda mostrar de dónde sale. Todo en 0 si el mes está abierto.
   */
  valor: ValorDelInventario;
  /** true si el mes está CERRADO: solo entonces el total, el consumo y la reposición son datos finales */
  complete: boolean;
  /**
   * Fichas que conviene DESCONTINUAR al cerrar este mes (`fichasSinUso` de shared):
   * ACTIVE, 0 rollos y ninguna compra en este mes ni en los dos anteriores. Vacío
   * si el mes está abierto. Es una sugerencia: la pantalla la ofrece con casillas.
   */
  sinUso: { materialId: string; name: string; brand: string | null; color: string | null }[];
}

/**
 * CONTROL DE FILAMENTO: las dos hojas del Excel, "Inventario" (compras) y
 * "Stock mensual" (conteo físico).
 *
 * El conteo es MANUAL a propósito: no se descuenta lo que consumen los
 * presupuestos porque no todo lo cotizado se imprime, no todo lo impreso sale
 * bien, y la purga del AMS no está en ningún presupuesto. El estante es lo
 * único que no miente.
 */
@Injectable()
export class FilamentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly consumo: ConsumoService,
  ) {}

  /** Compras de filamento: los gastos ligados a un material. */
  async purchases(organizationId: string, from?: string, to?: string): Promise<FilamentPurchase[]> {
    const gastos = await this.prisma.expense.findMany({
      where: {
        organizationId,
        materialId: { not: null },
        ...dateWhere(from, to),
      },
      include: {
        material: {
          select: { id: true, name: true, rollGrams: true, brand: true, type: true, color: true },
        },
        provider: { select: { name: true } },
        // QUIÉN PUSO LA PLATA, por su nombre: la pantalla lo dice ("Lo puso
        // Evanan"), y con solo el id tendría que pedir la lista de contrapartes
        // aparte para dibujar una línea de texto.
        counterparty: { select: { name: true, kind: true } },
        /**
         * ⚠️ **La FACTURA de la que nació, si nació de una.** Lo que la
         * pantalla necesita no es el renglón: es el estado de la factura
         * (`invoiceTotals`), y eso son sus líneas y sus abonos.
         *
         * ⚠️ **Va acá, en el `include` del gasto, y NO en una consulta por
         * fila.** Prisma lo resuelve de una con el `findMany`: una pantalla con
         * 40 compras no puede disparar 40 consultas.
         */
        purchaseInvoiceLine: INCLUIR_FACTURA,
      },
      orderBy: { date: 'desc' },
    });

    return gastos.map((g) => {
      const amount = Number(g.amount);
      const quantity = g.quantity ?? 0;
      const costPerRoll = purchaseCostPerRoll(amount, quantity);
      return {
        id: g.id,
        date: g.date.toISOString(),
        materialId: g.material?.id ?? null,
        materialName: g.material?.name ?? null,
        brand: g.material?.brand ?? null,
        type: g.material?.type ?? null,
        color: g.material?.color ?? null,
        quantity,
        amount,
        costPerRoll,
        // Con los gramos REALES del rollo: la hoja divide entre 1000 fijo.
        costPerGram: purchaseCostPerGram(costPerRoll, g.material?.rollGrams ?? 0),
        providerName: g.provider?.name ?? null,
        note: g.description ?? null,
        providerId: g.providerId,
        counterpartyId: g.counterpartyId,
        counterpartyName: g.counterparty?.name ?? null,
        // ⚠️ El TIPO decide si lo que puso esa persona es una deuda del
        // negocio con ella o una cuota del préstamo que ya está contada en
        // otro lado. Sin esto, lo del prestamista se leía como bolsillo.
        counterpartyKind: tipoDeContraparte(g.counterparty?.kind),
        rate: g.rate == null ? null : Number(g.rate),
        currencyCode: g.currencyCode ?? null,
        // ⚠️ `null` es "no se registró", NO "con carrete": toda compra anterior
        // al 2026-10-20 vale `null` y teñirlas de `false` afirmaría algo que
        // nadie decidió. Explica diferencias de precio del mismo color.
        isRefill: g.isRefill ?? null,
        // Entró por una factura de Compras: la pantalla no la deja corregir ni
        // borrar, porque la API rechaza las dos cosas (ver `ExpensesService`).
        invoice: facturaDeLaCompra(g.purchaseInvoiceLine?.invoice ?? null),
      };
    });
  }

  /**
   * El precio de cada TIPO de filamento, para que la calculadora arranque en el
   * promedio del tipo en vez de obligar a elegir un color (2026-10-10).
   *
   * ⚠️ **Es DERIVADO, como el saldo de un pedido o el gastado de una campaña**:
   * no hay ninguna columna "promedio del PLA" que pueda quedar vieja. Sale de
   * los MISMOS gastos que muestra `GET /filament/purchases`, así que la
   * calculadora y la pantalla de Compras no pueden contradecirse.
   *
   * ⚠️ Tampoco lee `Material.rollPrice`: ese es el precio de la ÚLTIMA compra
   * de UNA ficha. El promedio del tipo sale de lo que se pagó, compra por
   * compra. Las reglas (el regalo afuera, ponderado por rollos, un tipo sin
   * precio no se ofrece, la ventana de 6 meses) viven en `preciosPorTipo`, en
   * shared.
   *
   * ⚠️ **`now` entra como PARÁMETRO** y "hoy" se decide en hora de VENEZUELA
   * (`businessDateKey`): el servidor corre en UTC y desde las 20:00 de Caracas
   * ya cree que es mañana, así que la ventana arrancaría un día más tarde y un
   * tipo con una compra en el borde saldría marcado como viejo. Es un INSTANTE,
   * no una fecha de negocio — la otra mitad de la regla está en el `map` de
   * abajo.
   */
  async typePrices(organizationId: string, now = new Date()): Promise<PrecioPorTipo[]> {
    const compras = await this.prisma.expense.findMany({
      where: { organizationId, materialId: { not: null } },
      select: {
        amount: true,
        quantity: true,
        date: true,
        material: { select: { type: true, rollGrams: true } },
      },
    });

    return preciosPorTipo(
      compras.map((c) => ({
        type: c.material?.type ?? null,
        rolls: c.quantity ?? 0,
        amount: Number(c.amount),
        rollGrams: c.material?.rollGrams ?? 0,
        // ⚠️ `Expense.date` es una fecha de NEGOCIO (guardada a medianoche UTC):
        // ya ES el día que el dueño eligió y se lee con `toISOString`. Pasarla
        // por `businessDateKey` la correría un día ATRÁS y una compra del
        // borde de la ventana caería afuera.
        date: c.date ? c.date.toISOString().slice(0, 10) : null,
      })),
      businessDateKey(now),
    );
  }

  /** El conteo del mes, con TODOS los materiales (los no contados, en cero). */
  async stock(organizationId: string, month: string): Promise<StockCountRow[]> {
    const anterior = previousMonth(month);
    const [materiales, conteos, cerrado, previo, previoCerrado, recibidos, algunaVezCompradas] =
      await Promise.all([
        this.prisma.material.findMany({
          where: { organizationId },
          orderBy: { name: 'asc' },
          include: { _count: { select: { expenses: true, stockCounts: true, purchaseLines: true } } },
        }),
        this.countsOf(organizationId, month),
        this.isClosed(organizationId, month),
        this.countsOf(organizationId, anterior),
        this.isClosed(organizationId, anterior),
        this.rollsReceivedIn(organizationId, month),
        this.materialsEverBought(organizationId),
      ]);
    const porMaterial = new Map(conteos.map((c) => [c.materialId, c]));
    // Solo un mes anterior CERRADO dice que algo se acabó; abierto no es dato final.
    const anteriorPorMaterial = new Map(previoCerrado ? previo.map((c) => [c.materialId, c]) : []);

    return materiales.map((m) => {
      const c = porMaterial.get(m.id);
      const ant = anteriorPorMaterial.get(m.id);
      const partes = { sealed: c?.sealed ?? 0, inUse: c?.inUse ?? 0, running: c?.running ?? 0 };
      return {
        materialId: m.id,
        name: m.name,
        type: m.type,
        brand: m.brand,
        color: m.color,
        status: m.status as MaterialStatus,
        ...partes,
        total: stockTotal(partes),
        needsBrandCheck: c?.needsBrandCheck ?? false,
        // "Contado" = el mes está CERRADO (cierre mensual, 2026-09-13). En un mes
        // cerrado lo que no se marcó es 0; un mes abierto o reabierto no es dato final.
        counted: cerrado,
        canDelete: m._count.expenses === 0 && m._count.stockCounts === 0 && m._count.purchaseLines === 0,
        // No hay: el mes anterior (cerrado) no la tenía —en 0 o ni siquiera en su
        // conteo—, no se compró en este y no tiene rollos anotados.
        exhausted:
          previoCerrado && (!ant || stockTotal(ant) === 0) && !recibidos[m.id] && stockTotal(partes) === 0,
        previous: ant ? { sealed: ant.sealed, inUse: ant.inUse, running: ant.running } : null,
        // El carrete que se eligió el mes pasado, de la MISMA fila `ant`: se ofrece, no se impone.
        // Lo ya guardado de ESTE mes (de la misma fila `c`): el panel lo siembra al reabrir.
        pesosGuardados: {
          inUse: pesoGuardadoDe(c, 'inUse'),
          running: pesoGuardadoDe(c, 'running'),
        },
        carretesPrevios: ant
          ? { inUse: ant.inUseCarreteTipoId ?? null, running: ant.runningCarreteTipoId ?? null }
          : null,
        // Los gramos CONGELADOS del cierre anterior, de la misma fila `ant`: el modo rápido
        // los muestra como referencia («Pesado el mes pasado: 600 g»), nunca los copia.
        gramosPrevios: ant
          ? { inUse: ant.inUseGramos ?? null, running: ant.runningGramos ?? null }
          : null,
        // Lo que ENTRÓ este mes, para OFRECERLO al contar. `null` y no 0 sin
        // recepciones: "no sé" y "cero" no son lo mismo (ver el contrato).
        received: recibidos[m.id] ?? null,
        // El precio de la última compra, SOLO si alguna vez se compró: ver
        // `lastRollPrice` en el contrato y `materialsEverBought` más abajo.
        lastRollPrice: algunaVezCompradas.has(m.id) ? Number(m.rollPrice) : null,
      };
    });
  }

  /** Si el mes está cerrado y desde cuándo se puede cerrar. */
  async monthStatus(organizationId: string, month: string, now = new Date()): Promise<StockMonthStatus> {
    const fila = await this.monthRow(organizationId, month);
    // Un mes abierto no da números (como el resumen): lo guardado de una
    // reapertura está desbloqueado y se va a reescribir al re-cerrar.
    const pesos = fila?.closedAt
      ? await this.pesosDelMes(organizationId, month)
      : { rollosSinPesar: 0, pesosSobreElRolloLleno: [] };
    return {
      month,
      closed: !!fila?.closedAt,
      closedAt: fila?.closedAt?.toISOString() ?? null,
      reopenedAt: fila?.reopenedAt?.toISOString() ?? null,
      canClose: canCloseMonth(month, now),
      closableFrom: monthCloseDay(month),
      ...pesos,
    };
  }

  /**
   * Qué quedó sin pesar y qué pesa de más en un mes, LEYENDO lo congelado.
   *
   * Una casilla está pesada si y solo si tiene `gramos`: sin balanza, sin tipo
   * de carrete o con balanza por debajo del carrete esa columna es null. Y una
   * casilla admite pesar UN rollo: si hay 2 abiertos, el segundo es sin pesar.
   * No hay estimación en ninguna rama: lo que falta se cuenta y se avisa.
   */
  private async pesosDelMes(
    organizationId: string,
    month: string,
  ): Promise<{ rollosSinPesar: number; pesosSobreElRolloLleno: PesoSobreElRolloLleno[] }> {
    const [filas, materiales] = await Promise.all([
      this.countsOf(organizationId, month),
      this.prisma.material.findMany({ where: { organizationId }, select: { id: true, name: true, rollGrams: true } }),
    ]);
    const ficha = new Map(materiales.map((m) => [m.id, m]));
    const rollosSinPesar = contarSinPesar(filas);
    const pesosSobreElRolloLleno: PesoSobreElRolloLleno[] = [];
    for (const c of filas) {
      for (const x of casillasDe(c)) {
        if (x.rollos <= 0 || x.gramos === null) continue;
        const m = ficha.get(c.materialId);
        const gramosDelRollo = Number(m?.rollGrams ?? 0);
        // Más que un rollo lleno: se guarda y se AVISA, no se recorta.
        if (m && x.gramos > gramosDelRollo) {
          pesosSobreElRolloLleno.push({
            materialId: c.materialId,
            nombre: m.name,
            casilla: x.casilla,
            gramos: x.gramos,
            gramosDelRollo,
          });
        }
      }
    }
    return { rollosSinPesar, pesosSobreElRolloLleno };
  }

  /**
   * CIERRA el conteo del mes: la única escritura de conteos. Escribe una fila
   * por CADA ficha (lo que no vino, en 0: casillas vacías = no hay) y marca el
   * mes cerrado, todo en una transacción. Las validaciones van ANTES de
   * escribir: si algo falla, no queda nada a medias.
   */
  async closeMonth(organizationId: string, dto: StockMonthCloseDto, now = new Date()): Promise<StockMonthStatus> {
    if (!canCloseMonth(dto.month, now)) {
      throw new BadRequestException(
        `${etiquetaMes(dto.month)} se puede cerrar desde el ${fechaCorta(monthCloseDay(dto.month))} (hora de Venezuela).`,
      );
    }
    const month = monthStart(dto.month);

    await this.prisma.$transaction(
      async (tx) => {
        const fila = await tx.stockMonth.findUnique({
          where: { organizationId_month: { organizationId, month } },
        });
        if (fila?.closedAt) {
          throw new ConflictException(`${etiquetaMes(dto.month)} ya está cerrado. Reábrelo para corregirlo.`);
        }

        const materiales = await tx.material.findMany({
          where: { organizationId },
          select: { id: true, name: true, rollGrams: true },
        });
        // Fase 2: la fracción con que se estima un rollo abierto sin pesar se lee AHORA y
        // se congela en gramos; moverla mañana en Configuración no toca este mes.
        const ajustes = await tx.settings.findUnique({ where: { organizationId } });
        const fraccionEnUso = ajustes?.filamentoEstimadoEnUso ?? FRACCION_ESTIMADA_EN_USO;
        const fraccionPorAcabarse = ajustes?.filamentoEstimadoPorAcabarse ?? FRACCION_ESTIMADA_POR_ACABARSE;
        const nombres = new Map(materiales.map((m) => [m.id, m.name]));
        const vistos = new Set<string>();
        for (const c of dto.counts) {
          if (!nombres.has(c.materialId)) {
            throw new NotFoundException(
              'Una de las fichas ya no existe (se borró o no es de esta cuenta). Recarga el conteo.',
            );
          }
          if (vistos.has(c.materialId)) {
            throw new BadRequestException(`La ficha «${nombres.get(c.materialId)}» viene dos veces.`);
          }
          vistos.add(c.materialId);
        }

        // Los tipos de carrete que el cierre usa, validados contra ESTA cuenta
        // ANTES de escribir nada: un id ajeno o borrado cortaría el cierre a medias.
        const idsDeCarrete = [
          ...new Set(
            dto.counts.flatMap((c) => [c.inUsePeso?.carreteTipoId, c.runningPeso?.carreteTipoId]).filter((id): id is string => !!id),
          ),
        ];
        const carretes = new Map<string, number>();
        if (idsDeCarrete.length > 0) {
          const tipos = await tx.tipoDeCarrete.findMany({
            where: { organizationId, id: { in: idsDeCarrete } },
            select: { id: true, gramos: true },
          });
          for (const t of tipos) carretes.set(t.id, t.gramos);
          if (carretes.size !== idsDeCarrete.length) {
            throw new NotFoundException(
              'Uno de los tipos de carrete ya no existe (se borró o no es de esta cuenta). Recarga el conteo.',
            );
          }
        }

        const previos = new Map(
          ((await tx.stockCount.findMany({ where: { organizationId, month } })) as unknown as CountRow[]).map((p) => [p.materialId, p]),
        );
        const porFicha = new Map(dto.counts.map((c) => [c.materialId, c]));
        for (const m of materiales) {
          const c = porFicha.get(m.id);
          const partes = { sealed: c?.sealed ?? 0, inUse: c?.inUse ?? 0, running: c?.running ?? 0 };
          // ⚠️ CONGELAR (decisión 10): el peso del carrete se copia del catálogo
          // AHORA y queda guardado. Nunca se vuelve a leer del tipo: si el tipo
          // se corrige mañana, este mes no se mueve un gramo.
          //
          // ⚠️ UN PESO QUE NO VIENE SE CONSERVA; borrarlo es EXPLÍCITO (`null`).
          // La asimetría con los conteos es DELIBERADA y no se «unifica»: un conteo
          // perdido se vuelve a tipear mirando el estante; un peso perdido exige
          // volver a poner el rollo en la balanza EN EL MISMO ESTADO, y si ya se
          // consumió un poco ese dato no se puede reconstruir nunca. Por eso, al
          // re-cerrar, una casilla cuyo peso no vino (`undefined`) queda como estaba
          // (con su `carretePeso` congelado) y solo `null` / `pesoBalanza: null` lo limpia.
          // Si la casilla ya no tiene rollos, no hay nada que conservar.
          const previo = previos.get(m.id);
          const inUse = c?.inUsePeso === undefined
            ? conservado(partes.inUse, guardadoDe(previo, 'inUse'))
            : pesoACongelar(partes.inUse, c.inUsePeso, carretes, guardadoDe(previo, 'inUse'));
          const running = c?.runningPeso === undefined
            ? conservado(partes.running, guardadoDe(previo, 'running'))
            : pesoACongelar(partes.running, c.runningPeso, carretes, guardadoDe(previo, 'running'));
          const pesos = {
            inUsePesoBalanza: inUse.pesoBalanza,
            inUseCarreteTipoId: inUse.carreteTipoId,
            inUseCarretePeso: inUse.carretePeso,
            inUseGramos: inUse.gramos,
            runningPesoBalanza: running.pesoBalanza,
            runningCarreteTipoId: running.carreteTipoId,
            runningCarretePeso: running.carretePeso,
            runningGramos: running.gramos,
            // ⚠️ El estimado cubre SOLO los rollos sin peso de la casilla (con uno pesado,
            // los demás). Se recalcula en cada cierre con la fracción de hoy: re-cerrar un
            // mes reabierto es la forma pedida de aplicarle la estimación (noviembre).
            inUseGramosEstimados: gramosEstimadosDeCasilla(
              partes.inUse,
              inUse.gramos !== null,
              fraccionEnUso,
              Number(m.rollGrams),
            ),
            runningGramosEstimados: gramosEstimadosDeCasilla(
              partes.running,
              running.gramos !== null,
              fraccionPorAcabarse,
              Number(m.rollGrams),
            ),
          };
          await tx.stockCount.upsert({
            where: { materialId_month: { materialId: m.id, month } },
            // Contarlo a mano resuelve la duda de marca que dejó la importación.
            update: { ...partes, ...pesos, needsBrandCheck: false, countedAt: now },
            create: { ...partes, ...pesos, organizationId, materialId: m.id, month, countedAt: now },
          });
        }

        await tx.stockMonth.upsert({
          where: { organizationId_month: { organizationId, month } },
          update: { closedAt: now },
          create: { organizationId, month, closedAt: now },
        });
      },
      // ~50 upserts en serie: contra la base remota, con latencia, el default de 5 s queda justo.
      { timeout: 15_000 },
    );

    return this.monthStatus(organizationId, dto.month, now);
  }

  /**
   * REABRE un mes cerrado para corregirlo. Los conteos no se tocan.
   *
   * Devuelve además `avisoDeImpacto`: lo que se puede saber con verdad ANTES de
   * re-cerrar — el valor que tiene congelado el mes ahora y cuántos rollos
   * pesados se desbloquean (al re-cerrar se vuelven a congelar con el catálogo
   * de ese momento).
   *
   * Y cuánto se mueve la ganancia acumulada mientras el mes esté abierto
   * (`gananciaAcumuladaSeMueve`): la ganancia ya depende del inventario, así
   * que reabrir un mes la mueve de verdad y el aviso tiene que decir el número.
   */
  async reopenMonth(
    organizationId: string,
    dto: StockMonthReopenDto,
    now = new Date(),
  ): Promise<StockMonthStatus & { avisoDeImpacto: AvisoDeReapertura }> {
    const fila = await this.monthRow(organizationId, dto.month);
    if (!fila?.closedAt) throw new ConflictException(`${etiquetaMes(dto.month)} no está cerrado.`);

    // Se mide ANTES de reabrir: después el mes ya no da números.
    const avisoDeImpacto = await this.impactoDeReabrir(organizationId, dto.month);
    await this.prisma.stockMonth.update({
      where: { organizationId_month: { organizationId, month: monthStart(dto.month) } },
      data: { closedAt: null, reopenedAt: now },
    });
    return { ...(await this.monthStatus(organizationId, dto.month, now)), avisoDeImpacto };
  }

  private async impactoDeReabrir(organizationId: string, month: string): Promise<AvisoDeReapertura> {
    const [filas, compras] = await Promise.all([
      this.countsOf(organizationId, month),
      this.comprasHasta(organizationId, month),
    ]);
    const materiales = await this.prisma.material.findMany({
      where: { organizationId },
      select: { id: true, rollGrams: true },
    });
    const gramosDelRollo = new Map(materiales.map((m) => [m.id, Number(m.rollGrams)]));
    // El límite de `promedioPorFicha` es EXCLUSIVO: el día 1 del mes SIGUIENTE.
    const promedios = promedioPorFicha(
      compras.map((c) => ({ materialId: c.materialId, amount: c.amount, quantity: c.quantity, date: c.date })),
      finDelMes(month),
    );
    let pesadosDesbloqueados = 0;
    const valor = valorDelInventario(
      filas.map((c) => {
        const pesados = [
          { rollos: c.inUse, balanza: c.inUsePesoBalanza, carrete: c.inUseCarretePeso, gramos: c.inUseGramos },
          { rollos: c.running, balanza: c.runningPesoBalanza, carrete: c.runningCarretePeso, gramos: c.runningGramos },
        // `gramos != null` ya implica balanza y carrete: `pesoACongelar` escribe `gramos = balanza − carrete`
        // y solo cuando tiene el peso del carrete. Es el MISMO filtro que usa `summary()` (con gramos, carrete 0).
        ].filter((x) => x.rollos > 0 && x.gramos != null && x.balanza != null && x.carrete != null);
        pesadosDesbloqueados += pesados.length;
        return {
          materialId: c.materialId,
          sealed: c.sealed,
          abiertosSinPesar: c.inUse + c.running - pesados.length,
          gramosEstimados: gramosEstimadosDe(c),
          pesados: pesados.map((x) => ({ pesoEnBalanza: x.balanza as number, pesoDelCarrete: x.carrete as number })),
          promedioDelRollo: promedios.get(c.materialId) ?? null,
          gramosDelRollo: gramosDelRollo.get(c.materialId) ?? 0,
        };
      }),
    );
    // Con el mes cerrado (como está ahora) y sin él (como quedará al reabrirlo).
    const [con, sin] = await Promise.all([
      this.consumo.consumoEnRango(organizationId, null, null),
      this.consumo.consumoEnRango(organizationId, null, null, { excluirMes: month }),
    ]);
    return {
      valorDelMes: valor.total,
      rollosPesadosDesbloqueados: pesadosDesbloqueados,
      gananciaAcumuladaSeMueve: Math.round((sin.filamentoEnEstante - con.filamentoEnEstante) * 100) / 100,
    };
  }

  /** El mes cerrado más reciente (`'AAAA-MM'`), o null si todavía no se cerró ninguno. */
  async lastClosedMonth(organizationId: string): Promise<string | null> {
    const fila = await this.prisma.stockMonth.findFirst({
      where: { organizationId, closedAt: { not: null } },
      orderBy: { month: 'desc' },
    });
    return fila ? monthKey(fila.month) : null;
  }

  /** Totales del mes, consumo contra el mes anterior y qué reponer. */
  async summary(organizationId: string, month: string): Promise<FilamentSummary> {
    const anterior = previousMonth(month);
    const [materiales, actualGuardado, previoGuardado, comprados, cerrado, previoCerrado, comprasDelPromedio] =
      await Promise.all([
        this.prisma.material.findMany({ where: { organizationId } }),
        this.countsOf(organizationId, month),
        this.countsOf(organizationId, anterior),
        this.purchasedInMonth(organizationId, month),
        this.isClosed(organizationId, month),
        this.isClosed(organizationId, anterior),
        this.comprasHasta(organizationId, month),
      ]);

    // Un mes abierto (nunca cerrado, o reabierto a medio corregir) no da números.
    const actual = cerrado ? actualGuardado : [];
    const previo = previoCerrado ? previoGuardado : null;

    const totalRolls = actual.reduce((s, c) => s + stockTotal(c), 0);
    const running = actual.reduce((s, c) => s + c.running, 0);
    const previoTotal = previo ? previo.reduce((s, c) => s + stockTotal(c), 0) : null;

    // Por tipo + color: la marca cambia de un mes a otro, el color es lo que se
    // maneja. "Completo" ya no depende de contar cada color: depende de que el
    // mes esté CERRADO (cierre mensual, 2026-09-13).
    const reposicion = restockByColor(
      materiales.map((m) => ({
        id: m.id,
        type: m.type,
        color: m.color,
        brand: m.brand,
        status: m.status as MaterialStatus,
      })),
      Object.fromEntries(actual.map((c) => [c.materialId, c])),
      rollosPorFicha(comprasDelPromedio),
    );
    // Cuánto se gasta de cada color (fase 3). Solo con el mes CERRADO: abierto, la
    // lista ya viene vacía y no hay «lo que queda» que medir.
    const pronosticos = cerrado
      ? await this.pronosticoDeReposicion(organizationId, month, materiales, comprasDelPromedio)
      : new Map();

    // Cuánto vale lo que queda. `actual` ya viene vacío si el mes está
    // abierto, así que un mes sin cerrar da 0 sin ningún caso aparte.
    // Es el MISMO cálculo que `avisoDeImpacto` y que el inventario de la
    // ganancia (`ConsumoService`): gramos CONGELADOS del cierre y promedio
    // PONDERADO de las compras hasta el fin del mes. Si este lector difiriera,
    // la tarjeta de Stock y la ganancia se contradirían.
    const gramosDelRollo = new Map(materiales.map((m) => [m.id, Number(m.rollGrams)]));
    const promedios = promedioPorFicha(
      comprasDelPromedio.map((c) => ({ materialId: c.materialId, amount: c.amount, quantity: c.quantity, date: c.date })),
      finDelMes(month),
    );
    const valorBase = valorDelInventario(
      actual.map((c) => {
        const pesados = casillasDe(c).filter((x) => x.rollos > 0 && x.gramos !== null);
        return {
          materialId: c.materialId,
          sealed: c.sealed,
          abiertosSinPesar: c.inUse + c.running - pesados.length,
          gramosEstimados: gramosEstimadosDe(c),
          // Los gramos ya son el neto congelado: el «carrete» que se descuenta es 0.
          pesados: pesados.map((x) => ({ pesoEnBalanza: x.gramos as number, pesoDelCarrete: 0 })),
          promedioDelRollo: promedios.get(c.materialId) ?? null,
          gramosDelRollo: gramosDelRollo.get(c.materialId) ?? 0,
        };
      }),
    );
    // «Sin pesar» se cuenta con la MISMA función que `monthStatus`: el motor lo
    // calla en las fichas sin precio (las manda a `sinPrecio`) y los dos números
    // de la pantalla tienen que coincidir.
    const valor: ValorDelInventario = { ...valorBase, rollosSinPesar: contarSinPesar(actual) };

    // Las fichas sin uso, solo con el mes CERRADO (`actual` viene vacío si no, y entonces
    // TODA ficha tendría 0 rollos). `createdAt` es un instante → `businessDateKey`;
    // `date` de la compra es una fecha de negocio → `toISOString`.
    //
    // ⚠️ Solo en el ÚLTIMO mes cerrado y con TODAS las compras, también las posteriores
    // (revisión final, 2026-12-01). El estado de la ficha es el de HOY: mirando agosto, una
    // ficha que se compró en octubre salía como «sin uso» y un clic la sacaba de la
    // reposición estando en uso.
    const esElUltimoCerrado = cerrado && (await this.lastClosedMonth(organizationId)) === month;
    const comprasDeSiempre = esElUltimoCerrado
      ? await this.prisma.expense.findMany({
          where: { organizationId, materialId: { not: null } },
          select: { materialId: true, date: true },
        })
      : [];
    const idsSinUso = esElUltimoCerrado
      ? new Set(
          fichasSinUso(
            month,
            materiales.map((m) => ({ id: m.id, status: m.status as MaterialStatus, creadaEl: businessDateKey(m.createdAt) })),
            Object.fromEntries(actual.map((c) => [c.materialId, stockTotal(c)])),
            comprasDeSiempre.flatMap((c) =>
              c.materialId ? [{ materialId: c.materialId, date: c.date.toISOString().slice(0, 10) }] : [],
            ),
          ),
        )
      : new Set<string>();
    const sinUso = materiales
      .filter((m) => idsSinUso.has(m.id))
      .map((m) => ({ materialId: m.id, name: m.name, brand: m.brand, color: m.color }));

    return {
      month,
      totalRolls,
      running,
      consumption: monthConsumption(previoTotal, cerrado ? totalRolls : null, comprados),
      purchased: comprados,
      restock: reposicion.groups.map((g) => ({ ...g, pronostico: pronosticos.get(g.key) ?? null })),
      pendingBrandCheck: actual.filter((c) => c.needsBrandCheck).length,
      countedColors: reposicion.countedColors,
      totalColors: reposicion.totalColors,
      averagePurchased: reposicion.averagePurchased,
      valor,
      complete: cerrado,
      sinUso,
    };
  }

  /**
   * REPOSICIÓN SEGÚN EL CONSUMO (fase 3, 2026-12-01): el pronóstico por color de
   * `pronosticoPorColor` (shared), con los cierres hasta `month`.
   *
   * - Se piden los últimos cierres CERRADOS hasta el mes (el doble más uno de los
   *   consumos del promedio: cada consumo necesita el cierre anterior, y puede haber
   *   meses sin cerrar en el medio).
   * - Las compras son las MISMAS de `comprasHasta` (rollos por mes): el mismo camino que
   *   «Compraste N rollos» de la lista, para que no cuenten distinto.
   * - Las fracciones son las de HOY de Configuración: es un pronóstico, no plata, y solo
   *   se usan en un cierre viejo sin estimado congelado.
   */
  private async pronosticoDeReposicion(
    organizationId: string,
    month: string,
    materiales: { id: string; type: string | null; color: string | null; rollGrams: unknown }[],
    compras: { materialId: string; quantity: number | null; date: Date }[],
  ) {
    const [meses, ajustes] = await Promise.all([
      this.prisma.stockMonth.findMany({
        where: { organizationId, closedAt: { not: null }, month: { lte: monthStart(month) } },
        orderBy: { month: 'desc' },
        // Hasta el doble más uno: con meses sin cerrar en el medio, los pares que hacen
        // falta para juntar 3 consumos quedan más atrás (revisión final, 2026-12-01).
        take: MESES_DEL_PRONOSTICO * 2 + 1,
      }),
      this.prisma.settings.findUnique({ where: { organizationId } }),
    ]);
    const cierres = await Promise.all(
      meses.map(async (m) => {
        const mes = monthKey(m.month);
        return { month: mes, counts: await this.countsOf(organizationId, mes) };
      }),
    );
    const comprasPorMes: Record<string, Record<string, number>> = {};
    for (const c of compras) {
      if (!c.quantity || c.quantity <= 0) continue;
      const mes = monthKey(c.date);
      const delMes = (comprasPorMes[mes] ??= {});
      delMes[c.materialId] = (delMes[c.materialId] ?? 0) + c.quantity;
    }
    return pronosticoPorColor(
      materiales.map((m) => ({ id: m.id, type: m.type, color: m.color, rollGrams: Number(m.rollGrams) })),
      cierres,
      comprasPorMes,
      {
        enUso: ajustes?.filamentoEstimadoEnUso ?? FRACCION_ESTIMADA_EN_USO,
        porAcabarse: ajustes?.filamentoEstimadoPorAcabarse ?? FRACCION_ESTIMADA_POR_ACABARSE,
      },
      month,
    );
  }

  private monthRow(organizationId: string, month: string) {
    return this.prisma.stockMonth.findUnique({
      where: { organizationId_month: { organizationId, month: monthStart(month) } },
    });
  }

  private async isClosed(organizationId: string, month: string): Promise<boolean> {
    return !!(await this.monthRow(organizationId, month))?.closedAt;
  }

  private countsOf(organizationId: string, month: string): Promise<CountRow[]> {
    return this.prisma.stockCount.findMany({
      where: { organizationId, month: monthStart(month) },
    }) as unknown as Promise<CountRow[]>;
  }

  /**
   * Las compras de filamento (un `Expense` con `materialId`) hasta el cierre del
   * mes, con monto y fecha. UN solo camino: lo comparten los rollos comprados
   * (`rollosPorFicha`, para la reposición «hasta el cierre del mes»: mirar agosto con compras de octubre sería hacer trampa) y el precio promedio con que se valúa el mes; con dos
   * consultas, el día que una cambie dirían cosas distintas de las mismas compras.
   *
   * ⚠️ NO filtra `isInvestment`, y `ConsumoService` SÍ. Es a propósito: acá se
   * contesta «cuánto costaron los rollos» (promedio, reposición), allá «cuánto
   * restarle al resultado». No se unifican: el filtro cambiaría la reposición por color.
   */
  private async comprasHasta(
    organizationId: string,
    month: string,
  ): Promise<{ materialId: string; amount: number; quantity: number | null; date: Date }[]> {
    const compras = await this.prisma.expense.findMany({
      where: { organizationId, materialId: { not: null }, date: { lt: finDelMes(month) } },
      select: { materialId: true, quantity: true, amount: true, date: true },
    });
    return compras.flatMap((c) =>
      c.materialId
        ? [{ materialId: c.materialId, amount: Number(c.amount ?? 0), quantity: c.quantity ?? null, date: c.date }]
        : [],
    );
  }

  /**
   * ROLLOS QUE ENTRARON EN EL MES, por ficha — lo que el conteo ofrece como
   * punto de partida (2026-10-10, shared 0.48.0).
   *
   * ⚠️ **Una consulta para DOS preguntas**: cuántos rollos entraron (la
   * sugerencia) y si la ficha se compró en el mes (`exhausted`, que antes tenía
   * su propio viaje a la base con el MISMO filtro). Con dos consultas, el día
   * que una cambie el conteo diría que entraron 2 rollos de una ficha que la
   * otra considera agotada.
   *
   * ⚠️ Recibir una línea de factura crea un `Expense` con `materialId` y la
   * fecha en que LLEGÓ, así que las recepciones de Compras ya están acá; una
   * compra cargada a mano es un rollo en el estante igual. El reparto por ficha
   * y la regla de "sin rollos no sugiere nada" viven en
   * `rollosRecibidosPorFicha`, en shared.
   */
  private async rollsReceivedIn(
    organizationId: string,
    month: string,
  ): Promise<Record<string, number>> {
    const desde = monthStart(month);
    const hasta = new Date(Date.UTC(desde.getUTCFullYear(), desde.getUTCMonth() + 1, 1));
    const compras = await this.prisma.expense.findMany({
      where: { organizationId, materialId: { not: null }, quantity: { gt: 0 }, date: { gte: desde, lt: hasta } },
      select: { materialId: true, quantity: true },
    });
    return rollosRecibidosPorFicha(
      compras.map((c) => ({ materialId: c.materialId, rolls: c.quantity ?? 0 })),
    );
  }

  /**
   * Las fichas que tienen ALGUNA compra con rollos, de toda la historia.
   *
   * Es la condición para proponer su precio al armar el pedido: `rollPrice` es
   * obligatorio en la base, así que una ficha sin compras igual trae un número
   * y proponerlo sería inventar un precio que nadie pagó. Mismo filtro que
   * `recalcularPrecioDelRollo` (`quantity > 0`), para que las dos preguntas
   * —cuál fue el último precio y si hubo compra— no puedan contestar distinto.
   */
  private async materialsEverBought(organizationId: string): Promise<Set<string>> {
    const compras = await this.prisma.expense.findMany({
      where: { organizationId, materialId: { not: null }, quantity: { gt: 0 } },
      select: { materialId: true },
      distinct: ['materialId'],
    });
    return new Set(compras.map((c) => c.materialId as string));
  }

  private async purchasedInMonth(organizationId: string, month: string): Promise<number> {
    const desde = monthStart(month);
    const hasta = new Date(Date.UTC(desde.getUTCFullYear(), desde.getUTCMonth() + 1, 1));
    const compras = await this.prisma.expense.findMany({
      where: {
        organizationId,
        materialId: { not: null },
        date: { gte: desde, lt: hasta },
      },
      select: { quantity: true },
    });
    return compras.reduce((s, c) => s + (c.quantity ?? 0), 0);
  }
}

/** Rollos comprados por ficha, de una lista de compras ya leída (la misma que valúa el mes: UNA consulta). */
function rollosPorFicha(compras: { materialId: string; quantity: number | null }[]): Record<string, number> {
  const porFicha: Record<string, number> = {};
  for (const c of compras) porFicha[c.materialId] = (porFicha[c.materialId] ?? 0) + (c.quantity ?? 0);
  return porFicha;
}

/** Las dos casillas de rollo empezado de una fila del conteo, con sus gramos congelados (null = sin pesar). */
function casillasDe(c: CountRow) {
  return [
    { casilla: 'inUse' as const, rollos: c.inUse, gramos: c.inUseGramos ?? null },
    { casilla: 'running' as const, rollos: c.running, gramos: c.runningGramos ?? null },
  ];
}

/** Gramos estimados congelados de la ficha (las dos casillas). null = cierre viejo: 0. */
function gramosEstimadosDe(c: CountRow): number {
  return (c.inUseGramosEstimados ?? 0) + (c.runningGramosEstimados ?? 0);
}

/**
 * Rollos empezados SIN PESAR de un conteo: la ÚNICA definición, la usan
 * `monthStatus` y `summary().valor`. Una casilla está pesada si y solo si tiene
 * `gramos`, y admite pesar UN rollo: con 2 abiertos, el segundo es sin pesar.
 * No mira el precio: sin pesar es un hecho de la balanza, y una ficha sin
 * compras igual tiene rollos que nadie pesó. (Con dos cuentas, la tarjeta
 * explicaba dos veces los mismos rollos con números distintos.)
 */
function contarSinPesar(filas: CountRow[]): number {
  let total = 0;
  for (const c of filas) {
    for (const x of casillasDe(c)) {
      if (x.rollos <= 0) continue;
      total += x.gramos === null ? x.rollos : x.rollos - 1;
    }
  }
  return total;
}

const MESES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

/** `'2026-08'` → `'Agosto de 2026'`, para los mensajes de error. */
function etiquetaMes(month: string): string {
  const d = monthStart(month);
  const nombre = MESES[d.getUTCMonth()];
  return `${nombre[0].toUpperCase()}${nombre.slice(1)} de ${d.getUTCFullYear()}`;
}

/** `'2026-08-31'` → `'31/08/2026'`. */
function fechaCorta(dia: string): string {
  const [anio, mes, d] = dia.split('-');
  return `${d}/${mes}/${anio}`;
}

/** Rango [from, to] en UTC; el día `to` se incluye completo. Mismo criterio que
 *  el resto de la app: sin la `Z`, una zona al oeste de UTC corre el límite. */
function dateWhere(from?: string, to?: string) {
  if (!from && !to) return {};
  const gte = from ? new Date(from) : undefined;
  const lte = to ? new Date(`${to}T23:59:59.999Z`) : undefined;
  return { date: { ...(gte && { gte }), ...(lte && { lte }) } };
}
