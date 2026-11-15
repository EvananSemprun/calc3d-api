# El filamento es inventario — Plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el filamento se reste del resultado cuando se consume y no el día que se compra, con todo número derivado de algo registrado.

**Architecture:** La regla es una función pura en `packages/shared` que los tres lectores de resultado llaman y Caja no. No se toca ni se reescribe ningún dato existente: la compra se sigue guardando igual. Lo único que se agrega a la base son las casillas del peso de los rollos empezados y el catálogo de tipos de carrete.

**Tech Stack:** NestJS + Prisma (PostgreSQL), React + Vite, `packages/shared` con decimal.js. Jest en la API, vitest en el panel.

**Spec:** [`docs/superpowers/specs/2026-11-13-filamento-como-inventario-design.md`](../specs/2026-11-13-filamento-como-inventario-design.md)

## Global Constraints

- **Ante la falta de un dato, vale 0 y se avisa; nunca se estima.** Es la regla que manda sobre cualquier duda que este plan no cubra.
- `FRACCIONES_DE_ROLLO` se **borra**. Ninguna fracción de rollo se infiere.
- Dinero con decimal.js, base USD. Porcentajes como fracción.
- `packages/shared` se edita **solo en `calc3d-api`**; `calc3d-web` lo trae con `pnpm sync:shared`. `SHARED_VERSION` y el `version` del `package.json` suben a la par en los dos repos.
- Caja (`apps/api/src/cash/datos-de-caja.ts`) **no cambia en nada**. Es el control de aceptación.
- La respuesta de la API cambia de forma → el despliegue va **API primero, panel después**.
- Textos de cara al usuario en español, en «tú».

## Review Focus

Cinco cosas que el spec implica y que ninguna tarea ejercitaría sola. Cada una tiene su test asignado abajo:

1. **Peso en balanza menor que el carrete** → gramos negativos. Debe rechazarse, no valer negativo. (Tarea 1)
2. **Una ficha que se unió a otra entre dos meses** (la fase (h) permite unir): su clave de rollo desaparece y el ajuste la leería como «dejó de estar pesada», inventando un pico de consumo. (Tarea 2)
3. **Un mes sin conteo en el medio**: el inventario inicial del mes siguiente tiene que salir del último cierre anterior, no de 0. (Tarea 2)
4. **`rollGrams` en 0** → división por cero en el costo por gramo. (Tarea 1)
5. **Peso mayor que rollo lleno + carrete**: material que no cabe en el rollo. Se avisa y se guarda igual; no se recorta en silencio. (Tarea 4)

---

## Mapa de archivos

| Archivo | Responsabilidad |
|---|---|
| `packages/shared/src/calc/valor-inventario.ts` | **Modificar.** PMP por ficha y valor del inventario. Se le borra `FRACCIONES_DE_ROLLO`. |
| `packages/shared/src/calc/consumo-de-filamento.ts` | **Crear.** Consumo y ajuste mes a mes. |
| `apps/api/prisma/migrations/<ts>_peso_de_rollos_abiertos/` | **Crear.** Casillas de peso en `StockCount` y modelo `TipoDeCarrete`. |
| `apps/api/src/filament/filament.service.ts` | **Modificar.** El cierre congela los gramos y avisa los sin pesar; la reapertura avisa qué se mueve. |
| `apps/api/src/filament/consumo.service.ts` | **Crear.** Arma los meses y llama a la función pura. Lo usan la API y el panel. |
| `apps/api/src/settings/` + `calc3d-web/apps/web/src/pages/Settings.tsx` | **Modificar.** Catálogo de tipos de carrete con su peso. |
| `calc3d-web/apps/web/src/features/filament/StockTab.tsx` | **Modificar.** Casilla «Peso en balanza (g)» y selector de carrete por rollo abierto. |
| `apps/api/src/printers/printers.module.ts:154` | **Modificar.** `accumulatedProfit` aplica la regla. |
| `apps/api/src/reports/reports.module.ts:92` | **Modificar.** El Excel aplica la regla. |
| `apps/api/src/expenses/expenses.controller.ts` | **Modificar.** Endpoint nuevo del resultado de la operación. |
| `calc3d-web/apps/web/src/pages/Dashboard.tsx:171` | **Modificar.** Deja de calcular; consume el endpoint. |
| `calc3d-web/apps/web/src/features/filament/AnalisisTab.tsx` | **Modificar.** Tabla de consumo por mes. |
| `apps/api/src/common/gasto-operativo.inventario.spec.ts` | **Crear.** Barrido en la API. |
| `calc3d-web/apps/web/src/lib/gasto-operativo.inventario.spec.ts` | **Crear.** Barrido en el panel. |

