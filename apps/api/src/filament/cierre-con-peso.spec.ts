import { ConsumoService } from './consumo.service';
import { NotFoundException } from '@nestjs/common';
import { StockMonthCloseSchema } from '@calc3d/shared';
import { baseFalsa } from '../common/unir-fichas.fake';
import { MaterialsService } from '../materials/materials.service';
import { FilamentService } from './filament.service';

/**
 * EL CIERRE PESA, CONGELA Y AVISA (decisión 10 de «filamento como inventario»).
 *
 * Un rollo empezado vale LO QUE PESA; si no se pesó, vale 0 y se avisa — nunca se
 * estima. Al cerrar el mes se guardan, por casilla abierta, los cuatro datos que
 * explican el número: la balanza, el tipo de carrete elegido, el peso que ese
 * tipo tenía EN ESE MOMENTO y los gramos resultantes. El peso se copia del
 * catálogo al cerrar y no se vuelve a leer: corregir el tipo mañana no mueve los
 * meses ya cerrados.
 *
 * Los números están CLAVADOS a mano, no medidos con la misma función.
 */

const ORG = 'org-A';
const OTRA = 'org-B';
const AGOSTO = new Date('2026-08-01T00:00:00Z');
/** Cualquier día desde el 31/08 sirve para cerrar agosto. */
const AL_CIERRE = new Date('2026-09-02T12:00:00Z');
const D = (iso: string) => new Date(`${iso}T00:00:00Z`);

interface Fila extends Record<string, unknown> {
  id: string;
}

/** Una base en memoria con lo justo que lee y escribe el cierre. */
function fake(opciones: { materiales?: Fila[]; compras?: Fila[]; tipos?: Fila[]; ajustes?: Fila | null } = {}) {
  const materiales = opciones.materiales ?? [
    // `type`/`color`/`status`/`createdAt` los lee `summary()` (reposición y fichas sin uso).
    { id: 'm1', organizationId: ORG, name: 'PLA Negro', rollGrams: 1000, type: 'PLA', color: 'Negro', status: 'ACTIVE', createdAt: D('2026-01-01') },
    { id: 'm2', organizationId: ORG, name: 'PLA Blanco', rollGrams: 1000, type: 'PLA', color: 'Blanco', status: 'ACTIVE', createdAt: D('2026-01-01') },
    { id: 'm3', organizationId: ORG, name: 'PETG Rojo', rollGrams: 1000, type: 'PETG', color: 'Rojo', status: 'ACTIVE', createdAt: D('2026-01-01') },
    // De OTRA organización: existen en la misma base, pero no son de ORG.
    { id: 'mB', organizationId: OTRA, name: 'PLA de la otra', rollGrams: 1000 },
  ];
  const tipos: Fila[] = opciones.tipos ?? [
    { id: 't1', organizationId: ORG, nombre: 'Creality', gramos: 200 },
    { id: 't2', organizationId: ORG, nombre: 'Bambu', gramos: 150 },
    // EXISTE, pero es de OTRA organización: no es un id borrado, es ajeno.
    { id: 'tB', organizationId: OTRA, nombre: 'Ajeno', gramos: 300 },
  ];
  const compras: Fila[] = opciones.compras ?? [];
  const conteos: Fila[] = [];
  const meses: Fila[] = [];
  /** Mutable: un test puede mover el % después de cerrar. */
  const ajustes = { fila: opciones.ajustes ?? null };
  let ids = 0;

  const mismoMes = (a: unknown, b: unknown) => (a as Date).getTime() === (b as Date).getTime();
  const prisma = {
    material: {
      findMany: jest.fn(async ({ where }: { where: { organizationId: string } }) =>
        materiales.filter((m) => where.organizationId === undefined || m.organizationId === where.organizationId),
      ),
    },
    tipoDeCarrete: {
      findMany: jest.fn(async ({ where }: { where: { organizationId: string; id: { in: string[] } } }) =>
        tipos.filter((t) => (where.organizationId === undefined || t.organizationId === where.organizationId) && where.id.in.includes(t.id)),
      ),
    },
    expense: {
      findMany: jest.fn(async ({ where }: { where: { organizationId: string; date?: { lt?: Date } } }) =>
        compras.filter((c) => c.organizationId === where.organizationId && (where.date?.lt === undefined || (c.date as Date) < where.date.lt)),
      ),
    },
    stockCount: {
      findMany: jest.fn(async ({ where }: { where: { organizationId: string; month: Date } }) =>
        conteos.filter(
          (c) =>
            c.organizationId === where.organizationId &&
            ('in' in (where.month as object)
              ? (where.month as unknown as { in: Date[] }).in.some((m) => mismoMes(c.month, m))
              : mismoMes(c.month, where.month)),
        ),
      ),
      upsert: jest.fn(
        async ({
          where,
          update,
          create,
        }: {
          where: { materialId_month: { materialId: string; month: Date } };
          update: Record<string, unknown>;
          create: Record<string, unknown>;
        }) => {
          const { materialId, month } = where.materialId_month;
          const hay = conteos.find((c) => c.materialId === materialId && mismoMes(c.month, month));
          if (hay) return Object.assign(hay, update);
          const nueva = { id: `c${++ids}`, ...create } as Fila;
          conteos.push(nueva);
          return nueva;
        },
      ),
    },
    // Fase 2: la fracción del rollo estimado. Sin fila, el cierre usa 50 % y 15 %.
    settings: {
      findUnique: jest.fn(async () => ajustes.fila),
    },
    stockMonth: {
      findMany: jest.fn(async ({ where }: { where: { organizationId: string } }) =>
        meses.filter((m) => m.organizationId === where.organizationId && m.closedAt),
      ),
      findFirst: jest.fn(async ({ where }: { where: { organizationId: string } }) =>
        [...meses]
          .filter((m) => m.organizationId === where.organizationId && m.closedAt)
          .sort((a, b) => (b.month as Date).getTime() - (a.month as Date).getTime())[0] ?? null,
      ),
      findUnique: jest.fn(async ({ where }: { where: { organizationId_month: { organizationId: string; month: Date } } }) =>
        meses.find((m) => m.organizationId === where.organizationId_month.organizationId && mismoMes(m.month, where.organizationId_month.month)) ?? null,
      ),
      upsert: jest.fn(
        async ({
          where,
          update,
          create,
        }: {
          where: { organizationId_month: { organizationId: string; month: Date } };
          update: Record<string, unknown>;
          create: Record<string, unknown>;
        }) => {
          const hay = meses.find((m) => mismoMes(m.month, where.organizationId_month.month));
          if (hay) return Object.assign(hay, update);
          const nueva = { id: `s${++ids}`, reopenedAt: null, ...create } as Fila;
          meses.push(nueva);
          return nueva;
        },
      ),
      update: jest.fn(
        async ({ where, data }: { where: { organizationId_month: { month: Date } }; data: Record<string, unknown> }) =>
          Object.assign(meses.find((m) => mismoMes(m.month, where.organizationId_month.month)) as Fila, data),
      ),
    },
    $transaction: jest.fn(async (cb: (tx: unknown) => unknown): Promise<unknown> => cb(prisma)),
  };
  return { prisma, tipos, conteos, meses, ajustes, servicio: new FilamentService(prisma as never, new ConsumoService(prisma as never)) };
}

