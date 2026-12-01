# Conteo rápido de filamento — Fase 1: plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Contar el filamento del mes de a una ficha por vez en el teléfono, sugerir descontinuar las fichas sin uso, avisar el cierre el último día del mes y empezar a guardar cuándo un encargo quedó listo/entregado.

**Architecture:**
- **shared** (en `calc3d-api/packages/shared`) recibe tres funciones puras: fichas sin uso, recordatorio del último día y fechas del encargo.
- **API:** `GET /filament/summary` expone `sinUso`, y `Order` gana `readyAt`/`deliveredAt` con una migración aditiva.
- **Web:** el modo rápido es una ruta nueva (`/filament/stock/rapido`) que comparte el **mismo borrador local y el mismo cierre** que la pantalla de casillas. Para eso se sacan primero de `StockTab.tsx` el borrador, el armado del cierre y los componentes reutilizables.

**Tech Stack:**
- API: NestJS + Prisma + Jest.
- shared: Zod + decimal.js + Jest.
- Web: React + Vite + TanStack Query + Vitest + Testing Library.

**Spec:** `calc3d-api/docs/superpowers/specs/2026-11-30-conteo-rapido-filamento-design.md` (Fase 1).

## Global Constraints

- UI, errores y comentarios en español, con **tuteo**.
- «Hoy» y «este mes» en **hora de Venezuela**:
  - API: `businessDateKey(now)`, con `now` como parámetro.
  - Panel: `todayKey()`.
- `Expense.date` es una fecha de negocio y se lee con `toISOString().slice(0,10)`. `Material.createdAt` es un instante y se lee con `businessDateKey`.
- shared se edita **solo** en `calc3d-api/packages/shared`. Después:
  - en `calc3d-web` correr `pnpm sync:shared` y `pnpm test:shared`;
  - subir `SHARED_VERSION` y el `version` del `package.json` a **0.109.0** en los dos repos.
- El cierre sigue siendo `POST /filament/stock/close`, permitido desde el último día del mes (`canCloseMonth`). No se adelanta.
- El modo rápido NO crea un segundo borrador:
  - usa la clave `filament:stock:draft:AAAA-MM` y el formato `Borrador` actual;
  - solo agrega el campo opcional `respondidas`;
  - un borrador viejo, sin ese campo, se sigue leyendo.
- Cambia la forma de una respuesta (`summary.sinUso`): se despliega **primero la API** y después el panel.
- Commit por tarea en `main` de cada repo. **Nunca push**: un push despliega. Antes del push de la API, `pg_dump` y OK del dueño.
- Toda guarda nueva se valida **rompiéndola**: la mutación tiene que compilar y poner en rojo al menos un test. Restaurar con `cp` y verificar con `diff -q`, **nunca con `git checkout --`**.
- Antes de cerrar, en los dos repos:
  - `pnpm -r lint`, `pnpm test:shared`, la suite completa del paquete tocado y `pnpm -r build`.

## Review Focus

1. **Un borrador escrito en la pantalla de casillas y seguido en el modo rápido (y al revés).** Se ven los mismos números y los pesos ya escritos no se pierden. Cubierto en la Tarea 5.
2. **Cerrar desde el modo rápido manda exactamente lo mismo que la pantalla de casillas.** Incluye todas las fichas (las agotadas y las de fuera del conteo, en 0) y los pesos sembrados re-enviados tal cual. Cubierto en la Tarea 4 con un test del armado del cierre compartido.
3. **El último día del mes, con el mes anterior también sin cerrar.** El aviso tiene que pedir los dos meses y no esconder el más viejo. Cubierto en la Tarea 2.
4. **Un encargo que vuelve atrás o se cancela.** Las fechas no quedan diciendo «entregado» de algo que no se entregó. Un cancelado conserva `readyAt`, porque el filamento se gastó igual. Cubierto en la Tarea 3.
5. **Una ficha creada hace poco, o con una compra en el borde de la ventana de 3 meses.** No se sugiere descontinuarla, y el borde es inclusivo. Cubierto en la Tarea 1.

## Decisiones de ejecución (rulings)