---

## Task 1: PMP y valor del inventario

**Files:**
- Modify: `packages/shared/src/calc/valor-inventario.ts`
- Test: `packages/shared/src/calc/valor-inventario.spec.ts`

**Interfaces:**
- Produces:
```ts
export interface CompraParaPromedio { materialId: string; amount: number; quantity: number | null; date: Date }
/** PMP del rollo por ficha, solo con compras ANTERIORES a `hasta`. Excluye amount<=0 y quantity<=0. */
export function promedioPorFicha(compras: CompraParaPromedio[], hasta: Date): Map<string, number>

export interface RolloPesado { pesoEnBalanza: number; pesoDelCarrete: number }
export interface FichaValorizable {
  materialId: string;
  sealed: number;
  abiertosSinPesar: number;
  pesados: RolloPesado[];
  promedioDelRollo: number | null;
  gramosDelRollo: number;
}
export interface ValorDelInventario {
  sellados: number; abiertosPesados: number; total: number;
  rollosSinPesar: number; sinPrecio: number;
}
export function valorDelInventario(fichas: FichaValorizable[]): ValorDelInventario
```

- [ ] **Step 1: Borrar `FRACCIONES_DE_ROLLO` y sus tests**

Borrar la constante y todo test que la use. La cabecera del módulo explica hoy la convención de fracciones: reescribirla diciendo que un rollo empezado vale lo que pesa o no vale, y por qué (la regla del dueño, citada en el spec).

- [ ] **Step 2: Escribir los tests de `promedioPorFicha`**

```ts
it('promedia por rollo: $40 por 2 rollos y $22 por 1 dan $20,67', …)
it('NO promedia precios unitarios: ese camino daría $21,00 y está mal', …)
it('el rollo regalado no entra: una compra en $0 no baja el promedio', …)
it('una compra sin cantidad no entra: no infla el costo por rollo', …)
it('corta en la fecha: una compra posterior a `hasta` no cuenta', …)
it('una ficha sin ninguna compra válida no aparece en el mapa', …)
```

El primero fija la semántica exacta: `suma(amount) / suma(quantity)`, no el promedio de los precios unitarios.

- [ ] **Step 3: Correr y ver que fallan**

Run: `cd packages/shared && npx jest valor-inventario`
Expected: FAIL, `promedioPorFicha is not a function`.

- [ ] **Step 4: Implementar `promedioPorFicha`**

El precedente de la exclusión del $0 está en `filament-type-price.ts`; citarlo en el comentario.

- [ ] **Step 5: Escribir los tests de `valorDelInventario`**

```ts
it('un rollo sellado vale el promedio entero', …)
it('un rollo pesado vale (balanza − carrete) × promedio / gramosDelRollo', …)
it('un rollo abierto sin pesar vale 0 y suma a rollosSinPesar', …)
it('una ficha sin promedio no vale 0: sus rollos van a sinPrecio', …)
// Review Focus 1
it('balanza menor que el carrete: el rollo vale 0 y cuenta como sin pesar, nunca negativo', …)
// Review Focus 4
it('gramosDelRollo en 0: el rollo vale 0 y cuenta como sin pesar, sin dividir por cero', …)
```

- [ ] **Step 6: Correr, implementar `valorDelInventario`, correr otra vez**

Run: `cd packages/shared && npx jest valor-inventario`
Expected: PASS, y ningún test menciona ya `FRACCIONES_DE_ROLLO`.

- [ ] **Step 7: Subir `SHARED_VERSION` y commitear**

```bash
git add packages/shared/src/calc/valor-inventario.ts packages/shared/src/calc/valor-inventario.spec.ts packages/shared/src/version.ts packages/shared/package.json
git commit -m "feat(inventario): el rollo vale lo que pagaste y lo que pesa, no una fracción inventada"
```

---

## Task 2: Consumo y ajuste mes a mes

**Files:**
- Create: `packages/shared/src/calc/consumo-de-filamento.ts`
- Test: `packages/shared/src/calc/consumo-de-filamento.spec.ts`
- Modify: `packages/shared/src/index.ts` (exportarlo)