const compra = (id: string, materialId: string, quantity: number, amount: number, fecha: string) => ({
  id,
  organizationId: ORG,
  materialId,
  quantity,
  amount,
  date: D(fecha),
});

const cierre = (counts: Record<string, unknown>[]) => ({ month: '2026-08', counts }) as never;
const conteoDe = (conteos: Fila[], materialId: string) => conteos.find((c) => c.materialId === materialId) as Fila;

describe('El cierre pesa, congela y avisa', () => {
  it('al cerrar, los gramos de cada rollo pesado quedan guardados', async () => {
    const { servicio, conteos } = fake();

    await servicio.closeMonth(
      ORG,
      cierre([
        {
          materialId: 'm1',
          inUse: 1,
          running: 1,
          inUsePeso: { pesoBalanza: 700, carreteTipoId: 't1' },
          runningPeso: { pesoBalanza: 450, carreteTipoId: 't2' },
        },
      ]),
      AL_CIERRE,
    );

    // 700 − 200 = 500 g y 450 − 150 = 300 g: los CUATRO datos de cada casilla.
    expect(conteoDe(conteos, 'm1')).toMatchObject({
      inUsePesoBalanza: 700,
      inUseCarreteTipoId: 't1',
      inUseCarretePeso: 200,
      inUseGramos: 500,
      runningPesoBalanza: 450,
      runningCarreteTipoId: 't2',
      runningCarretePeso: 150,
      runningGramos: 300,
    });
    // Una ficha que no vino en el conteo se guarda en 0 y sin pesar: no inventa nada.
    expect(conteoDe(conteos, 'm2')).toMatchObject({ inUse: 0, inUseGramos: null, inUseCarretePeso: null });
  });

  it('al cerrar, el peso del carrete usado queda guardado: cambiarlo después NO mueve el mes', async () => {
    const { servicio, conteos, tipos } = fake({ compras: [compra('e1', 'm1', 2, 40, '2026-08-10')] });
    await servicio.closeMonth(
      ORG,
      cierre([{ materialId: 'm1', inUse: 1, running: 1, inUsePeso: { pesoBalanza: 700, carreteTipoId: 't1' }, runningPeso: { pesoBalanza: 450, carreteTipoId: 't2' } }]),
      AL_CIERRE,
    );

    // Alguien corrige el peso de los dos tipos en Configuración.
    for (const t of tipos) t.gramos = 999;

    // Lo guardado no se movió un gramo…
    expect(conteoDe(conteos, 'm1')).toMatchObject({
      inUseCarretePeso: 200,
      inUseGramos: 500,
      runningCarretePeso: 150,
      runningGramos: 300,
    });
    // …ni lo que vale el mes: (500 + 300) g × $20 por rollo de 1000 g = $16,00, clavado.
    const reabierto = await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);
    expect(reabierto.avisoDeImpacto.valorDelMes).toBe(16);
  });

  it('re-cerrar RE-ENVIANDO la misma medición NO relee el catálogo: el mes no se mueve un gramo', async () => {
    const { servicio, conteos, tipos } = fake({ compras: [compra('e1', 'm1', 2, 40, '2026-08-10')] });
    const mismo = cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 700, carreteTipoId: 't1' } }]);
    await servicio.closeMonth(ORG, mismo, AL_CIERRE);
    tipos[0].gramos = 999; // corrigen el tipo en Configuración
    await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);

    // El panel carga el mes y re-envía los pesos tal cual: el flujo NORMAL de corregir algo.
    await servicio.closeMonth(ORG, mismo, AL_CIERRE);

    expect(conteoDe(conteos, 'm1')).toMatchObject({ inUseCarretePeso: 200, inUseGramos: 500 });
    // 500 g × $20 / 1000 g = $10,00, clavado (con 999 g de carrete sería un dato roto).
    expect((await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE)).avisoDeImpacto.valorDelMes).toBe(10);
  });

  it('el hermano: si la medición CAMBIÓ (otra balanza u otro tipo), sí relee el catálogo y recongela', async () => {
    for (const nueva of [
      { pesoBalanza: 800, carreteTipoId: 't1' }, // otra balanza
      { pesoBalanza: 700, carreteTipoId: 't2' }, // otro tipo
    ]) {
      const { servicio, conteos, tipos } = fake();
      await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 700, carreteTipoId: 't1' } }]), AL_CIERRE);
      tipos[0].gramos = 250;
      tipos[1].gramos = 120;
      await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);

      await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1, inUsePeso: nueva }]), AL_CIERRE);

      const vigente = nueva.carreteTipoId === 't1' ? 250 : 120;
      expect(conteoDe(conteos, 'm1')).toMatchObject({ inUseCarretePeso: vigente, inUseGramos: nueva.pesoBalanza - vigente });
    }
  });

  it('una balanza exactamente igual al carrete vale 0 y NO cuenta como sin pesar', async () => {
    const { servicio, conteos } = fake();

    const estado = await servicio.closeMonth(
      ORG,
      cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 200, carreteTipoId: 't1' } }]),
      AL_CIERRE,
    );

    // Un carrete legítimamente vacío es un DATO. Si contara como sin pesar, el aviso sonaría siempre y se aprendería a ignorar.
    expect(conteoDe(conteos, 'm1').inUseGramos).toBe(0);
    expect(estado.rollosSinPesar).toBe(0);
  });

  // Los otros dos lados de la misma frontera (gramos = 0 es un dato medido): reabrir lo cuenta como
  // peso desbloqueado, y re-cerrar con lo mismo no lo convierte en «sin pesar».
  it('gramos = 0 sobrevive a reabrir y re-cerrar: cuenta como pesado, no como sin pesar', async () => {
    const { servicio, conteos } = fake();
    const igual = cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 200, carreteTipoId: 't1' } }]);
    await servicio.closeMonth(ORG, igual, AL_CIERRE);

    const reabierto = await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);
    expect(reabierto.avisoDeImpacto.rollosPesadosDesbloqueados).toBe(1);

    const estado = await servicio.closeMonth(ORG, igual, AL_CIERRE);
    expect(conteoDe(conteos, 'm1').inUseGramos).toBe(0);
    expect(estado.rollosSinPesar).toBe(0);
  });

  it('un mes ABIERTO no da números: rollosSinPesar es 0 aunque haya conteos guardados sin pesar', async () => {
    const { servicio } = fake();
    const cerrado = await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 2 }]), AL_CIERRE);
    expect(cerrado.rollosSinPesar).toBe(2); // el hermano: cerrado SÍ los cuenta

    const abierto = await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);

    expect(abierto.closed).toBe(false);
    expect(abierto.rollosSinPesar).toBe(0);
  });

  it('cuenta los rollos abiertos sin pesar y los devuelve en rollosSinPesar', async () => {
    const { servicio } = fake();

    const estado = await servicio.closeMonth(
      ORG,
      cierre([
        // 2 abiertos y solo se pesó UNO (una casilla admite un peso): el otro es sin pesar.
        { materialId: 'm1', inUse: 2, inUsePeso: { pesoBalanza: 700, carreteTipoId: 't1' } },
        // Por acabarse y sin pesar.
        { materialId: 'm2', running: 1 },
        // Sin rollos en la casilla: el peso que viniera no cuenta ni se guarda.
        { materialId: 'm3', inUse: 0, inUsePeso: { pesoBalanza: 700, carreteTipoId: 't1' } },
      ]),
      AL_CIERRE,
    );

    expect(estado.rollosSinPesar).toBe(2);
    // Y el estado del mes lo repite tal cual (es lo que lee la pantalla).
    expect((await servicio.monthStatus(ORG, '2026-08', AL_CIERRE)).rollosSinPesar).toBe(2);
  });

  it('un rollo sin tipo de carrete elegido cuenta como sin pesar aunque tenga balanza', async () => {
    const { servicio, conteos } = fake();

    const estado = await servicio.closeMonth(
      ORG,
      cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 700, carreteTipoId: null } }]),
      AL_CIERRE,
    );

    // Asumir «sin carrete» pesaría 0 y daría los 700 g como material: estimar, e inflar el inventario.
    expect(estado.rollosSinPesar).toBe(1);
    expect(conteoDe(conteos, 'm1')).toMatchObject({ inUseCarreteTipoId: null, inUseCarretePeso: null, inUseGramos: null });
  });

  it('una balanza por debajo del carrete es un dato roto: sin pesar, no un rollo vacío', async () => {
    const { servicio, conteos } = fake();

    const estado = await servicio.closeMonth(
      ORG,
      cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 100, carreteTipoId: 't1' } }]),
      AL_CIERRE,
    );

    expect(estado.rollosSinPesar).toBe(1);
    expect(conteoDe(conteos, 'm1').inUseGramos).toBeNull();
  });

  it('un peso mayor que rollo lleno + carrete se guarda igual, y se avisa; no se recorta', async () => {
    const { servicio, conteos } = fake();

    const estado = await servicio.closeMonth(
      ORG,
      cierre([
        // 1300 − 200 = 1100 g en un rollo de 1000 g: pasa de lleno.
        { materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 1300, carreteTipoId: 't1' } },
        // 1200 − 200 = 1000 g: justo lleno, no avisa (el hermano alcanzable).
        { materialId: 'm2', inUse: 1, inUsePeso: { pesoBalanza: 1200, carreteTipoId: 't1' } },
      ]),
      AL_CIERRE,
    );

    expect(conteoDe(conteos, 'm1').inUseGramos).toBe(1100); // sin recortar a 1000
    expect(conteoDe(conteos, 'm2').inUseGramos).toBe(1000);
    expect(estado.rollosSinPesar).toBe(0);
    expect(estado.pesosSobreElRolloLleno).toEqual([
      { materialId: 'm1', nombre: 'PLA Negro', casilla: 'inUse', gramos: 1100, gramosDelRollo: 1000 },
    ]);
  });

  it('un tipo de carrete BORRADO corta el cierre ANTES de escribir nada', async () => {
    const { servicio, prisma, meses } = fake();

    await expect(
      servicio.closeMonth(
        ORG,
        cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 700, carreteTipoId: 't-que-no-existe' } }]),
        AL_CIERRE,
      ),
    ).rejects.toThrow(NotFoundException);

    expect(prisma.stockCount.upsert).not.toHaveBeenCalled();
    expect(meses).toHaveLength(0);
  });

  it('un tipo de carrete que EXISTE pero es de OTRA organización se rechaza (y desde la suya, sí se usa)', async () => {
    const { servicio, prisma, meses, conteos } = fake();

    await expect(
      servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 700, carreteTipoId: 'tB' } }]), AL_CIERRE),
    ).rejects.toThrow(NotFoundException);
    expect(prisma.stockCount.upsert).not.toHaveBeenCalled();
    expect(meses).toHaveLength(0);

    // El hermano alcanzable: el MISMO tipo, desde la organización dueña, funciona (700 − 300 = 400 g).
    await servicio.closeMonth(OTRA, cierre([{ materialId: 'mB', inUse: 1, inUsePeso: { pesoBalanza: 700, carreteTipoId: 'tB' } }]), AL_CIERRE);
    expect(conteoDe(conteos, 'mB')).toMatchObject({ inUseCarretePeso: 300, inUseGramos: 400 });
  });

  it('el peso de la balanza tiene tope: un valor enorme es un 400 con mensaje, no un 500 de la base', () => {
    const peso = (pesoBalanza: number) =>
      StockMonthCloseSchema.safeParse({ month: '2026-08', counts: [{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza, carreteTipoId: 't1' } }] });

    expect(peso(1_000_000).success).toBe(true); // el tope es inclusivo
    const demasiado = peso(1_000_001);
    expect(demasiado.success).toBe(false);
    expect(JSON.stringify(demasiado.error?.issues)).toContain('no puede marcar más de');
    expect(peso(2_147_483_648).success).toBe(false); // lo que desbordaría el Int de 32 bits
  });

  it('reabrir un mes dice qué va a cambiar: el valor congelado y cuántos rollos pesados se desbloquean', async () => {
    const { servicio } = fake({
      compras: [
        compra('e1', 'm1', 2, 40, '2026-08-10'),
        // El ÚLTIMO día del mes SÍ cuenta: el límite de `promedioPorFicha` es exclusivo (día 1 del siguiente).
        compra('e2', 'm1', 1, 23, '2026-08-31'),
        // Del mes siguiente NO: valuar agosto con compras de septiembre sería hacer trampa.
        compra('e3', 'm1', 1, 500, '2026-09-01'),
      ],
    });
    await servicio.closeMonth(
      ORG,
      cierre([{ materialId: 'm1', sealed: 1, inUse: 1, inUsePeso: { pesoBalanza: 700, carreteTipoId: 't1' } }]),
      AL_CIERRE,
    );

    const reabierto = await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);

    // Promedio (40 + 23) / 3 = $21 por rollo. 1 sellado = $21 + 500 g × $21 / 1000 g = $10,50 → $31,50.
    // Y lo que se mueve la ganancia acumulada MIENTRAS esté abierto. Compras: 40 + 23 + 500 = 563.
    // Con agosto cerrado el consumo de agosto es 63 − 31,50 = 31,50, así que en el estante hay 563 − 31,50 = 531,50.
    // Con agosto abierto no se cuenta ningún consumo: en el estante hay 563. La ganancia sube la diferencia.
    expect(reabierto.avisoDeImpacto).toEqual({
      valorDelMes: 31.5,
      rollosPesadosDesbloqueados: 1,
      gananciaAcumuladaSeMueve: 31.5,
    });
    expect(reabierto.closed).toBe(false);
    expect(reabierto.rollosSinPesar).toBe(0); // abierto: no hay dato final
  });
});