- **No existe un endpoint para crear una ficha suelta.** Las fichas nacen al registrar una compra o al recibir una factura. Por eso «¿Hay algún rollo que no esté en la lista?» ofrece dos cosas:
  - **Reactivar** una ficha agotada, descontinuada o solo para pedido especial: `PATCH /materials/:id/status` → `ACTIVE`, y la ficha se suma al final.
  - Un enlace **«Es un filamento nuevo: regístralo como compra»** a `/filament/compras`.
  - El spec decía `FichaDialog`, pero ese diálogo solo edita fichas existentes. Si esto está mal, el costo es sumar un endpoint de alta en otra tarea.
- **El modo rápido salta las fichas `exhausted`** (agotadas el mes pasado y sin compras), igual que la tabla. Esas fichas aparecen en la lista de la pregunta final, donde se pueden reactivar.
- **El orden de las tarjetas** es el de la tabla: el mismo agrupado por color, aplanado.

---

### Task 1: Fichas sin uso (shared + API)

**Files:**
- Create: `calc3d-api/packages/shared/src/calc/fichas-sin-uso.ts`
- Create: `calc3d-api/packages/shared/src/calc/fichas-sin-uso.spec.ts`
- Modify: `calc3d-api/packages/shared/src/index.ts` (exportar)
- Modify: el tipo `FilamentSummary` (shared, donde se declara) para agregarle `sinUso`
- Modify: `calc3d-api/apps/api/src/filament/filament.service.ts` (`summary`)
- Modify: `calc3d-api/apps/api/src/filament/filament.service.spec.ts`
- Modify: `calc3d-api/packages/shared/src/version.ts` y `package.json` → `0.109.0`

**Interfaces:**
- Produces:
  ```ts
  interface FichaParaSinUso {
    id: string;
    status: MaterialStatus;
    creadaEl: string; // 'AAAA-MM-DD'
  }
  interface CompraParaSinUso {
    materialId: string;
    date: string; // 'AAAA-MM-DD'
  }
  fichasSinUso(
    mes: string,
    fichas: FichaParaSinUso[],
    rollosPorFicha: Record<string, number>,
    compras: CompraParaSinUso[],
  ): string[] // ids
  ```
  - `FilamentSummary.sinUso: { materialId: string; name: string; brand: string | null; color: string | null }[]`.
  - Es `[]` si el mes no está cerrado.

- [ ] **Step 1: Write the failing tests.** Archivo `fichas-sin-uso.spec.ts`, con `mes = '2026-11'`. La ventana empieza el `'2026-09-01'`.
  - `sugiere una ACTIVE con 0 rollos y la última compra el 2026-08-31`: devuelve el id.
  - `no sugiere si compró el 2026-09-01 (borde inclusivo)`: `[]`.
  - `no sugiere si tiene rollos`: `rollosPorFicha[id] = 1` da `[]`.
  - `una ficha ausente de rollosPorFicha cuenta como 0`: devuelve el id.
  - `no sugiere DISCONTINUED ni SOLO_PEDIDO_ESPECIAL`: `[]`.
  - `no sugiere una ficha creada el 2026-09-15 aunque nunca se compró`: `[]`.
  - `sugiere una ficha creada el 2026-08-31 que nunca se compró`: devuelve el id.
  - `lanza con un mes inválido '2026-13'`.
- [ ] **Step 2:** `pnpm test:shared -- fichas-sin-uso`. Esperado: FAIL (no existe).
- [ ] **Step 3: Implementar.** La ventana empieza en `monthStart(previousMonth(previousMonth(mes)))` y se compara contra el día como texto. Reusar `previousMonth` y `monthStart` de `calc/stock.ts`.
- [ ] **Step 4:** `pnpm test:shared -- fichas-sin-uso`. Esperado: PASS.
- [ ] **Step 5: Test del servicio, en `filament.service.spec.ts`.**
  - `summary de un mes cerrado trae sinUso con nombre, marca y color`.
  - `summary de un mes abierto trae sinUso vacío`.
  - Los dos usan el mock existente de ese spec. Ver rojo primero.