**Interfaces:**
- Consumes: nada de la Tarea 1 en tiempo de ejecución; los valores llegan ya calculados.
- Produces:
```ts
/** Un rollo abierto identificado por ficha + casilla: `${materialId}:inUse` o `:running`. */
export interface RolloDelMes { clave: string; valor: number; pesado: boolean }
export interface MesDeInventario { mes: string; compras: number; sellados: number; abiertos: RolloDelMes[] }
export interface ConsumoDelMes { mes: string; compras: number; inventarioFinal: number; consumo: number; ajuste: number }
export function consumoPorMes(meses: MesDeInventario[]): ConsumoDelMes[]
```

La fórmula, que los tests no determinan sola:

```
inventarioFinal = sellados + suma(abiertos.valor)
ajuste          = Σ valor_N  de los rollos pesados en N y NO en N−1
                − Σ valor_N−1 de los rollos pesados en N−1 y NO en N
consumo         = inventarioFinal_{N−1} + compras_N − inventarioFinal_N + ajuste_N
```

- [ ] **Step 1: Escribir los tests**

```ts
it('sin cambio de medición el ajuste es 0 y el consumo es inicial + compras − final', …)
it('un rollo que pasa de sin pesar a pesado: el ajuste lo cancela y el consumo no baja', …)
it('un rollo que pasa de pesado a sin pesar: el ajuste lo cancela y NO aparece un pico de consumo', …)
it('el primer mes arranca con inventario inicial 0', …)
// Review Focus 2
it('un rollo cuya clave desaparece (su ficha se unió a otra) no genera ajuste', …)
// Review Focus 3
it('con un mes sin conteo en el medio, el siguiente parte del último cierre anterior, no de 0', …)
// La igualdad que el spec pone como prueba de que la regla está bien
it('la suma de los consumos es compras totales − inventario final, con cualquier mezcla de pesados', …)
```

⚠️ El de la clave que desaparece es el que importa: una ficha unida con «Unir con otra ficha…» deja de existir, y sin este test el mes siguiente mostraría un pico de consumo que nunca ocurrió. La clave de un rollo cuya ficha ya no está **se ignora en los dos lados del ajuste**.

- [ ] **Step 2: Correr y ver que fallan**

Run: `cd packages/shared && npx jest consumo-de-filamento`
Expected: FAIL, módulo inexistente.

- [ ] **Step 3: Implementar `consumoPorMes` y exportarlo desde `index.ts`**

- [ ] **Step 4: Correr y ver que pasan**

- [ ] **Step 5: Validar el test de la igualdad rompiéndolo**

Cambiar el signo del `ajuste` en la implementación. Tiene que compilar y poner en rojo los tests del ajuste **y** el de la igualdad. Restaurar con una copia `cp`, **nunca con `git checkout --`**.

- [ ] **Step 6: Subir `SHARED_VERSION` y commitear**

---

## Task 3: Las casillas del peso y el catálogo de carretes

**Files:**
- Modify: `apps/api/prisma/schema.prisma` (`StockCount`, modelo nuevo `TipoDeCarrete`)
- Create: `apps/api/prisma/migrations/<ts>_peso_de_rollos_abiertos/migration.sql`
- Modify: `packages/shared/src/schemas/stock.ts` (los campos nuevos en el contrato)

**Interfaces:**
- Produces: en `StockCount`, dos juegos de cuatro columnas anulables —`inUse*` y `running*`:
  `pesoBalanza Int?`, `carreteTipoId String?`, `carretePeso Int?`, `gramos Int?`.
  Modelo `TipoDeCarrete { id, organizationId, nombre String, gramos Int }`.

- [ ] **Step 1: Escribir el schema y generar la migración**

Los cuatro campos por casilla existen porque el spec (decisión 10) exige poder explicar el número sin depender de una configuración que puede haber cambiado: **la balanza, el tipo elegido, el peso que se usó y los gramos resultantes**.

Run: `pnpm exec prisma migrate diff --from-schema-datasource --to-schema-datamodel --script`

- [ ] **Step 2: Comprobar que la migración es aditiva**

Expected: solo `ALTER TABLE ... ADD COLUMN` anulables y `CREATE TABLE "TipoDeCarrete"`. **Ni un `NOT NULL` sin default, ni un `DROP`.**

- [ ] **Step 3: Aplicarla contra la base local y correr la suite**

Run: `pnpm prisma:migrate && cd apps/api && npx jest`
Expected: PASS, sin cambios de comportamiento todavía.

- [ ] **Step 4: Commitear**

---

## Task 4: El cierre pesa, congela y avisa