describe('Unir fichas después de cerrar (comportamiento MEDIDO, no una garantía deseada)', () => {
  /**
   * ⚠️ Unir suma los conteos de TODOS los meses, cerrados incluidos, y borra la fila
   * de la ficha absorbida. Con pesos eso significa que el peso de la absorbida SE
   * PIERDE: su rollo pasa a contar como sin pesar. Es la degradación correcta (no
   * se promedia ni se hereda un peso que era de otro rollo: sería estimar), pero hoy
   * ocurre EN SILENCIO y sobre un mes cerrado. Este test existe para que ese
   * comportamiento quede medido y elegido en vez de descubierto dentro de tres meses.
   * NO hay guarda ni confirmación: es trabajo aparte.
   */
  it('unir después de cerrar deja rollos sin pesar y el valor del mes baja en el rollo absorbido', async () => {
    const ficha = (id: string, name: string) => ({ id, organizationId: ORG, name, type: 'PLA', brand: 'Sunlu', color: 'Negro', rollPrice: 25, rollGrams: 1000, status: 'ACTIVE' });
    const conteo = (id: string, materialId: string, balanza: number, gramos: number) => ({
      id, organizationId: ORG, materialId, month: AGOSTO, sealed: 0, inUse: 1, running: 0, needsBrandCheck: false,
      inUsePesoBalanza: balanza, inUseCarreteTipoId: 't1', inUseCarretePeso: 200, inUseGramos: gramos,
      runningPesoBalanza: null, runningCarreteTipoId: null, runningCarretePeso: null, runningGramos: null,
    });
    const compraDe = (id: string, materialId: string) => ({
      id, organizationId: ORG, materialId, quantity: 2, amount: 50, date: D('2026-08-10'), createdAt: D('2026-08-10'), description: null,
    });
    const armar = () => {
    const base = baseFalsa({
      material: [ficha('m1', 'PLA Negro'), ficha('m2', 'PLA Negro 2')],
      expense: [compraDe('e1', 'm1'), compraDe('e2', 'm2')],
      stockMonth: [{ id: 'sm8', organizationId: ORG, month: AGOSTO, closedAt: D('2026-09-01') }],
      // m1: 500 g (700 − 200); m2: 300 g (500 − 200). Los dos a $25 el rollo.
      stockCount: [conteo('c1', 'm1', 700, 500), conteo('c2', 'm2', 500, 300)],
    });
    // La base falsa solo actualiza por `id`; la reapertura lo hace por la clave compuesta.
    (base.prisma.stockMonth as { update: unknown }).update = async () => ({});
    return base;
    };

    // ANTES, medido sobre una copia idéntica (reabrir cambia el mes, así que no se puede medir sobre la misma).
    // 500 g × $25 / 1000 g + 300 g × $25 / 1000 g = $12,50 + $7,50 = $20,00, clavado.
    const copia = await new FilamentService(armar().prisma as never, new ConsumoService(armar().prisma as never)).reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);
    expect(copia.avisoDeImpacto.valorDelMes).toBe(20);

    const base = armar();
    const filamento = new FilamentService(base.prisma as never, new ConsumoService(base.prisma as never));

    const antes = await filamento.monthStatus(ORG, '2026-08', AL_CIERRE);
    expect(antes.rollosSinPesar).toBe(0);

    // Se une m1 (origen) dentro de m2 (destino).
    await new MaterialsService(base.prisma as never).unir(ORG, 'm1', { destinoId: 'm2' } as never);

    // DESPUÉS: m2 suma los 2 rollos abiertos pero conserva SOLO su peso (300 g). El de m1 se perdió.
    const despues = await filamento.monthStatus(ORG, '2026-08', AL_CIERRE);
    expect(despues.rollosSinPesar).toBe(1);
    // 300 g × $25 / 1000 g = $7,50: bajó $12,50, el valor del rollo absorbido.
    const reabierto = await filamento.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);
    expect(reabierto.avisoDeImpacto.valorDelMes).toBe(7.5);
  });
});

