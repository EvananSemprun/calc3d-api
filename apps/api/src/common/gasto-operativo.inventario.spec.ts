/**
 * INVENTARIO: NADIE SUMA LOS GASTOS DEL NEGOCIO POR FUERA DE `ConsumoService`.
 *
 * La regla de la fase «filamento como inventario»: el filamento le resta al
 * resultado del negocio CUANDO SE CONSUME, no el día que se compra. Quien sabe
 * de consumo es `ConsumoService` (`filament/consumo.service.ts`); todo lector
 * que arme «ingresos − gastos» tiene que pasar por ahí. El riesgo de una regla
 * así es que mañana nazca un lector nuevo con la cuenta vieja
 * (`isInvestment: false` en un `findMany` y `ingresos - gastos`): compila, los
 * tipos no se quejan y el número vuelve a decir otra cosa en otra pantalla.
 * La revisión humana ya falló en este repo con las fechas, el estado de la
 * ficha y el nombre accesible; la salida fue siempre un inventario que recorre
 * el código. Este es ese inventario. Gemelo: `calc3d-web/apps/web/src/lib/
 * gasto-operativo.inventario.spec.ts` (el `Dashboard.tsx` también se recorre).
 *
 * Lo que mira (sin comentarios, y sin los tests):
 *  1. toda LECTURA MÚLTIPLE de la tabla de gastos (`expense.findMany/aggregate/groupBy`);
 *     un `findFirst` busca UNA fila y no suma nada, así que no entra;
 *  2. `isInvestment: false` dentro de un `where` (el filtro de «operativos»);
 *  3. el mismo filtro hecho a mano en JS (`!g.isInvestment`, `=== false`);
 *  4. restas del estilo `ingresos - gastos`.
 *
 * Un hallazgo se PERDONA solo de dos maneras, y las dos dejan rastro:
 *  - el archivo PASA POR `ConsumoService`: llama a alguno de sus métodos
 *    (`consumoEnRango`, `detalleDeRango`, …). Llamar es distinto de mencionar:
 *    un import o un comentario no cuentan.
 *  - está en `EXENCIONES`, que es POR USO (archivo + patrón + trozo de código)
 *    y lleva su razón escrita. Nunca por archivo entero a ciegas.
 *
 * ⚠️ Cada exención tiene que seguir USÁNDOSE: si el código que justificaba
 * desaparece, el test de «exenciones vivas» se pone rojo. Una exención que
 * nadie necesita es un agujero con permiso.
 *
 * ⚠️ `datos-de-caja.ts` está exento a propósito: Caja NO aplica la regla del
 * inventario (decisión del spec, «Quién aplica la regla y quién no»). La plata
 * salió el día que compraste el rollo; restarle el consumo contaría dos veces.
 *
 * ⚠️ Este archivo es un `.spec.ts` y por eso no se recorre.
 *
 * Límites conocidos: el «pasa por ConsumoService» es por ARCHIVO, no por
 * sentencia; y no ve una lectura de gastos hecha por otro camino (`$queryRaw`,
 * o `expenses: { where }` anidado en un `include`). Es el precio de un
 * inventario por texto.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Métodos de `ConsumoService` que cuentan como «pasar por la regla». */
const METODOS_DE_CONSUMO = ['mesesDeInventario', 'tablaPorMes', 'inventarioActual', 'consumoEnRango', 'detalleDeRango'];

/** Quita comentarios para que un «por qué» que menciona la cuenta no cuente como código. */
export function sinComentarios(codigo: string): string {
  return codigo
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[ \t])\/\/.*$/gm, '$1');
}