**Files:**
- Modify: `apps/api/src/filament/filament.service.ts` (`closeMonth:279`, `reopenMonth:340`)
- Test: `apps/api/src/filament/cierre-con-peso.spec.ts` (crear)

**Interfaces:**
- Consumes: `valorDelInventario`, `promedioPorFicha` (Tarea 1).
- Produces: `StockMonthStatus` gana `rollosSinPesar: number`; `reopenMonth` devuelve además `avisoDeImpacto: { gananciaAcumulada: number; reposicionAfectada: boolean }`.

- [ ] **Step 1: Escribir los tests**

```ts
it('al cerrar, los gramos de cada rollo pesado quedan guardados', …)
it('al cerrar, el peso del carrete usado queda guardado: cambiarlo después NO mueve el mes', …)
it('cuenta los rollos abiertos sin pesar y los devuelve en rollosSinPesar', …)
it('un rollo sin tipo de carrete elegido cuenta como sin pesar aunque tenga balanza', …)
// Review Focus 5
it('un peso mayor que rollo lleno + carrete se guarda igual, y se avisa; no se recorta', …)
it('reabrir un mes dice cuánto se mueve la ganancia acumulada antes de re-cerrar', …)
```

El de congelar es el que prueba la decisión 10: guardar el conteo, cambiar el `gramos` del `TipoDeCarrete`, volver a leer el mes y comprobar que **no se movió**.

- [ ] **Step 2: Correr, implementar, correr**

Run: `cd apps/api && npx jest cierre-con-peso`

- [ ] **Step 3: Validar el test del congelado rompiéndolo**

Hacer que `closeMonth` no guarde `carretePeso` y lea el del catálogo al vuelo. Tiene que compilar y poner ese test en rojo.

- [ ] **Step 4: Commitear**

---

## Task 5: Configuración → tipos de carrete

**Files:**
- Modify: `apps/api/src/settings/` (CRUD de `TipoDeCarrete`)
- Modify: `calc3d-web/apps/web/src/pages/Settings.tsx`
- Test: `apps/api/src/settings/tipos-de-carrete.spec.ts`

**Interfaces:**
- Consumes: el modelo `TipoDeCarrete` (Tarea 3).
- Produces: `GET/POST/PATCH/DELETE /settings/carretes` → `{ id, nombre, gramos }[]`.

- [ ] **Step 1: Escribir los tests de la API**

```ts
it('crea un tipo de carrete con su peso en gramos', …)
it('no deja borrar un tipo que algún conteo ya usó: ese mes quedaría sin poder explicarse', …)
it('un tipo de otra organización no se ve ni se puede editar', …)   // IDOR
it('el mismo tipo SÍ se alcanza desde su propia organización', …)   // hermano alcanzable
```

El segundo protege la decisión 10: el conteo guarda el peso congelado, pero el **nombre** del tipo tiene que seguir existiendo para poder decir de dónde salió.

- [ ] **Step 2: Correr, implementar, correr**

- [ ] **Step 3: La pantalla, con su test**

```ts
it('lista los tipos con su peso y deja agregar uno', …)
it('avisa que cambiar un peso no toca los meses ya cerrados', …)
```

Ese aviso es la decisión 10 dicha en voz alta: sin él, el dueño cambia un número y no sabe qué pasó con su historia.

- [ ] **Step 4: Commitear en los dos repos** (API primero)

---

## Task 6: Stock del mes — la casilla del peso y el selector de carrete

**Files:**
- Modify: `calc3d-web/apps/web/src/features/filament/StockTab.tsx`
- Modify: `apps/api/src/filament/filament.controller.ts` (aceptar los campos nuevos al guardar el conteo)
- Test: `calc3d-web/apps/web/src/features/filament/StockTab.peso.spec.tsx`

**Interfaces:**
- Consumes: `GET /settings/carretes` (Tarea 5); los campos de `StockCount` (Tarea 3).

**Es el corazón de la decisión 3: sin esta pantalla no se puede pesar nada.**

- [ ] **Step 1: Escribir los tests**

```ts
it('cada rollo «En uso» y «Por acabarse» tiene una casilla «Peso en balanza (g)»', …)
it('al escribir el peso pregunta «¿En qué carrete está?» con los tipos y «Sin carrete»', …)
it('si la compra dice «con carrete» viene preseleccionado el carrete de esa marca', …)
it('si la compra dice «recarga» viene preseleccionado el carrete reutilizable', …)
it('si la compra no lo dice NO hay nada preseleccionado: hay que elegirlo', …)
it('lo elegido se ofrece igual el mes siguiente, sin volver a preguntar', …)
it('un rollo sin peso o sin carrete queda marcado como «sin pesar», visible antes de cerrar', …)
it('el botón de cerrar el mes dice cuántos rollos empezados quedan sin pesar', …)
```