describe('Re-cerrar un mes no borra un peso en silencio', () => {
  /**
   * ⚠️ La asimetría con los conteos es DELIBERADA. Un conteo perdido se vuelve a
   * tipear mirando el estante; un peso perdido exige volver a poner el rollo en la
   * balanza en el mismo estado, y si ya se consumió un poco ese dato no se puede
   * reconstruir nunca. Por eso: peso que no viene = se conserva; borrarlo es
   * explícito (`null` o `pesoBalanza: null`).
   */
  const pesado = () =>
    cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 700, carreteTipoId: 't1' } }]);
  const base = () => fake({ compras: [compra('e1', 'm1', 2, 40, '2026-08-10')] });

  it('reabrir y re-cerrar SIN mandar pesos los conserva, y el valor del mes no se mueve', async () => {
    const { servicio, conteos, tipos } = base();
    await servicio.closeMonth(ORG, pesado(), AL_CIERRE);
    // 500 g × $20 por rollo de 1000 g = $10,00, clavado.
    expect((await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE)).avisoDeImpacto.valorDelMes).toBe(10);

    tipos[0].gramos = 999; // y el catálogo cambió mientras tanto
    await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1 }]), AL_CIERRE);

    expect(conteoDe(conteos, 'm1')).toMatchObject({
      inUsePesoBalanza: 700,
      inUseCarreteTipoId: 't1',
      inUseCarretePeso: 200,
      inUseGramos: 500,
    });
    expect((await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE)).avisoDeImpacto.valorDelMes).toBe(10);
  });

  it('una casilla que pasa de 1 rollo a 0 se limpia: el peso viejo no reaparece en un re-cierre 0 → 1', async () => {
    const { servicio, conteos } = base();
    await servicio.closeMonth(ORG, pesado(), AL_CIERRE);
    await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);

    await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 0 }]), AL_CIERRE); // sin rollos y sin peso en el cuerpo
    expect(conteoDe(conteos, 'm1')).toMatchObject({ inUse: 0, inUsePesoBalanza: null, inUseCarretePeso: null, inUseGramos: null });

    await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);
    const estado = await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1 }]), AL_CIERRE);

    expect(estado.rollosSinPesar).toBe(1); // el rollo nuevo NO hereda los 500 g del anterior
    expect(conteoDe(conteos, 'm1').inUseGramos).toBeNull();
  });

  it('mandar el peso en null (o pesoBalanza: null) SÍ lo limpia, con su carretePeso y gramos', async () => {
    for (const vacio of [null, { pesoBalanza: null, carreteTipoId: 't1' }]) {
      const { servicio, conteos } = base();
      await servicio.closeMonth(ORG, pesado(), AL_CIERRE);
      await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);

      const estado = await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1, inUsePeso: vacio }]), AL_CIERRE);

      expect(conteoDe(conteos, 'm1')).toMatchObject({
        inUsePesoBalanza: null,
        inUseCarreteTipoId: null,
        inUseCarretePeso: null,
        inUseGramos: null,
      });
      expect(estado.rollosSinPesar).toBe(1);
    }
  });

  it('corregir una balanza sobrescribe la anterior y vuelve a congelar carretePeso y gramos', async () => {
    const { servicio, conteos, tipos } = base();
    await servicio.closeMonth(ORG, pesado(), AL_CIERRE);
    await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);
    tipos[0].gramos = 250;

    await servicio.closeMonth(
      ORG,
      cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 800, carreteTipoId: 't1' } }]),
      AL_CIERRE,
    );

    expect(conteoDe(conteos, 'm1')).toMatchObject({ inUsePesoBalanza: 800, inUseCarretePeso: 250, inUseGramos: 550 });
  });
});