- [ ] **Step 6: Conectar en `summary`.**
  - `creadaEl = businessDateKey(m.createdAt)`.
  - `date = c.date.toISOString().slice(0,10)` sobre `comprasDelPromedio`. Ya trae todas las compras hasta fin de mes; las de inversión también cuentan.
  - `rollosPorFicha` sale de `actual`.
  - Subir la versión a 0.109.0.
- [ ] **Step 7:** `pnpm test:shared` y `cd apps/api; pnpm test -- filament`. Esperado: PASS.
- [ ] **Step 8: Mutación.** Cambiar `>=` por `>` en el borde: tiene que tumbar el test del borde. Restaurar con `cp` y verificar con `diff -q`.
- [ ] **Step 9: Peso del mes anterior en la fila.**
  - `StockCountRow` gana `gramosPrevios: { inUse: number | null; running: number | null } | null`.
  - Sale de `ant.inUseGramos` y `ant.runningGramos` en `stock()`, con el mismo `ant` que `carretesPrevios`.
  - Es `null` si el mes anterior no está cerrado o la ficha no estaba en él.
  - Test en `filament.service.spec.ts`: `stock trae los gramos congelados del mes anterior` y su hermano `null con el anterior abierto`.
- [ ] **Step 10: Commit** `feat(filamento): fichas sin uso en el resumen y peso previo en el conteo`.

### Task 2: Recordatorio el último día del mes (shared)

**Files:**
- Modify: `calc3d-api/packages/shared/src/calc/stock.ts` (`conteoDeStockPendiente`, `ConteoPendiente`)
- Modify: `calc3d-api/packages/shared/src/calc/stock.spec.ts`

**Interfaces:**
- `ConteoPendiente` gana `alCierre: boolean`:
  - `true` = el pendiente es el **mes en curso** y hoy es su último día;
  - `meses` cuenta de `ultimoCerrado` (excluido) a `mes` (incluido), como hoy.
- La firma no cambia.

- [ ] **Step 1: Failing tests**, con `ultimoCerrado = '2026-10'`:
  - `el último día del mes en curso avisa ese mes`: hoy `'2026-11-30'` da `{ mes: '2026-11', meses: 1, alCierre: true }`.
  - `el día anterior al último no avisa nada`: hoy `'2026-11-29'` da `null`.
  - `al día siguiente sigue la regla de siempre`: hoy `'2026-12-01'` da `{ mes: '2026-11', meses: 1, alCierre: false }`.
  - `el último día con el mes anterior también sin cerrar cuenta los dos`: `ultimoCerrado '2026-09'`, hoy `'2026-11-30'` da `{ mes: '2026-11', meses: 2, alCierre: true }`.
  - `con el mes en curso ya cerrado el último día, no avisa`: `ultimoCerrado '2026-11'`, hoy `'2026-11-30'` da `null`.
  - `febrero bisiesto`: hoy `'2028-02-29'` con `ultimoCerrado '2028-01'` da `alCierre: true`.
  - Los tests existentes reciben `alCierre: false` donde comparan el objeto entero.
- [ ] **Step 2:** Ver rojo.
- [ ] **Step 3: Implementar.** Si `hoy === monthCloseDay(hoy.slice(0,7))` y el último cerrado es anterior al mes en curso, el mes pendiente es el en curso. Si no, sigue la lógica actual.
- [ ] **Step 4:** Ver verde con `pnpm test:shared`.
- [ ] **Step 5: Mutación.** Quitar la rama del último día: tiene que tumbar al menos 3 tests.
- [ ] **Step 6: Commit** `feat(filamento): el recordatorio de conteo llega el último día del mes`.

### Task 3: Fechas del encargo (shared + Prisma + API)

**Files:**
- Create: `calc3d-api/packages/shared/src/calc/fechas-del-encargo.ts` y su `.spec.ts`
- Modify: `calc3d-api/apps/api/prisma/schema.prisma` (`Order.readyAt DateTime?`, `Order.deliveredAt DateTime?`)
- Create: la migración `calc3d-api/apps/api/prisma/migrations/20261130100000_fechas_del_encargo/migration.sql`, aditiva y nullable, sin backfill
- Modify: `calc3d-api/apps/api/src/orders/orders.module.ts` (`create`, `update`)
- Modify: `calc3d-api/apps/api/src/orders/orders.service.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  interface FechasDelEncargo {
    readyAt: Date | null;
    deliveredAt: Date | null;
  }
  fechasDelEncargo(nuevo: OrderStatus, actuales: FechasDelEncargo, ahora: Date): FechasDelEncargo
  ```