⚠️ El quinto es el que más importa y el que es tentador «mejorar»: con `isRefill` en `null` en **58 de 71** compras, la preselección va a estar vacía casi siempre. **Eso no es un error.** Rellenarla con una suposición es exactamente lo que este diseño saca.

- [ ] **Step 2: Correr, implementar, correr**

Run: `cd calc3d-web && npx vitest run StockTab.peso`

- [ ] **Step 3: Validar rompiendo**

Preseleccionar «con carrete» cuando la compra no dice nada. Tiene que compilar y poner el quinto test en rojo.

- [ ] **Step 4: Commitear**

---

## Task 7: La regla en la API — ganancia acumulada y Excel

**Files:**
- Create: `apps/api/src/filament/consumo.service.ts`
- Modify: `apps/api/src/printers/printers.module.ts:120-170`
- Modify: `apps/api/src/reports/reports.module.ts:92`
- Test: `apps/api/src/filament/consumo.service.spec.ts`, `apps/api/src/printers/ganancia-con-inventario.spec.ts`

**Interfaces:**
- Consumes: `consumoPorMes`, `valorDelInventario`, `promedioPorFicha`.
- Produces:
```ts
class ConsumoService {
  /** Los meses con conteo, ya valuados, más lo comprado en el mes abierto. */
  mesesDeInventario(organizationId: string): Promise<MesDeInventario[]>
  /** Lo que hay hoy en el estante: último cierre + compras posteriores. */
  inventarioActual(organizationId: string): Promise<number>
  /** El consumo que hay que restar en un rango: solo meses cerrados enteros adentro. */
  consumoEnRango(organizationId: string, desde: Date | null, hasta: Date | null): Promise<{ consumo: number; filamentoEnEstante: number }>
}
```

- [ ] **Step 1: Escribir el test de la ganancia acumulada con los números del spec**

```ts
it('la ganancia acumulada sube exactamente el inventario de hoy', …)
it('agosto $1.253,00 · septiembre $55,00 · octubre $99,44, y noviembre abierto $0,00', …)
it('la suma de los consumos es compras − inventario final + Σ ajustes', …)
// ⚠️ CORREGIDO EL 15/11: NO es «la igualdad que no caduca» — caduca. Los
// términos de inventario se telescopian y dejan `+ Σ ajustes`, así que sin ese
// término solo se cumple mientras ningún rollo cambie de estado de medición
// (hoy, que no hay ninguno pesado). Lo encontró la Tarea 2 al implementarla, y
// la decisión 9 del spec ya lo anticipaba. El Σ ajustes del test se calcula
// desde las ENTRADAS: leerlo de la salida haría que un signo invertido cumpla
// la igualdad igual. Ver `consumo-de-filamento.spec.ts`, que ya lo fija así.
it('Caja no cambia: datos-de-caja devuelve lo mismo antes y después', …)
```

⚠️ Los montos del spec son de una medición del 13/11 y **el dueño carga datos todos los días**. Fijar en el test la **igualdad**, y los montos solo en un escenario armado a mano.

- [ ] **Step 2: Correr, implementar `ConsumoService`, cablear los dos lectores, correr**

Run: `cd apps/api && npx jest consumo.service ganancia-con-inventario datos-de-caja`

- [ ] **Step 3: Validar rompiendo**

Hacer que `accumulatedProfit` ignore el inventario. Tiene que compilar y poner en rojo los tests de ganancia **sin tocar** los de Caja.

- [ ] **Step 4: Correr la suite entera de la API y commitear**

Run: `cd apps/api && npx jest`

---

## Task 8: El Dashboard deja de calcular

**Files:**
- Modify: `apps/api/src/expenses/expenses.controller.ts` (endpoint nuevo)
- Modify: `calc3d-web/apps/web/src/pages/Dashboard.tsx:165-180`
- Test: `apps/api/src/expenses/resultado-de-operacion.spec.ts`, `calc3d-web/apps/web/src/pages/Dashboard.resultado.spec.tsx`