const PATRONES: { nombre: string; re: RegExp }[] = [
  { nombre: 'lectura de gastos', re: /\bexpense\s*\.\s*(findMany|aggregate|groupBy)\s*\(/g },
  {
    nombre: 'isInvestment: false en un where',
    re: /\bwhere\s*:\s*\{(?:[^{}]|\{[^{}]*\})*?\bisInvestment\s*:\s*false\b/g,
  },
  { nombre: 'filtro de operativos a mano', re: /!\s*\w+\??\.isInvestment\b|\bisInvestment\s*(===|==)\s*false\b/g },
  { nombre: 'resta ingresos - gastos', re: /\b(ingresos?|income|revenue|cobrado)\w*\s*-\s*[\w.]*(gasto|expense)/gi },
];

export interface Exencion {
  /** Sufijo de la ruta (con `/`). */
  archivo: string;
  /** Nombre del patrón que se perdona. */
  patron: string;
  /** Si se da, solo se perdona el hallazgo cuyo código cercano coincide. */
  uso?: RegExp;
  razon: string;
}

export const EXENCIONES: Exencion[] = [
  {
    archivo: 'apps/api/src/filament/consumo.service.ts',
    patron: 'lectura de gastos',
    razon: 'Es el DUEÑO de la regla: acá se lee la compra de filamento (materialId e isInvestment: false) para calcular el consumo.',
  },
  {
    archivo: 'apps/api/src/filament/consumo.service.ts',
    patron: 'isInvestment: false en un where',
    razon: 'Es el DUEÑO de la regla: define qué es una compra de filamento para el resultado.',
  },
  {
    archivo: 'apps/api/src/cash/datos-de-caja.ts',
    patron: 'lectura de gastos',
    razon:
      'Caja NO aplica la regla del inventario (decisión del spec, «Quién aplica la regla y quién no»): ' +
      'la plata salió el día que compraste el rollo y restarle el consumo la contaría dos veces.',
  },
  {
    archivo: 'apps/api/src/filament/filament.service.ts',
    patron: 'lectura de gastos',
    razon:
      'Compras de filamento: «cuánto costaron los rollos» (promedio ponderado, tarjeta, reposición por color). ' +
      'No filtra isInvestment a propósito (ver el comentario de comprasHasta): no arma «ingresos − gastos».',
  },
  {
    archivo: 'apps/api/src/printers/printers.module.ts',
    patron: 'lectura de gastos',
    uso: /category\s*:\s*['"]MAINTENANCE['"]/,
    razon:
      'Suma SOLO el mantenimiento para la tarifa por hora; no es el resultado del negocio. ' +
      'La lectura de recovery() NO está exenta: pasa por ConsumoService.',
  },
  {
    archivo: 'apps/api/src/expenses/expenses.service.ts',
    patron: 'lectura de gastos',
    razon: 'El listado CRUD de Gastos: devuelve las filas tal cual se pagaron, no suma nada.',
  },
  {
    archivo: 'apps/api/src/backup/backup.module.ts',
    patron: 'lectura de gastos',
    razon: 'El respaldo y el CSV exportan las filas crudas; no hacen ninguna cuenta.',
  },
  {
    archivo: 'apps/api/src/reports/reports.module.ts',
    patron: 'lectura de gastos',
    razon:
      'Vuelca las filas a la hoja «Gastos» del Excel. El RESULTADO de la hoja Resumen sale de ' +
      'ResultadoDeOperacionService.',
  },
  {
    archivo: 'apps/api/prisma/import-filamento.mjs',
    patron: 'lectura de gastos',
    razon: 'Script de carga inicial (ensayo por defecto): lee los gastos para VERIFICAR contra el Excel, no calcula el resultado.',
  },
  {
    archivo: 'apps/api/prisma/import-gastos.mjs',
    patron: 'lectura de gastos',
    razon: 'Script de carga inicial (ensayo por defecto): suma lo cargado para VERIFICAR contra el Excel, no calcula el resultado.',
  },
  {
    archivo: 'packages/shared/src/calc/cash.ts',
    patron: 'filtro de operativos a mano',
    razon:
      'Es el motor de CAJA (businessCash): ahí un gasto operativo es plata que salió, y Caja NO aplica la regla ' +
      'del inventario (decisión del spec). Restarle el consumo contaría dos veces.',
  },
  {
    archivo: 'apps/api/src/campaigns/campaigns.module.ts',
    patron: 'lectura de gastos',
    razon:
      'Filtra por campaignId (lo gastado en pauta); una compra de filamento nunca lo lleva. ' +
      'Ver el spec, «El lector de campañas NO está en esta tabla».',
  },
];

export interface Hallazgo {
  archivo: string;
  linea: number;
  patron: string;
  texto: string;
  /** Código desde el hallazgo hacia adelante: sirve para decidir una exención por uso. */
  contexto: string;
}

export function hallazgosEn(archivo: string, codigo: string): Hallazgo[] {
  const limpio = sinComentarios(codigo);
  const lineas = codigo.split(/\r?\n/);
  const res: Hallazgo[] = [];
  for (const p of PATRONES) {
    for (const m of limpio.matchAll(p.re)) {
      const inicio = m.index ?? 0;
      const linea = limpio.slice(0, inicio).split('\n').length;
      res.push({
        archivo,
        linea,
        patron: p.nombre,
        texto: lineas[linea - 1].trim(),
        contexto: limpio.slice(inicio, inicio + 300),
      });
    }
  }
  return res;
}

/** ¿El archivo llama a ConsumoService (no solo lo menciona)? */
export function pasaPorConsumo(codigo: string): boolean {
  const limpio = sinComentarios(codigo);
  return new RegExp(`\\.\\s*(${METODOS_DE_CONSUMO.join('|')})\\s*\\(`).test(limpio);
}

export function exencionDe(h: Hallazgo, exenciones: Exencion[] = EXENCIONES): Exencion | undefined {
  const ruta = h.archivo.replace(/\\/g, '/');
  return exenciones.find(
    (e) => ruta.endsWith(e.archivo) && e.patron === h.patron && (!e.uso || e.uso.test(h.contexto)),
  );
}

/** Lo que el inventario reporta como defecto de un archivo. */
export function infraccionesEn(
  archivo: string,
  codigo: string,
  exenciones: Exencion[] = EXENCIONES,
): Hallazgo[] {
  const paso = pasaPorConsumo(codigo);
  return hallazgosEn(archivo, codigo).filter((h) => !paso && !exencionDe(h, exenciones));
}

function recorrer(dir: string, salida: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) recorrer(p, salida);
    else if (/\.(ts|tsx|mjs|js)$/.test(e.name) && !/\.(spec|test)\.[tj]sx?$/.test(e.name) && !e.name.endsWith('.d.ts')) {
      salida.push(p);
    }
  }
  return salida;
}

const RAIZ = path.resolve(__dirname, '../../../..');
const CARPETAS = ['apps/api/src', 'apps/api/prisma', 'packages/shared/src'];

describe('el detector del inventario (sin esto, un inventario que no ve nada pasaría siempre en verde)', () => {
  it.each([
    ['const gastos = await this.prisma.expense.findMany({ where: { organizationId } });'],
    ['await prisma.expense.aggregate({ _sum: { amount: true } })'],
    ["this.prisma.expense.groupBy({ by: ['category'] })"],
    ['findMany({ where: { organizationId, isInvestment: false } })'],
    ['findMany({\n where: {\n organizationId,\n date: { gte, lte },\n isInvestment: false,\n },\n})'],
    ['const operativos = filas.filter((g) => !g.isInvestment);'],
    ['const operativos = filas.filter((g) => g.isInvestment === false);'],
    ['const utilidad = ingresos - gastosOperativos;'],
    ['const accumulatedProfit = round2(income - operatingExpenses);'],
    ['const neto = resultado.ingresos - resultado.gastosOperativos;'],
  ])('caza %j', (codigo) => {
    expect(hallazgosEn('x.ts', codigo).length).toBeGreaterThan(0);
  });

  it.each([
    ['// antes: const utilidad = ingresos - gastosOperativos'],
    ['/* findMany({ where: { isInvestment: false } }) */ const a = 1;'],
    ['data: { organizationId, amount, isInvestment: false }'], // ESCRIBIR el flag no es leer gastos
    ['const total = ventas - devoluciones;'],
    ['this.prisma.sale.findMany({ where: { organizationId } })'],
    ['isInvestment: g.isInvestment'],
  ])('no se queja de %j', (codigo) => {
    expect(hallazgosEn('x.ts', codigo)).toEqual([]);
  });

  it('un archivo que LLAMA a ConsumoService pasa; uno que solo lo menciona, no', () => {
    const lee = 'const g = await this.prisma.expense.findMany({ where: { organizationId, isInvestment: false } });\n';
    const conLlamada = lee + 'const c = await this.consumo.consumoEnRango(org, null, null);';
    const soloMenciona =
      lee + "import { ConsumoService } from '../filament/consumo.service';\n// this.consumo.consumoEnRango(org)";
    expect(infraccionesEn('a.ts', conLlamada)).toEqual([]);
    expect(infraccionesEn('a.ts', soloMenciona).length).toBeGreaterThan(0);
  });

  it('la exención es POR USO: perdona la lectura del mantenimiento y NO la de otro gasto del mismo archivo', () => {
    const mantenimiento = "prisma.expense.aggregate({ where: { organizationId, category: 'MAINTENANCE' } })";
    const otra = 'prisma.expense.findMany({ where: { organizationId, isInvestment: false } })';
    const f = 'apps/api/src/printers/printers.module.ts';
    expect(infraccionesEn(f, mantenimiento)).toEqual([]);
    expect(infraccionesEn(f, otra).length).toBeGreaterThan(0);
  });

  it('la exención de Caja perdona la lectura de gastos y NO una resta ingresos - gastos escrita ahí adentro', () => {
    const f = 'apps/api/src/cash/datos-de-caja.ts';
    expect(infraccionesEn(f, 'prisma.expense.findMany({ where })')).toEqual([]);
    expect(infraccionesEn(f, 'const utilidad = ingresos - gastosOperativos;').length).toBeGreaterThan(0);
  });

  it('la exención de Caja no se hereda por parecido de nombre ni en otra carpeta', () => {
    expect(
      infraccionesEn('apps/api/src/otra/datos-de-caja-2.ts', 'prisma.expense.findMany({ where })').length,
    ).toBeGreaterThan(0);
    expect(infraccionesEn('apps/api/src/reports/nuevo.ts', 'prisma.expense.findMany({ where })').length).toBeGreaterThan(0);
  });
});

describe('inventario: nadie suma los gastos por fuera de ConsumoService', () => {
  const archivos = CARPETAS.flatMap((c) => {
    const dir = path.join(RAIZ, c);
    return fs.existsSync(dir) ? recorrer(dir) : [];
  });
  const leidos = archivos.map((a) => ({ ruta: path.relative(RAIZ, a), codigo: fs.readFileSync(a, 'utf8') }));

  it('el recorrido ve código (si no, el inventario estaría ciego)', () => {
    expect(archivos.length).toBeGreaterThan(100);
    expect(archivos.some((a) => a.endsWith('consumo.service.ts'))).toBe(true);
    expect(archivos.some((a) => a.endsWith('datos-de-caja.ts'))).toBe(true);
    expect(archivos.some((a) => a.endsWith('resultado-de-operacion.service.ts'))).toBe(true);
  });

  it('ve los lectores que ya existen (sin esto, patrones rotos darían verde sin mirar nada)', () => {
    const todos = leidos.flatMap((f) => hallazgosEn(f.ruta, f.codigo));
    const de = (fin: string) => todos.filter((h) => h.archivo.replace(/\\/g, '/').endsWith(fin));
    expect(de('cash/datos-de-caja.ts').some((h) => h.patron === 'lectura de gastos')).toBe(true);
    expect(
      de('expenses/resultado-de-operacion.service.ts').some((h) => h.patron === 'isInvestment: false en un where'),
    ).toBe(true);
    expect(
      de('expenses/resultado-de-operacion.service.ts').some((h) => h.patron === 'resta ingresos - gastos'),
    ).toBe(true);
    expect(de('printers/printers.module.ts').some((h) => h.patron === 'resta ingresos - gastos')).toBe(true);
  });

  it('ningún lector de gastos escapa de la regla', () => {
    const infracciones = leidos.flatMap((f) => infraccionesEn(f.ruta, f.codigo));
    const informe = infracciones.map((h) => `${h.archivo}:${h.linea} [${h.patron}] ${h.texto}`).join('\n');

    // Si salta: el resultado, la ganancia acumulada y el Excel se arman con
    // `ConsumoService` (consumoEnRango / detalleDeRango). Si de verdad este
    // lector NO debe aplicar la regla (como Caja), se agrega a EXENCIONES con su razón.
    expect(informe).toBe('');
  });

  it('cada exención sigue USÁNDOSE (una que nadie necesita es un agujero con permiso)', () => {
    const todos = leidos.flatMap((f) => hallazgosEn(f.ruta, f.codigo));
    const huerfanas = EXENCIONES.filter((e) => !todos.some((h) => exencionDe(h, [e]))).map(
      (e) => `${e.archivo} [${e.patron}]`,
    );
    expect(huerfanas).toEqual([]);
  });

  it('toda exención trae su razón escrita', () => {
    for (const e of EXENCIONES) expect(e.razon.trim().length).toBeGreaterThan(30);
  });
});