- Reglas:
  - `QUOTED`, `CONFIRMED` o `IN_PRODUCTION` dejan las dos en `null`.
  - `READY` da `readyAt = actuales.readyAt ?? ahora` y `deliveredAt = null`.
  - `DELIVERED` da `readyAt = actuales.readyAt ?? ahora` y `deliveredAt = actuales.deliveredAt ?? ahora`.
  - `CANCELLED` conserva `readyAt` y pone `deliveredAt = null`.
  - El `switch` es exhaustivo con `never`.

- [ ] **Step 1: Failing tests (shared).** Uno por regla, más:
  - `pasar a DELIVERED de nuevo no mueve la fecha ya guardada`;
  - `DELIVERED → IN_PRODUCTION borra las dos`;
  - `CANCELLED desde DELIVERED conserva readyAt y borra deliveredAt`.
- [ ] **Step 2:** Rojo, implementar, verde.
- [ ] **Step 3: Failing tests (API, `orders.service.spec.ts`).**
  - `crear un encargo en DELIVERED fija readyAt y deliveredAt`.
  - `actualizar a READY fija readyAt`.
  - `actualizar sin status no toca las fechas`: el `data` del `update` no trae ninguna de las dos claves.
  - `actualizar al mismo estado no mueve la fecha`.
  - `update` lee las fechas actuales de la fila que devuelve `ensureOwned`.
- [ ] **Step 4: Schema y migración.** Escribir la migración a mano (`ALTER TABLE "Order" ADD COLUMN "readyAt" TIMESTAMP(3), ADD COLUMN "deliveredAt" TIMESTAMP(3);`) y correr `pnpm prisma:generate`. Aplicarla en local con `pnpm prisma:migrate` sin interacción (ver la memoria del entorno).
- [ ] **Step 5: Conectar.**
  - `create`: `...fechasDelEncargo(dto.status ?? 'QUOTED', { readyAt: null, deliveredAt: null }, new Date())`.
  - `update`: solo `if (dto.status && dto.status !== actual.status)`.
- [ ] **Step 6:** Correr `pnpm test -- orders` y `pnpm test:shared`. Esperado: verde.
- [ ] **Step 7: Mutación.** Borrar la guarda `dto.status !== actual.status`: tiene que tumbar el test «al mismo estado».
- [ ] **Step 8: Commit** `feat(encargos): guardar cuándo quedó listo y cuándo se entregó`.
- [ ] **Step 9: Documentar** en `calc3d-api/CLAUDE.md`, en la sección de Filamento:
  - `sinUso`, `alCierre`, las fechas del encargo y su regla;
  - que la migración es aditiva y que antes del push va `pg_dump`.
  - Commit `docs: fase 1 del conteo rápido`.

### Task 4: Sacar de `StockTab` lo que comparte con el modo rápido (web, refactor)

**Files:**
- Create: `calc3d-web/apps/web/src/features/filament/borrador.ts`. Lleva `Borrador` (con `respondidas?: string[]`), `leerBorrador`, `guardarBorrador`, `borrarBorrador`, `claveDeBorrador(month)`, `partesDe`, `CERO` y `armarCierre`.
- Create: `calc3d-web/apps/web/src/features/filament/borrador.spec.ts`
- Create: `calc3d-web/apps/web/src/features/filament/Muestra.tsx`, `PesoDelRollo.tsx` y `Contador.tsx`, movidos tal cual
- Modify: `calc3d-web/apps/web/src/features/filament/StockTab.tsx` (usarlos; borrar las copias)
- Primero `pnpm sync:shared` (trae 0.109.0) y `pnpm test:shared`.