**Interfaces:**
- Consumes: `ConsumoService.consumoEnRango` (Tarea 7).
- Produces: `GET /expenses/resultado?desde&hasta` →
```ts
{ ingresos: number; gastosOperativos: number; utilidad: number;
  filamentoEnEstante: number; mesesCompletos: string[]; tramosSueltos: boolean }
```

- [ ] **Step 1: Escribir los tests de la API**

```ts
it('un rango que cubre meses cerrados enteros cuenta su consumo', …)
it('un rango de diez días no prorratea: cuenta 0 de filamento y marca tramosSueltos', …)
it('el total coincide con /printers/recovery para el rango «todo»', …)
```

El tercero es el que cierra el anti-objetivo de las dos ganancias.

- [ ] **Step 2: Correr, implementar el endpoint, correr**

- [ ] **Step 3: Escribir el test del panel**

```ts
it('«Resultado de la operación» muestra lo que manda el servidor, no una cuenta propia', …)
it('con tramos sueltos aparece la línea que explica qué no se contó', …)
```

- [ ] **Step 4: `pnpm sync:shared`, implementar el panel, correr vitest**

Run: `cd calc3d-web && pnpm sync:shared && npx vitest run Dashboard`

- [ ] **Step 5: Validar rompiendo**

Dejar en `Dashboard.tsx` el viejo `ingresos - gastosOperativos`. Tiene que compilar y poner en rojo el primer test del panel.

- [ ] **Step 6: Commitear en los dos repos** (API primero)

---

## Task 9: La tabla por mes en Filamento → Análisis

**Files:**
- Modify: `apps/api/src/filament/filament.controller.ts` (exponer `mesesDeInventario`)
- Modify: `calc3d-web/apps/web/src/features/filament/AnalisisTab.tsx`
- Test: `calc3d-web/apps/web/src/features/filament/AnalisisTab.consumo.spec.tsx`

**Interfaces:**
- Consumes: `ConsumoDelMes[]` (Tarea 2) vía `ConsumoService` (Tarea 7).

- [ ] **Step 1: Escribir los tests del panel**

```ts
it('muestra una fila por mes con compras, inventario, consumo y ajuste', …)
it('el ajuste va en su PROPIA fila, nunca sumado al consumo', …)
it('un mes con ajuste distinto de 0 explica por qué, nombrando cuántos rollos cambiaron de medición', …)
it('el mes abierto dice cuánto se compró y que sigue en el estante, sin inventar consumo', …)
```

- [ ] **Step 2: Correr, implementar, correr**

- [ ] **Step 3: Commitear**

---

## Task 10: Los dos barridos

**Files:**
- Create: `apps/api/src/common/gasto-operativo.inventario.spec.ts`
- Create: `calc3d-web/apps/web/src/lib/gasto-operativo.inventario.spec.ts`

**Interfaces:**
- Consumes: nada. Son tests que leen el código fuente, como `estado-de-ficha.inventario.spec.ts`.

- [ ] **Step 1: Escribir el barrido de la API**

Caza sumas de gastos que no pasan por `ConsumoService`: `isInvestment: false` en un `findMany`/`aggregate`, y restas del estilo `ingresos - gastos`. Exime `datos-de-caja.ts` **por uso y con su razón escrita** (Caja no aplica la regla, decisión del spec), y exime los `.spec.ts`.

Con sus propios tests de lo que caza y de lo que deja pasar — la primera versión del barrido del panel en la fase (h) tenía los escapes de regex mal y **pasaba en verde sin mirar nada**.

- [ ] **Step 2: Comprobar que caza de verdad**

Volver a poner `const utilidad = ingresos - gastosOperativos` en `Dashboard.tsx` y ver el barrido del panel en rojo, nombrando archivo:línea. Restaurar con copia.

- [ ] **Step 3: Escribir el barrido del panel, misma comprobación**

- [ ] **Step 4: Correr las dos suites enteras y commitear**

Run: `cd apps/api && npx jest` y `cd calc3d-web/apps/web && npx vitest run`

---

## Antes de dar la fase por terminada

- Las dos suites enteras, corridas y vistas, no reportadas.
- `pnpm -r lint` y `tsc` limpios en los dos repos.
- La igualdad `compras − inventario = suma de consumos` verde contra una **copia** de producción, no contra la base de producción.
- `CLAUDE.md` de los dos repos al día: la regla nueva, el barrido nuevo y por qué Caja está exenta.
- **Nada de push.** El respaldo y el OK del dueño van antes, y el push ES el despliegue.