describe('Reabrir muestra lo ya pesado (pesosGuardados) y re-cerrar no mueve un gramo', () => {
  const conCuenta = (id: string, name: string) => ({
    id,
    organizationId: ORG,
    name,
    type: 'PLA',
    brand: 'X',
    color: 'Y',
    status: 'ACTIVE',
    rollGrams: 1000,
    rollPrice: '20',
    _count: { expenses: 0, stockCounts: 0, purchaseLines: 0 },
  });
  const materiales = () => [conCuenta('m1', 'PLA Negro'), conCuenta('m2', 'PLA Blanco')];
  const base = () => fake({ materiales: materiales(), compras: [compra('e1', 'm1', 2, 40, '2026-08-10')] });
  const fila = async (servicio: FilamentService, id: string) =>
    (await servicio.stock(ORG, '2026-08')).find((f) => f.materialId === id)!;

  it('de punta a punta: cerrar con peso → reabrir → la casilla trae su peso → re-cerrar sin tocar nada → el mes no se movió', async () => {
    const { servicio, conteos, tipos } = base();
    await servicio.closeMonth(
      ORG,
      cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 700, carreteTipoId: 't1' } }]),
      AL_CIERRE,
    );
    await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);

    // La pantalla carga el mes reabierto: la casilla pesada trae su peso, la otra y la ficha sin conteo, null.
    const m1 = await fila(servicio, 'm1');
    expect(m1.pesosGuardados).toEqual({ inUse: { pesoBalanza: 700, carreteTipoId: 't1' }, running: null });
    expect((await fila(servicio, 'm2')).pesosGuardados).toEqual({ inUse: null, running: null });

    tipos[0].gramos = 999; // el catálogo cambió mientras el mes estaba abierto
    // El panel re-envía lo sembrado, sin que nadie toque nada.
    await servicio.closeMonth(
      ORG,
      cierre([{ materialId: 'm1', inUse: 1, ...(m1.pesosGuardados.inUse ? { inUsePeso: m1.pesosGuardados.inUse } : {}) }]),
      AL_CIERRE,
    );

    expect(conteoDe(conteos, 'm1')).toMatchObject({ inUseCarretePeso: 200, inUseGramos: 500 });
    // 500 g × $20 / 1000 g = $10,00, clavado: no se movió un gramo.
    expect((await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE)).avisoDeImpacto.valorDelMes).toBe(10);
  });

  it('una casilla con tipo de carrete pero SIN balanza no se pesó: viene null, no un peso en cero', async () => {
    const { servicio } = base();
    await servicio.closeMonth(
      ORG,
      cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: null, carreteTipoId: 't1' } }]),
      AL_CIERRE,
    );
    expect((await fila(servicio, 'm1')).pesosGuardados.inUse).toBeNull();
  });

  it('una balanza SIN tipo de carrete se devuelve tal cual (balanza y carrete null): es un dato, no una ausencia', async () => {
    const { servicio } = base();
    await servicio.closeMonth(
      ORG,
      cierre([{ materialId: 'm1', inUse: 1, inUsePeso: { pesoBalanza: 650, carreteTipoId: null } }]),
      AL_CIERRE,
    );
    expect((await fila(servicio, 'm1')).pesosGuardados.inUse).toEqual({ pesoBalanza: 650, carreteTipoId: null });
  });
});