**Interfaces:**
- Produces:
  ```ts
  armarCierre(
    filas: StockCountRow[],
    draft: Record<string, Partes>,
    pesos: PesosEscritos,
    carretes: TipoDeCarrete[],
  ): StockMonthCloseDto['counts']
  ```
  - Es el cuerpo actual de `cerrarMes`, sin el diálogo.
  - `guardarBorrador(clave, valores, pesos, reopenedAt, respondidas?)`: sin `respondidas`, conserva las que ya había en el almacenamiento.

- [ ] **Step 1: Failing tests (`borrador.spec.ts`).**
  - `armarCierre manda una fila por ficha, también las que no se tocaron, en 0`.
  - `armarCierre solo manda el peso de una casilla escrita`.
  - `un borrador viejo sin respondidas se lee igual`.
  - `guardar sin respondidas conserva las que ya había`.
  - `un borrador de otra reapertura se descarta`: el comportamiento actual, mudado.
- [ ] **Step 2:** Mover el código, sin cambiar el comportamiento, salvo `respondidas`.
- [ ] **Step 3:** Correr `pnpm test` (todos los `StockTab.*.spec.tsx` siguen verdes sin tocarlos) y `pnpm lint`.
- [ ] **Step 4: Commit** `refactor(filamento): el borrador y el cierre del conteo en su propio módulo`.

### Task 5: Pantalla «Contar una por una» (web)

**Files:**
- Create: `calc3d-web/apps/web/src/features/filament/respuestas.ts` (puro) y `respuestas.spec.ts`
- Create: `calc3d-web/apps/web/src/features/filament/ConteoRapido.tsx` y `ConteoRapido.spec.tsx`
- Modify: `calc3d-web/apps/web/src/App.tsx`. Agregar `<Route path="/filament/stock/rapido" …>` **antes** de cualquier ruta paramétrica.
- Modify: `calc3d-web/apps/web/src/pages/Filament.tsx` (página contenedora, si hace falta)

**Interfaces:**
- Produces:
  ```ts
  type Respuesta =
    | 'igual'
    | 'igual-mas-recibidos'
    | 'cero'
    | 'uno-sellado'
    | 'uno-en-uso'
    | 'uno-por-acabarse';
  partesDeRespuesta(r: Respuesta, fila: StockCountRow): Partes
  fichasDelConteoRapido(filas: StockCountRow[]): StockCountRow[]
  ```
  - `fichasDelConteoRapido` deja las fichas con `entraEnConteo(status)` y `!exhausted`, en el orden de la tabla.
  - `cambiosFrenteAlAnterior(filas, draft)` devuelve `{ fila, antes: Partes | null, ahora: Partes }[]`, solo las distintas.
- Pantalla:
  - Lee `?mes=` y lo valida como `StockTab`.
  - Una tarjeta por ficha, con:
    - `Muestra`, el nombre y la marca;
    - el progreso «N de M»;
    - «Cerró {mes anterior}: 2 sin abrir · 1 en uso» (o «No estaba en el conteo de {mes}»);
    - «Entraron N rollos este mes», si `received`;
    - «Pesado el mes pasado: X g», desde `gramosPrevios` (Tarea 1), por casilla y solo si no es null.
  - Botones de un toque:
    - «Igual que el mes pasado» (si hay `previous`);
    - «Igual + N sin abrir que entraron» (si `received` y `previous`);
    - «Se acabó (0)», «1 sin abrir», «1 en uso», «1 por acabarse», «Otro…».
  - «Otro…» muestra los tres `Contador` y `PesoDelRollo` para las casillas abiertas, con «Listo».
  - Cada respuesta escribe en el borrador **compartido**: partes, la ficha en `respondidas` y los pesos solo si se usó «Otro…». Después avanza.
  - **«Igual…» NO copia pesos.** Atrás y Saltar están siempre. Una ficha ya respondida se ve marcada con lo elegido.
  - Mes cerrado: la pantalla dice que está cerrado y enlaza a la tabla. No deja contar.
  - Botones de al menos 44 px de alto, de una columna a 390 px; foco visible y `aria-label`.

