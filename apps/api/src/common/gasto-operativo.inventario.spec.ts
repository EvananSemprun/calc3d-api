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
 *  4. restas del estilo `ingresos - gastos`, con escalas, paréntesis, `-=` o decimal.js
 *     (`.minus()` y su alias `.sub()`), contra gast/expense/egreso/costo/salida/compra.
 *
 * Un hallazgo se PERDONA solo de dos maneras, y las dos dejan rastro:
 *  - el BLOQUE (método o función) donde está el hallazgo PASA POR
 *    `ConsumoService`: llama a alguno de sus métodos (`consumoEnRango`,
 *    `detalleDeRango`, …). Llamar es distinto de mencionar: un import o un
 *    comentario no cuentan. ⚠️ Es por BLOQUE y no por archivo: con el pase por
 *    archivo, un lector infractor escrito en OTRO método de `printers.module.ts`
 *    (que llama a ConsumoService en `recovery()`) pasaba en verde, justo donde
 *    más probable es que nazca.
 *  - está en `EXENCIONES`, que es POR USO (archivo + patrón + trozo de código)
 *    y lleva su razón escrita. **Nunca por archivo entero a ciegas**, y eso ya no es
 *    una promesa de la cabecera: `uso` es OBLIGATORIO y hay un test que lo exige.
 *    Hasta el 16/11 cinco de las trece exenciones no lo tenían — o sea que eran por
 *    archivo + patrón a ciegas, justo lo que este párrafo prometía no hacer.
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
 * LÍMITES CONOCIDOS (lo que este barrido NO ve; no es un barrido total):
 *  - El bloque se delimita por TEXTO (líneas que abren un método/función con
 *    hasta 2 espacios de sangría): un método escrito con otro estilo se funde con
 *    el anterior. Dentro de un bloque que sí llama a ConsumoService, un segundo
 *    lector infractor del MISMO método pasa (no se mira sentencia por sentencia).
 *  - No ve una lectura de gastos por otro camino: `$queryRaw`, `expenses: { where }`
 *    anidado en un `include`, ni un servicio que le pida las filas a otro. El acceso por
 *    ÍNDICE (`prisma['expense']`) SÍ se ve desde el 16/11.
 *  - No ve una resta cuyos operandos tengan otros nombres (`cobrado - egresos`
 *    se cubre en parte; `a - b` con `const a = ingresos` no).
 *  - No ve una resta escrita SIN espacio antes del `-` (`ingresos-gastos`): ese espacio
 *    se exige porque sin él el guion de un kebab-case entra como resta (medido:
 *    `factura-de-la-compra`). El repo formatea con prettier, así que una resta real
 *    siempre lo lleva.
 *  - `consumo.service.ts` está exento entero: es el dueño de la regla.
 *  - Las exenciones por uso miran la llamada entera (lecturas) o SU LÍNEA (el resto).
 *  - **Qué se recorre**: solo `apps/api/src`, `apps/api/prisma` y `packages/shared/src`, y nada
 *    llamado `*.spec.ts` / `*.test.ts`. Un lector nuevo fuera de esas tres carpetas es
 *    INVISIBLE para este barrido — está dicho acá para que no se lea como cobertura total.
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
  {
    // ⚠️ El acceso por ÍNDICE (`this.prisma['expense'].findMany`) lo nombró la
    // re-revisión del 15/11 y la ronda siguiente **ni lo cubrió ni lo declaró**, que es
    // lo peor de las dos opciones: la cabecera prometía ver las lecturas y no veía esta.
    nombre: 'lectura de gastos',
    re: /(?:\bexpense|\[\s*['\"]expense['\"]\s*\])\s*\.\s*(findMany|aggregate|groupBy)\s*\(/g,
  },
  {
    nombre: 'isInvestment: false en un where',
    // `!true` es `false` escrito de otra forma, y también lo había nombrado la re-revisión.
    re: /\bwhere\s*:\s*\{(?:[^{}]|\{[^{}]*\})*?\bisInvestment\s*:\s*(?:false\b|!\s*true\b)/g,
  },
  {
    nombre: 'filtro de operativos a mano',
    re: /!\s*\w+\??\.isInvestment\b|\bisInvestment\s*(===|==)\s*false\b|\bisInvestment\s*(!==|!=)\s*true\b/g,
  },
  {
    nombre: 'resta ingresos - gastos',
    // Sin `\b` al principio: así también entra `totalCobrado` o `p.totalGastado`. Sinónimos: egreso, costo, salida.
    // ⚠️ `venta` está en la lista porque es EL nombre que usa el código de este repo
    // (`Dashboard.tsx`, `printers.module.ts`, `resultado-de-operacion.service.ts`) y
    // `vendid` NO matchea «ventas»: medido el 15/11, `return ventas - gastos;` en un
    // método nuevo de `printers.module.ts` pasaba el barrido en VERDE 31/31.
    // El tramo `[-+]` del medio ve las restas con escalas (`ingresos - x - gastos`) y las
    // sumas de por medio (`ventas + abonos - gastos`); el `\(?` ve `ingresos - (gastos + 1)`.
    // ⚠️ `compra`/`comprad` entraron el 16/11 por el MISMO argumento con el que entró
    // `venta`, aplicado al otro operando: `comprado` es el nombre que usa
    // `consumo.service.ts` para lo gastado en filamento, y `ventas - comprado` /
    // `ingresos - compras` pasaban en verde.
    // ⚠️ EL `-` EXIGE UN ESPACIO ANTES, y no es cosmetica: sin eso el guion de un
    // kebab-case entra como resta. Medido al agregar `compra`: el import
    // `'../common/factura-de-la-compra'` se denunciaba como `factura - compra`. El repo
    // formatea con prettier, asi que una resta real siempre lleva sus espacios; una
    // escrita como `ingresos-gastos` no se ve, y queda declarado arriba.
    re: /(ingreso|income|revenue|cobrad|vendid|venta|factur)\w*(?:\s+[-+]\s*[\w.]{1,40}){0,4}?\s+-\s*\(?\s*[\w.]*(gast|expense|egreso|costo|salida|compra|comprad)/gi,
  },
  {
    // La API cuenta con decimal.js, así que la resta se puede escribir sin el operador.
    // ⚠️ `sub` es un ALIAS EXACTO de `minus` en decimal.js, y en este repo toda la
    // plata es decimal.js: cubrir uno y no el otro es no cubrir nada.
    nombre: 'resta ingresos - gastos con decimal.js',
    re: /(ingreso|income|revenue|cobrad|vendid|venta|factur)\w*\s*\)?\s*\.\s*(?:minus|sub)\s*\(\s*\w*\(?\s*[\w.]*(gast|expense|egreso|costo|salida|compra|comprad)/gi,
  },
  {
    // `neto -= gastos` no tiene la raíz a la izquierda del `-`, así que ningún patrón
    // de arriba lo ve. Acá el operando izquierdo no se mira: lo que delata la resta es
    // qué se le está restando.
    nombre: 'resta acumulada (x -= gastos)',
    re: /-=\s*\(?\s*[\w.]*(gast|expense|egreso|costo|salida|compra|comprad)/gi,
  },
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
    uso: /materialId\s*:\s*\{\s*not\s*:\s*null/,
    razon: 'Es el DUEÑO de la regla: acá se lee la compra de filamento (materialId e isInvestment: false) para calcular el consumo.',
  },
  {
    archivo: 'apps/api/src/filament/consumo.service.ts',
    patron: 'isInvestment: false en un where',
    uso: /materialId/,
    razon: 'Es el DUEÑO de la regla: define qué es una compra de filamento para el resultado.',
  },
  {
    archivo: 'apps/api/src/cash/datos-de-caja.ts',
    patron: 'lectura de gastos',
    uso: /findMany\(\{\s*where\s*\}\)/,
    razon:
      'Caja NO aplica la regla del inventario (decisión del spec, «Quién aplica la regla y quién no»): ' +
      'la plata salió el día que compraste el rollo y restarle el consumo la contaría dos veces.',
  },
  {
    archivo: 'apps/api/src/filament/filament.service.ts',
    patron: 'lectura de gastos',
    uso: /materialId\s*:\s*\{\s*not\s*:\s*null/,
    razon:
      'Compras de filamento (materialId no nulo): «cuánto costaron los rollos» (promedio ponderado, tarjeta, reposición ' +
      'por color). No filtra isInvestment a propósito (ver el comentario de comprasHasta): no arma «ingresos − gastos».',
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
    uso: /linkInclude/,
    razon: 'El listado CRUD de Gastos: devuelve las filas tal cual se pagaron, no suma nada.',
  },
  {
    archivo: 'apps/api/src/backup/backup.module.ts',
    patron: 'lectura de gastos',
    uso: /where\s*:\s*\{\s*organizationId\s*\}/,
    razon: 'El respaldo y el CSV exportan las filas crudas; no hacen ninguna cuenta.',
  },
  {
    archivo: 'apps/api/src/reports/reports.module.ts',
    patron: 'lectura de gastos',
    uso: /material\s*:\s*true/,
    razon:
      'Vuelca las filas a la hoja «Gastos» del Excel. El RESULTADO de la hoja Resumen sale de ' +
      'ResultadoDeOperacionService.',
  },
  {
    archivo: 'apps/api/prisma/import-filamento.mjs',
    patron: 'lectura de gastos',
    uso: /materialId\s*:\s*\{\s*not\s*:\s*null/,
    razon: 'Script de carga inicial (ensayo por defecto): lee los gastos para VERIFICAR contra el Excel, no calcula el resultado.',
  },
  {
    archivo: 'apps/api/prisma/import-gastos.mjs',
    patron: 'lectura de gastos',
    uso: /_sum\s*:\s*\{\s*amount\s*:\s*true\s*\}/,
    razon: 'Script de carga inicial (ensayo por defecto): suma TODO el ledger para VERIFICAR contra el Excel, no calcula el resultado.',
  },
  {
    // ⚠️ El segundo lector del MISMO script, y necesita su propia exención: al pasar
    // la de arriba a ser POR USO, este dejó de estar perdonado y el barrido lo nombró
    // (`import-gastos.mjs:73`). Es exactamente lo que el `uso` viene a hacer visible.
    archivo: 'apps/api/prisma/import-gastos.mjs',
    patron: 'lectura de gastos',
    uso: /component\s*:\s*\{\s*name/,
    razon:
      'Mismo script: suma los gastos de UN insumo por su nombre para verificar que la fila del Excel ya estaba ' +
      'cargada antes de saltarla. No arma «ingresos − gastos».',
  },
  {
    archivo: 'packages/shared/src/calc/cash.ts',
    patron: 'filtro de operativos a mano',
    uso: /payer !== 'EXTERNAL_LENDER'/,
    razon:
      'Es el motor de CAJA (businessCash): ahí un gasto operativo es plata que salió, y Caja NO aplica la regla ' +
      'del inventario (decisión del spec). Restarle el consumo contaría dos veces.',
  },
  {
    archivo: 'apps/api/src/campaigns/campaigns.module.ts',
    patron: 'lectura de gastos',
    uso: /campaignId\s*:\s*\{\s*not\s*:\s*null\s*\}|id\s*:\s*\{\s*in\s*:\s*ids\s*\}/,
    razon:
      'Filtra por campaignId o por los ids de los gastos gestionados de una campaña (lo gastado en pauta); una compra ' +
      'de filamento nunca lo lleva. Ver el spec, «El lector de campañas NO está en esta tabla».',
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

/**
 * El código que una exención por uso puede mirar: para una LECTURA (`expense.findMany(`) es la llamada entera,
 * hasta su paréntesis de cierre; para el resto, **lo que queda de SU línea**. Con un recorte fijo, un lector
 * infractor pegado a uno exento heredaba su permiso por mirar el código del vecino.
 *
 * ⚠️ Eran 300 caracteres también para lo que no es una lectura, y eso ya era un agujero latente: un segundo
 * hallazgo escrito dentro de esos 300 caracteres heredaba el permiso del primero. No mordía solo porque
 * ninguna exención con `uso` era de un patrón que no fuera lectura — y la de `cash.ts` ahora lo es.
 */
function contextoDe(limpio: string, inicio: number, coincidencia: string): string {
  if (!coincidencia.endsWith('(')) {
    const fin = limpio.indexOf('\n', inicio);
    return limpio.slice(inicio, fin === -1 ? limpio.length : fin);
  }
  let nivel = 1;
  let i = inicio + coincidencia.length;
  while (i < limpio.length && nivel > 0) {
    if (limpio[i] === '(') nivel++;
    else if (limpio[i] === ')') nivel--;
    i++;
  }
  return limpio.slice(inicio, i);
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
        contexto: contextoDe(limpio, inicio, m[0]),
      });
    }
  }
  return res;
}

const LLAMA_A_CONSUMO = new RegExp('\\.\\s*(' + METODOS_DE_CONSUMO.join('|') + ')\\s*\\(');

/** ¿Esta línea ABRE un método o una función (sangría 0-2)? Los `if (` y compañía no cuentan. */
const ABRE_BLOQUE =
  /^ {0,2}(?:export\s+)?(?:(?:async|private|public|protected|static|readonly)\s+)*(?:function\s+)?(?!(?:if|for|while|switch|return|catch|else|await|throw|new|const|let|var)\b)[A-Za-z_$][\w$]*\s*(?:<[^>]*>)?\(|^(?:export\s+)?const\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?\(/;

/** El texto del método/función que contiene la línea `linea` (1-based): desde su apertura hasta la apertura siguiente. */
export function bloqueDe(codigo: string, linea: number): string {
  const lineas = sinComentarios(codigo).split('\n');
  let ini = linea - 1;
  while (ini > 0 && !ABRE_BLOQUE.test(lineas[ini])) ini--;
  let fin = linea;
  while (fin < lineas.length && !ABRE_BLOQUE.test(lineas[fin])) fin++;
  return lineas.slice(ini, fin).join('\n');
}

/** ¿El bloque que contiene esta línea LLAMA a ConsumoService (no solo lo menciona)? */
export function bloquePasaPorConsumo(codigo: string, linea: number): boolean {
  return LLAMA_A_CONSUMO.test(bloqueDe(codigo, linea));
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
  return hallazgosEn(archivo, codigo).filter(
    (h) => !bloquePasaPorConsumo(codigo, h.linea) && !exencionDe(h, exenciones),
  );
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
    // ⚠️ Los cuatro que el barrido NO veía, medidos sobre los archivos reales el 15/11.
    // `ventas` es EL nombre que usa el código y `vendid` no lo matchea: en un método nuevo de
    // `printers.module.ts`, `return ventas - gastos;` pasaba en VERDE 31/31.
    ['    return ventas - gastos;'],
    ['const utilidadDeLaPantalla = ventas - gastosOperativos;'],
    ['const neto = ventas + abonos - gastos;'],
    ['const x = ingresos - diseno - gastos;'],
    ['const x = ingresos - (gastos + 1);'],
    ['const x = D(ingresos).minus(gastos);'],
    ['const x = totalCobrado.minus(D(totalGastado));'],
    // ⚠️ Las seis que una ronda de revisión inyectó en archivos REALES, compilando, con
    // el barrido en 40/40 VERDE. Dos de ellas ya las había nombrado la re-revisión anterior.
    ['const x = D(ingresos).sub(gastos);'],
    ['const x = ventas - comprado;'],
    ['const x = ingresos - compras;'],
    ["const g = await this.prisma['expense'].findMany({ where: { organizationId } });"],
    ['findMany({ where: { organizationId, isInvestment: !true } })'],
    ['const operativos = filas.filter((g) => g.isInvestment !== true);'],
    ['let neto = ingresos;\\nneto -= gastos;'],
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

  it('el pase es por BLOQUE: llamar a ConsumoService en un método NO perdona a un lector infractor de OTRO método del mismo archivo', () => {
    const archivo = [
      'export class Servicio {',
      '  async recovery(org: string) {',
      '    const c = await this.consumo.consumoEnRango(org, null, null);',
      '    const g = await this.prisma.expense.findMany({ where: { organizationId: org, isInvestment: false } });',
      '    return c;',
      '  }',
      '',
      '  async otroLector(org: string, ingresos: number) {',
      '    const g = await this.prisma.expense.findMany({ where: { organizationId: org, isInvestment: false } });',
      '    return ingresos - g.length;',
      '  }',
      '}',
    ].join('\n');

    const infracciones = infraccionesEn('apps/api/src/x/servicio.ts', archivo);
    // Todo lo de `recovery` pasa; nada de `otroLector` (lectura, isInvestment: false) se salva.
    expect(infracciones.length).toBeGreaterThan(0);
    expect(infracciones.every((h) => h.linea >= 9)).toBe(true);
    expect(infracciones.map((h) => h.patron)).toEqual(
      expect.arrayContaining(['lectura de gastos', 'isInvestment: false en un where']),
    );
  });

  it('un `if (` no abre un bloque: la llamada a ConsumoService dentro de un if sigue siendo del mismo método', () => {
    const archivo = [
      'class S {',
      '  async m(org: string) {',
      '    if (org) {',
      '      await this.consumo.consumoEnRango(org, null, null);',
      '    }',
      '    return this.prisma.expense.findMany({ where: { organizationId: org, isInvestment: false } });',
      '  }',
      '}',
    ].join('\n');

    expect(infraccionesEn('apps/api/src/x/s.ts', archivo)).toEqual([]);
  });

  it.each([
    ['const neto = totalCobrado - totalGastado;'],
    ['const neto = p.totalCobrado - p.totalGastado;'],
    ['const x = ingresosDelMes - egresosDelMes;'],
    ['const x = vendido - costoOperativo;'],
  ])('un renombre no evade el barrido: %j', (codigo) => {
    expect(hallazgosEn('x.ts', codigo).length).toBeGreaterThan(0);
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

  /**
   * ⚠️ El `uso` de un patrón que NO es una lectura mira SOLO lo que queda de su línea.
   * Con los 300 caracteres que había, un hallazgo escrito ARRIBA del que se quiso
   * perdonar heredaba el permiso por alcanzar a leer el código del vecino.
   */
  it('una exención que no es de una lectura no se hereda desde la línea de al lado', () => {
    const codigo = [
      'const otro = (e: Gasto) => !e.isInvestment;',
      "const operativo = (e: Gasto) => !e.isInvestment && e.payer !== 'EXTERNAL_LENDER' && !e.fromInvoice;",
    ].join('\n');

    const infracciones = infraccionesEn('packages/shared/src/calc/cash.ts', codigo);
    expect(infracciones.map((h) => h.linea)).toEqual([1]); // el de la línea 2 sigue exento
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

  // ⚠️ Sin esto, la cabecera promete «nunca por archivo entero a ciegas» y nada lo
  // sostiene: una exención sin `uso` perdona TODO hallazgo de ese patrón en el archivo,
  // incluido uno que nazca mañana al lado del que se quiso perdonar.
  it('toda exención es POR USO (ninguna perdona el archivo entero)', () => {
    expect(EXENCIONES.filter((e) => !e.uso).map((e) => `${e.archivo} [${e.patron}]`)).toEqual([]);
  });
});