/**
 * FASE 2 DEL CONTEO RÁPIDO (2026-12-01): un rollo abierto que nadie pesó deja de valer 0.
 * Al cerrar se CONGELAN sus gramos estimados (rollos sin peso × fracción × rollGrams), con
 * la fracción de Configuración de ESE momento (50 % en uso, 15 % por acabarse por defecto).
 * Números clavados a mano: rollo de 1000 g a $20 (una compra de 2 rollos por $40).
 */
describe('El cierre estima y congela los rollos abiertos sin pesar', () => {
  const conCompra = () => [compra('e1', 'm1', 2, 40, '2026-08-10')];

  it('congela los gramos estimados por casilla: 1 en uso → 500 g, 1 por acabarse → 150 g', async () => {
    const { servicio, conteos } = fake({ compras: conCompra() });
    await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1, running: 1 }]), AL_CIERRE);

    expect(conteoDe(conteos, 'm1')).toMatchObject({ inUseGramosEstimados: 500, runningGramosEstimados: 150 });
    // Una ficha sin rollos abiertos no estima nada: null, no 0.
    expect(conteoDe(conteos, 'm2')).toMatchObject({ inUseGramosEstimados: null, runningGramosEstimados: null });
  });

  it('la tarjeta de valor los suma aparte: $10 + $3 = $13 estimados, y siguen contando como sin pesar', async () => {
    const { servicio } = fake({ compras: conCompra() });
    await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1, running: 1 }]), AL_CIERRE);

    const r = await servicio.summary(ORG, '2026-08');
    expect(r.valor).toMatchObject({ sellados: 0, abiertosPesados: 0, abiertosEstimados: 13, total: 13, rollosSinPesar: 2 });
  });

  it('con uno pesado en la casilla estima SOLO el otro', async () => {
    const { servicio, conteos } = fake({ compras: conCompra() });
    await servicio.closeMonth(
      ORG,
      cierre([{ materialId: 'm1', inUse: 2, inUsePeso: { pesoBalanza: 700, carreteTipoId: 't1' } }]),
      AL_CIERRE,
    );
    expect(conteoDe(conteos, 'm1')).toMatchObject({ inUseGramos: 500, inUseGramosEstimados: 500 });
    // 500 g pesados ($10) + 500 g estimados ($10).
    const r = await servicio.summary(ORG, '2026-08');
    expect([r.valor.abiertosPesados, r.valor.abiertosEstimados, r.valor.total]).toEqual([10, 10, 20]);
  });

  it('usa la fracción de Configuración: 40 % y 10 % dan 400 g y 100 g', async () => {
    const { servicio, conteos } = fake({
      compras: conCompra(),
      ajustes: { id: 's', filamentoEstimadoEnUso: 0.4, filamentoEstimadoPorAcabarse: 0.1 },
    });
    await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1, running: 1 }]), AL_CIERRE);
    expect(conteoDe(conteos, 'm1')).toMatchObject({ inUseGramosEstimados: 400, runningGramosEstimados: 100 });
  });

  it('mover el % DESPUÉS de cerrar no cambia el mes; re-cerrarlo sí lo recalcula con el de hoy', async () => {
    const { servicio, conteos, ajustes } = fake({ compras: conCompra() });
    await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1 }]), AL_CIERRE);

    ajustes.fila = { id: 's', filamentoEstimadoEnUso: 0.3, filamentoEstimadoPorAcabarse: 0.15 };
    expect((await servicio.summary(ORG, '2026-08')).valor.abiertosEstimados).toBe(10); // sigue en 500 g
    expect(conteoDe(conteos, 'm1')).toMatchObject({ inUseGramosEstimados: 500 });

    // Reabrir y volver a cerrar es la forma de aplicarle el % nuevo (lo que hará el dueño con noviembre).
    await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);
    await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1 }]), AL_CIERRE);
    expect(conteoDe(conteos, 'm1')).toMatchObject({ inUseGramosEstimados: 300 });
  });

  it('el aviso de reabrir y el inventario de la ganancia ven el MISMO valor que la tarjeta', async () => {
    const { servicio, prisma } = fake({ compras: conCompra() });
    await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1, running: 1 }]), AL_CIERRE);

    // El inventario del último cierre (ConsumoService) también incluye los $13.
    const meses = await new ConsumoService(prisma as never).mesesDeInventario(ORG, { ahora: AL_CIERRE });
    const agosto = meses.find((m) => m.mes === '2026-08')!;
    expect(agosto.abiertos.reduce((s, x) => s + x.valor, 0)).toBe(13);
    expect(agosto.abiertos.filter((x) => x.estimado).map((x) => x.clave)).toEqual(['m1:inUse', 'm1:running']);
    // La fracción con que se estimó viaja como gramos POR ROLLO: si el % cambia entre dos
    // cierres, el consumo lo lee como otra medición (ajuste), no como consumo.
    expect(agosto.abiertos.filter((x) => x.estimado).map((x) => x.gramosPorRolloEstimado)).toEqual([500, 150]);

    const reabierto = await servicio.reopenMonth(ORG, { month: '2026-08' }, AL_CIERRE);
    expect(reabierto.avisoDeImpacto.valorDelMes).toBe(13);
  });

  it('una ficha sin precio no estima valor (y su casilla queda «sin valor» para el consumo)', async () => {
    const { servicio, prisma } = fake(); // sin compras
    await servicio.closeMonth(ORG, cierre([{ materialId: 'm1', inUse: 1 }]), AL_CIERRE);
    const r = await servicio.summary(ORG, '2026-08');
    expect([r.valor.abiertosEstimados, r.valor.sinPrecio]).toEqual([0, 1]);
    const meses = await new ConsumoService(prisma as never).mesesDeInventario(ORG, { ahora: AL_CIERRE });
    expect(meses.find((m) => m.mes === '2026-08')!.abiertos.find((x) => x.clave === 'm1:inUse')).toEqual({
      clave: 'm1:inUse',
      valor: 0,
      presente: true,
      pesado: false,
    });
  });
});