- [ ] **Step 1: Failing tests (`respuestas.spec.ts`).**
  - `igual copia previous`.
  - `igual-mas-recibidos suma received a sealed`.
  - `cero da todo 0`.
  - Los tres «uno-*» dan exactamente esa casilla en 1 y el resto en 0.
  - `fichasDelConteoRapido saca DISCONTINUED, SOLO_PEDIDO_ESPECIAL y exhausted`.
  - `cambiosFrenteAlAnterior omite las iguales y trata previous null como 0`.
- [ ] **Step 2: Failing tests (`ConteoRapido.spec.tsx`).** Con los hooks mockeados como en `StockTab.*.spec.tsx`:
  - `muestra la primera ficha con lo que cerró el mes pasado`.
  - `tocar «1 en uso» guarda en el borrador y pasa a la siguiente`: leer `localStorage` con la clave del mes.
  - `«Igual que el mes pasado» no aparece si no hay previous`.
  - `«Igual» no copia el peso guardado`.
  - `lo escrito en la tabla aparece como la respuesta de esa ficha` (Review Focus 1).
  - `Atrás vuelve a la ficha anterior con su respuesta marcada`.
  - `un mes cerrado no deja contar`.
- [ ] **Step 3:** Rojo, implementar, verde. Correr `pnpm test -- filament` y `pnpm lint`.
- [ ] **Step 4: Mutación.** Que «Igual» copie el peso: tiene que tumbar el test.
- [ ] **Step 5: Commit** `feat(filamento): contar el stock de a una ficha (modo rápido)`.

### Task 6: Final del conteo: rollo que falta, resumen, cerrar y descontinuar (web)

**Files:**
- Create: `calc3d-web/apps/web/src/features/filament/SugerirDescontinuar.tsx` y su `.spec.tsx`
- Modify: `ConteoRapido.tsx` y `ConteoRapido.spec.tsx`
- Modify: `StockTab.tsx` (mostrar `SugerirDescontinuar` en el mes cerrado)

**Interfaces:**
- Consumes: `summary.sinUso` (Tarea 1), `useSetMaterialStatusBatch`, `useSetMaterialStatus`, `useCloseStockMonth`, `armarCierre` (Tarea 4) y `cambiosFrenteAlAnterior` (Tarea 5).
- Produces: `<SugerirDescontinuar month={string} />`.
  - Lee `useFilamentSummary(month).sinUso`.
  - No dibuja nada si viene vacío.
  - Si no: «Estas N fichas no se usan desde hace 3 meses. ¿Descontinuarlas?», con casillas marcadas, un botón «Descontinuar (k)» que llama al lote con `DISCONTINUED`, y un aviso de éxito o error con `notify`.

Flujo al terminar la última tarjeta:
1. **«¿Hay algún rollo que no esté en la lista?»**
   - «No, seguir» lleva al resumen.
   - «Sí» abre una lista buscable con las fichas que no tuvieron tarjeta (agotadas, descontinuadas, solo pedido especial). Tocar una:
     - si su estado no es `ACTIVE`, la pasa a `ACTIVE` (`useSetMaterialStatus`);
     - la suma al final de las tarjetas y vuelve al conteo en esa ficha.
   - Debajo, el enlace «Es un filamento nuevo: regístralo como compra» a `/filament/compras`.
2. **Resumen:**
   - las fichas de `cambiosFrenteAlAnterior` (antes → ahora) y «N sin cambios» colapsado;
   - las fichas sin responder: «Quedan N sin responder: se guardan como están en el borrador», con «Ir a la primera».
   - «Guardar y cerrar» usa `armarCierre` y `useCloseStockMonth`, con la misma confirmación de texto que `StockTab`. Si `!estado.canClose`, el botón queda deshabilitado con «Podrás cerrar desde el DD/MM» (`monthCloseDay`).
3. **Tras cerrar con éxito:**
   - se borra el borrador;
   - se muestra «Listo: {mes} cerrado», con `<SugerirDescontinuar month>` y el enlace «Ver el stock del mes».

- [ ] **Step 1: Failing tests (`SugerirDescontinuar.spec.tsx`).**
  - `no dibuja nada con sinUso vacío`.
  - `lista las fichas con casillas marcadas`.
  - `desmarcar una la saca del lote`: el mock del lote recibe solo los ids marcados con `DISCONTINUED`.
- [ ] **Step 2: Failing tests (`ConteoRapido.spec.tsx`).**
  - `al final pregunta por rollos que faltan`.
  - `reactivar una descontinuada la pasa a ACTIVE y la agrega al final`.
  - `el resumen lista solo lo que cambió`.
  - `Guardar y cerrar manda armarCierre con TODAS las filas`: comparar contra `armarCierre(filas, …)` del mismo estado (Review Focus 2).
  - `antes del último día el botón está deshabilitado y dice desde cuándo`.
  - `tras cerrar muestra la sugerencia de descontinuar`.
- [ ] **Step 3:** Rojo, implementar, verde. Correr `pnpm test` completo y `pnpm lint`.
- [ ] **Step 4: Mutación.** Que el cierre mande solo las fichas con tarjeta: tiene que tumbar el test de «TODAS las filas».
- [ ] **Step 5: Commit** `feat(filamento): cerrar desde el modo rápido y sugerir descontinuar`.

### Task 7: Entradas al modo rápido: botón en Stock y recordatorio (web)

**Files:**
- Modify: `calc3d-web/apps/web/src/features/filament/StockTab.tsx`
- Modify: `calc3d-web/apps/web/src/pages/Dashboard.tsx` (`useRecordatorioDeConteo`)
- Modify: `calc3d-web/apps/web/src/pages/Dashboard.avisos.spec.tsx`
- Modify: el spec de `StockTab` que cubra el encabezado

- [ ] **Step 1: Failing tests.**
  - `StockTab en un mes abierto muestra «Contar en modo rápido» enlazando a /filament/stock/rapido?mes=AAAA-MM`; en uno cerrado no se muestra.
  - `Dashboard: el último día dice «Te toca contar el filamento de noviembre» y enlaza al modo rápido`. Usar `vi.setSystemTime`, como los tests existentes de ese spec.
  - `Dashboard: un mes viejo pendiente también enlaza al modo rápido`.
  - El texto existente de «Falta contar…» se conserva cuando `alCierre` es `false`.
- [ ] **Step 2:** Rojo, implementar, verde.
  - Con `alCierre`, el detalle dice que hoy es el último día y ya se puede cerrar.
  - El descarte sigue guardándose por `pendiente.mes`.
- [ ] **Step 3: Commit** `feat(filamento): entrar al modo rápido desde Stock y desde el recordatorio`.

### Task 8: Verificación en el navegador y documentación

- [ ] **Step 1: Levantar la API (3001) y el panel (5180)** con los `launch.json` de cada repo, contra la base local.
- [ ] **Step 2: Probar a 390×844**, usando un mes abierto de la base local:
  - contar 3 fichas con botones, una con «Otro…» y peso;
  - volver a la tabla y comprobar que los números coinciden (Review Focus 1);
  - volver al modo rápido.
- [ ] **Step 3: Probar el cierre.**
  - Si hoy no es el último día, el botón dice desde cuándo se puede cerrar.
  - Cerrar un mes de prueba en la base local que ya se pueda cerrar.
  - Verificar con `GET /filament/stock?month=` que se guardaron todas las fichas.
  - Ver la sugerencia de descontinuar y descontinuar una.
  - Reabrir el mes para dejar la base como estaba.
- [ ] **Step 4:** Consola sin errores; capturas del conteo, del resumen y de la sugerencia.
- [ ] **Step 5: Documentar** en `calc3d-web/CLAUDE.md`, sección Filamento:
  - el modo rápido y que comparte el borrador;
  - `respondidas`;
  - la decisión del alta de fichas;
  - el recordatorio `alCierre`.
  - Commit `docs: modo rápido del conteo`.
- [ ] **Step 6: Último paso.** Correr `pnpm -r lint`, `pnpm test:shared`, `pnpm -r test` y `pnpm -r build` en los dos repos.
- [ ] **Step 7: Informe al dueño.** Para subir:
  1. `pg_dump` de producción;
  2. push de la API (migración aditiva + `sinUso`);
  3. verificar en producción;
  4. push del panel.
  - Todo con su OK.
