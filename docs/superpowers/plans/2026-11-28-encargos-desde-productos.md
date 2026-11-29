# Encargos desde productos de la tienda — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** que una línea de encargo creada desde un producto de la tienda lleve
producto, opciones, personalización y costo congelado, con el precio por tramo
sumando las líneas del mismo producto, editable, y con aviso cuando la ficha
cambió de precio.

**Architecture:** el contrato de la línea y toda la regla (precio, descripción,
qué se tocó, aviso) son funciones puras en `packages/shared` (canónico en
`calc3d-api`). La API valida producto/opciones y congela el costo. El panel
llama a las funciones de `shared` en vivo.

**Tech Stack:** TypeScript, Zod, decimal.js (`shared`, Jest); NestJS + Prisma
(API, Jest); React + Vite + TanStack Query (panel, Vitest + Testing Library).

**Spec:** `calc3d-api/docs/superpowers/specs/2026-11-28-encargos-desde-productos-design.md`

## Global Constraints

- Idioma de UI, errores y comentarios: español, **tuteo** (hay un guardián de voseo en los dos repos).
- `shared` se edita SOLO en `calc3d-api/packages/shared`; en `calc3d-web`, `pnpm sync:shared` + `pnpm test:shared`. Subir `SHARED_VERSION` y el `version` del `package.json` de shared a la par: **0.106.0 → 0.107.0**.
- Dinero con decimal.js y redondeo a 4 decimales (`toDecimalPlaces(4)`), como `precioConTramos`.
- La regla de tramos es `precioConTramos(base, qty, tiers, recargos)`; **no se reimplementa**.
- La tienda pública (carrito, `priceItems`) **no cambia**.
- Sin migración de Prisma (`Order.lines` es JSON).
- Despliegue: **API primero, después el panel**; push solo con OK del dueño (un push ES un despliegue).
- Tests primero y verlos fallar; cada mutación debe COMPILAR; restaurar con `cp` + `diff -q`, nunca `git checkout --`.
- Commit por tarea en `main` del repo que corresponda, con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Sin `--no-verify`.
- En el panel: `Field`/`FieldGrid`/`Select`/`NumberInput`/`Dialog` de `components/ui.tsx`; rojo = bajo costo, ámbar = advertencia (píldora si hay oro cerca); foco visible.

## Review Focus

1. **Un campo nuevo de la línea que el pipe descarta en silencio** → test de ida y vuelta contra el `ZodValidationPipe` real en la API (Task 3).
2. **Una línea `ESPECIAL` que igual cuenta para el tramo de las demás** → test en `preciosDeEncargo` (Task 2).
3. **Producto borrado u opción renombrada en un encargo viejo** → `update` con esa línea intacta guarda sin 400 (Task 3) y el panel la muestra con aviso, sin precio sugerido (Task 4).
4. **`unitCost: null` vs clave ausente** → `null` se conserva, ausente se congela (Task 3).
5. **Cambio de tramo legítimo por cantidad confundido con «la ficha cambió»** → `cambiosDeFicha` no avisa si la ficha de hoy a la cantidad original da el precio anterior (Task 2).

---

## Datos de prueba compartidos (caso #60)

Ficha «Llaveros personalizados», `id: 'llav'`, `priceUsd: 2.5`, `minQty: 1`,
`leadTimeDays: 3`, tramos `[{minQty:5,unitPriceUsd:2.1},{minQty:10,unitPriceUsd:1.9},{minQty:20,unitPriceUsd:1.7},{minQty:50,unitPriceUsd:1.45},{minQty:100,unitPriceUsd:1.3}]`,
un grupo `Modelo` (`required: true`) con `Letra B` y `Ficha de póker` (recargo 0,
`leadTimeDays: null`), y un grupo `Tamaño` (no obligatorio) con `Grande` (recargo
0,5, `leadTimeDays: 5`).

---

### Task 1: Contrato de la línea (`shared`)

**Files:**
- Modify: `calc3d-api/packages/shared/src/schemas/api.ts:544-550` (`OrderLineSchema`)
- Modify: `calc3d-api/packages/shared/src/calc/order.ts:5-10` (`OrderLine`)
- Modify: `calc3d-api/packages/shared/src/version.ts`, `calc3d-api/packages/shared/package.json` → 0.107.0
- Test: `calc3d-api/packages/shared/src/schemas/order-line.spec.ts` (nuevo)

**Interfaces:**
- Produces: `OrderLine` gana campos opcionales `productId?: string | null`, `options?: { grupo: string; valor: string }[]`, `customNote?: string | null`, `priceMode?: 'SUGERIDO' | 'ESPECIAL'`, `unitCost?: number | null`. Exportar `type PriceMode` y `OrderLineOption = { grupo: string; valor: string }`. `OrderLineSchema` los declara (`customNote` `.max(500)`, `unitCost` `.min(0).max(100000)`, `options` arreglo de `{grupo: min(1), valor: min(1)}`).

- [ ] **Step 1: tests que fallan** — `order-line.spec.ts`:
  - `conserva los campos de producto al parsear`: `OrderLineSchema.parse({description:'Llaveros', quantity:25, unitPrice:1.7, productId:'llav', options:[{grupo:'Modelo',valor:'Letra B'}], customNote:'THE MONEY BAG', priceMode:'SUGERIDO', unitCost:0.36})` → `toEqual` el mismo objeto.
  - `una línea vieja parsea igual que antes`: `{description:'X', quantity:1, unit:'u', unitPrice:5}` → igual, **sin claves nuevas** (`Object.keys` no incluye `unitCost`).
  - `unitCost null se conserva como null y ausente queda ausente` (dos `expect`: `'unitCost' in r` true con null, false sin la clave).
  - rechaza `unitCost: -1`, `priceMode: 'OTRO'`, `customNote` de 501 caracteres, `options: {Modelo:'Letra B'}` (objeto, no arreglo).
- [ ] **Step 2:** `pnpm --filter @calc3d/shared test -- order-line` → FAIL (claves descartadas).
- [ ] **Step 3:** ampliar `OrderLineSchema` y `OrderLine`; subir versión a 0.107.0 (actualizar `version.spec.ts` si fija el número).
- [ ] **Step 4:** `pnpm test:shared` → PASS; `pnpm --filter @calc3d/shared build`.
- [ ] **Step 5:** mutación: quitar `productId` del schema → el primer test FALLA; restaurar con `cp`.
- [ ] **Step 6: Commit** `feat(shared): la línea de encargo guarda producto, opciones y costo`.

### Task 2: Las funciones puras del encargo (`shared`)

**Files:**
- Create: `calc3d-api/packages/shared/src/calc/encargo-desde-producto.ts` (+ export en `src/index.ts`)
- Test: `calc3d-api/packages/shared/src/calc/encargo-desde-producto.spec.ts`

**Interfaces:**
- Consumes: `OrderLine`, `OrderLineOption` (Task 1); `precioConTramos`, `StorePriceTier` (`calc/store-pricing.ts`).
- Produces:
  - `interface ProductoParaEncargo { id: string; name: string; priceUsd: number; minQty: number; leadTimeDays: number | null; priceTiers: StorePriceTier[]; custom: boolean; optionGroups: { name: string; required: boolean; options: { value: string; priceDeltaUsd: number; leadTimeDays: number | null }[] }[] }`
  - `descripcionDeLinea(l: OrderLine): string` — `"Llaveros personalizados · Ficha de póker · Negro y blanco · \"THE MONEY BAG\""`; sin `options` ni `customNote` → `l.description` tal cual.
  - `interface PrecioDeLinea { sugerido: number | null; precioLista: number | null; cantidadDelProducto: number; tramoDesde: number | null }`
  - `preciosDeEncargo(lineas: OrderLine[], productos: ProductoParaEncargo[]): PrecioDeLinea[]` (mismo orden que `lineas`).
  - `productosTocados(antes: OrderLine[], ahora: OrderLine[]): Set<string>` — ids de producto cuyo multiconjunto de `(quantity, options)` cambió, o que aparece/desaparece.
  - `aplicarPrecios(lineas: OrderLine[], productos: ProductoParaEncargo[], recalcular: Set<string> | 'todos'): OrderLine[]` — solo toca `unitPrice` de líneas `priceMode === 'SUGERIDO'` cuyo `productId` está en `recalcular` y con `sugerido !== null`.
  - `interface CambioDeFicha { indice: number; descripcion: string; antes: number; despues: number }`
  - `cambiosDeFicha(antes: OrderLine[], ahora: OrderLine[], precioAnterior: (number | undefined)[], productos: ProductoParaEncargo[]): CambioDeFicha[]` — `precioAnterior[i]` es el precio que tenía la línea `i` de `ahora` al abrir la edición (`undefined` si se agregó en esta edición).
  - `diasDeProduccion(l: OrderLine, p: ProductoParaEncargo): number | null` — el mayor entre `p.leadTimeDays` y el de las opciones elegidas.
  - `costoDelEncargo(lineas: OrderLine[]): { costo: number; lineasConCosto: number; lineasSinCosto: number }` — Σ `quantity × unitCost` de las que tienen `unitCost` número; las de producto sin costo cuentan en `lineasSinCosto`.

- [ ] **Step 1: tests que fallan**, con los datos del caso #60:
  - `una línea de 25 → 1.70`; `25 Letra B + 25 Ficha de póker → 1.45 las dos y orderTotal 72.50`; `quitar una → la otra vuelve a 1.70`.
  - `una ESPECIAL a 2.00 de 25 cuenta para el tramo: la otra de 25 SUGERIDO queda en 1.45` (vía `aplicarPrecios(..., 'todos')`), y la ESPECIAL sigue en 2.00.
  - `recargo con precio fijo: 50 Grande → 1.45 + 0.5 = 1.95`.
  - `tramo viejo por discountPct` (`[{minQty:10, discountPct:0.2}]`, lista 2.5, 10 u → 2.00).
  - `producto que no está en la lista → sugerido null y aplicarPrecios no toca la línea`.
  - `aplicarPrecios con Set vacío no toca nada; con {'llav'} solo toca llav`.
  - `productosTocados`: cambiar 25→30 → `{'llav'}`; cambiar solo una línea suelta o reordenar líneas → vacío; agregar una línea de `llav` → `{'llav'}`; cambiar opciones → `{'llav'}`.
  - `cambiosDeFicha` (ficha con tramo 50 subido a 1.50): antes 25+25 a 1.45, ahora 30+25 recalculado a 1.50 → **2 cambios** `{antes:1.45, despues:1.50}`. Con la ficha SIN cambiar y 25+25 → 25+75 (tramo 100 → 1.30) → **0 cambios** (cambio legítimo por cantidad). Línea nueva (`precioAnterior` undefined) → no aparece.
  - `descripcionDeLinea` con opciones y nota, sin nada, y con nota sola.
  - `diasDeProduccion`: Letra B → 3; con Grande → 5.
  - `costoDelEncargo`: 50 × 0.36 + línea sin costo → `{costo:18, lineasConCosto:1, lineasSinCosto:1}`.
- [ ] **Step 2:** `pnpm --filter @calc3d/shared test -- encargo-desde-producto` → FAIL (módulo no existe).
- [ ] **Step 3:** implementar. `preciosDeEncargo`: suma `quantity` por `productId`; base = `priceUsd + recargos`; `precioConTramos(base, cantidad, tiers, recargos)`. `cambiosDeFicha`: para cada línea SUGERIDO con `precioAnterior` definido cuyo `unitPrice` difiere al centavo de 4 decimales, calcular el precio de la ficha de HOY a la cantidad ORIGINAL del producto (suma en `antes`) con los recargos de esa línea; avisar solo si ese valor ≠ `precioAnterior`.
- [ ] **Step 4:** PASS; build de shared.
- [ ] **Step 5:** mutaciones (cada una compila y tumba ≥1): agrupar por línea en vez de por producto; excluir las ESPECIAL de la suma; en `cambiosDeFicha` comparar contra la cantidad nueva en vez de la original.
- [ ] **Step 6: Commit** `feat(shared): precio por tramo del encargo y aviso de ficha cambiada`.

### Task 3: La API valida y congela el costo (`calc3d-api`)

**Files:**
- Modify: `calc3d-api/apps/api/src/orders/orders.module.ts` (`create` ~:120, `update` ~:148; el módulo importa lo necesario para `RecostService`)
- Test: `calc3d-api/apps/api/src/orders/orders.service.spec.ts` + `calc3d-api/apps/api/src/orders/linea-de-producto.audit.spec.ts` (nuevo, pipe real)

**Interfaces:**
- Consumes: Task 1; `RecostService.loadCatalog(orgId)` y `recost(product, catalog)?.costNow` (`store/recost.service.ts`).
- Produces: `prepararLineas(organizationId: string, lineas: OrderLineDto[], guardadas: OrderLine[]): Promise<OrderLineDto[]>` (privado del servicio): valida y congela.

- [ ] **Step 1: tests que fallan:**
  - Pipe real: `POST /orders` con una línea con `productId/options/customNote/priceMode` → el DTO que llega al servicio los tiene (metadata de Nest + `ZodValidationPipe`, como `common/fecha-calendario.audit.spec.ts`).
  - `create` congela: línea sin `unitCost` → guardada con `unitCost = costNow` de la ficha (p. ej. 0.36); ficha sin costeo → `unitCost: null`.
  - `null` se conserva: línea con `unitCost: null` → sigue `null` aunque la ficha hoy tenga costo; con `unitCost: 0.30` → sigue 0.30.
  - Producto de OTRA organización → 400; **hermano alcanzable**: el mismo id desde su organización → guarda.
  - Grupo desconocido → 400; valor desconocido → 400 (mensaje con el nombre del grupo/valor).
  - `update` con una línea **igual** a una guardada (mismo `productId` + `options`) cuyo producto ya no existe → guarda sin 400 y conserva su `unitCost`; la misma línea con otras opciones → 400.
  - El precio NO se valida: `unitPrice: 0.2` se guarda tal cual.
- [ ] **Step 2:** `pnpm --filter api test -- orders` → FAIL.
- [ ] **Step 3:** implementar `prepararLineas` (una sola carga del catálogo de recosteo por pedido; productos por `findMany({ where: { organizationId, id: { in } }, include: { optionGroups: { include: { options: true } } } })`).
- [ ] **Step 4:** PASS + `pnpm -r build` + `pnpm -r lint`.
- [ ] **Step 5:** mutaciones: sin `organizationId` en el `findMany`; tratar `null` como ausente; revalidar las líneas intactas.
- [ ] **Step 6: Commit** `feat(encargos): validar el producto de la línea y congelar su costo`.

### Task 4: Documentos con la descripción completa (`calc3d-api`)

**Files:**
- Modify: `calc3d-api/apps/api/src/documents/delivery-note.service.ts:76-86`, `calc3d-api/apps/api/src/documents/quote-note.service.ts:104-107`
- Test: sus `*.spec.ts` existentes

**Interfaces:** Consumes `descripcionDeLinea` (Task 2).

- [ ] **Step 1:** test que falla en cada documento: una línea con opciones y nota imprime `"Llaveros personalizados · Ficha de póker · \"THE MONEY BAG\""`; una línea vieja imprime su `description` igual que hoy.
- [ ] **Step 2:** FAIL. **Step 3:** usar `descripcionDeLinea(l)` donde hoy se lee `l.description`. **Step 4:** PASS. **Step 5:** mutación: volver a `l.description` → ROJO.
- [ ] **Step 6: Commit** `feat(documentos): las opciones de la línea salen en la nota y la cotización`.

### Task 5: Elegir producto, opciones y precio en vivo (`calc3d-web`)

**Files:**
- Create: `calc3d-web/apps/web/src/features/orders/ElegirProducto.tsx` (diálogo: grupos de opciones con recargo visible, nota de personalización, cantidad)
- Create: `calc3d-web/apps/web/src/features/orders/producto-para-encargo.ts` (`aProductoParaEncargo(p: StoreProduct): ProductoParaEncargo`, convierte los `string` de dinero a número)
- Modify: `calc3d-web/apps/web/src/features/orders/OrderLinesEditor.tsx` (props nuevas `productos?: ProductoParaEncargo[]`; muestra `descripcionDeLinea` bajo el nombre, «tramo de 50 · $1,45», insignia «precio especial» + «Usar el sugerido», avisos de margen y de producto inexistente / opción obligatoria / `minQty`, días de producción)
- Modify: `calc3d-web/apps/web/src/pages/Orders.tsx:227-305` (`addFromProduct` → abre `ElegirProducto`; recalcula con `aplicarPrecios(..., 'todos')` en cada cambio; propone fecha de entrega si está vacía)
- Test: `calc3d-web/apps/web/src/pages/Orders.desde-productos.spec.tsx`

**Interfaces:**
- Consumes: Task 2; `useStoreProducts()`; `useUsdt().margen(precio, costo)`; el costo de hoy de la ficha para el aviso antes de guardar = `recost.costNow`.
- Produces: `OrderLinesEditor` con `productos` y `onChange` que entrega líneas con `priceMode`; escribir un precio ≠ sugerido pone `priceMode: 'ESPECIAL'`; «Usar el sugerido» pone `'SUGERIDO'`.

- [ ] **Step 1: tests que fallan** (mocks de `api`, como `StoreProductDetail.tramos.spec.tsx`): agregar Llaveros con Letra B y 25 → precio 1,70 y total $42,50; agregar Ficha de póker 25 → las dos 1,45 y total $72,50; quitar una → 1,70; escribir 0,20 → aparece «precio especial» y el aviso de debajo del costo, y el `POST /orders` lleva `unitPrice: 0.2, priceMode: 'ESPECIAL'` y `productId`, `options`, `customNote`; la descripción visible incluye las opciones.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `pnpm --filter @calc3d/web exec vitest run` + `tsc --noEmit`.
- [ ] **Step 5:** mutación de cableado: no llamar a `aplicarPrecios` en el `onChange` → ROJO.
- [ ] **Step 6: Commit** `feat(encargos): agregar productos con opciones y precio por tramo`.

### Task 6: Editar un encargo: recalcular lo tocado y avisar (`calc3d-web`)

**Files:**
- Modify: `calc3d-web/apps/web/src/pages/OrderDetail.tsx:386-444` (`EditLinesModal`: selector de productos, `productosTocados`, `aplicarPrecios(…, tocados)`, `cambiosDeFicha` antes de guardar)
- Create: `calc3d-web/apps/web/src/features/orders/AvisoFichaCambiada.tsx` (lista antes → después y botones «Aplicar precios de hoy» / «Mantener el precio del encargo»)
- Test: `calc3d-web/apps/web/src/pages/OrderDetail.editar-productos.spec.tsx`

**Interfaces:** Consumes Task 2 y `OrderLinesEditor` de Task 5. Al abrir, guarda `precioAnterior[i]` de cada línea; las agregadas reciben `undefined`. «Mantener» → esas líneas vuelven a su precio anterior y pasan a `ESPECIAL`. Al guardar se manda la línea con su `unitCost` intacto; si cambió de producto, sin la clave `unitCost`.

- [ ] **Step 1: tests que fallan** (encargo #60 guardado: 25 Letra B + 25 Ficha de póker a 1,45, ficha con tramo 50 en 1,50):
  - cambiar la fecha y guardar → `PATCH` con las dos líneas a 1,45 y sin aviso;
  - cambiar 25 → 30 → al guardar aparece el aviso con «$1,45 → $1,50» dos veces; «Mantener» → `PATCH` con 1,45 y `priceMode: 'ESPECIAL'`; «Aplicar» → 1,50 y `SUGERIDO`;
  - ficha sin cambiar, 25 → 75 → sin aviso y las dos a 1,30;
  - una línea ESPECIAL a 2,00 no cambia al tocar las otras;
  - un encargo viejo sin producto se edita igual que antes (sin selector de opciones en sus líneas).
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** vitest + tsc.
- [ ] **Step 5:** mutaciones: recalcular con `'todos'` en vez de `tocados` → ROJO; no llamar a `cambiosDeFicha` → ROJO.
- [ ] **Step 6: Commit** `feat(encargos): al editar, recalcular solo lo tocado y avisar si la ficha cambió`.

### Task 7: Detalle del encargo: costo, ganancia y WhatsApp (`calc3d-web`)

**Files:**
- Modify: `calc3d-web/apps/web/src/pages/OrderDetail.tsx:39-53` (texto de WhatsApp), `:266-275` (tabla de artículos con `descripcionDeLinea`), bloque nuevo de costo
- Test: `calc3d-web/apps/web/src/pages/OrderDetail.costo.spec.tsx`

**Interfaces:** Consumes `costoDelEncargo`, `descripcionDeLinea`, `preciosDeEncargo` (para el tramo del mensaje) y `useUsdt().margen`.

- [ ] **Step 1: tests que fallan:**
  - con 50 llaveros a 1,45 y `unitCost` 0,36 → «Costo $18,00», ganancia y margen, con «a la tasa de hoy»; sin tasas, el margen dice «nominal»;
  - una línea de producto sin costo → «1 línea sin costeo, no cuenta»; ninguna con costo → el bloque no está;
  - el texto de WhatsApp contiene `Llaveros personalizados · Letra B` y `50 llaveros a $1,45 c/u (precio al mayor desde 50)` (el nombre en plural sale de `description`; el builder decide la forma exacta del renglón respetando esos datos) y el total $72,50;
  - la tabla de artículos muestra la descripción completa.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** vitest + tsc.
- [ ] **Step 5:** mutación: tabla con `l.description` en vez de `descripcionDeLinea` → ROJO.
- [ ] **Step 6: Commit** `feat(encargos): costo, ganancia y WhatsApp con el detalle de la línea`.

### Task 8: Verificación, documentación y despliegue

- [ ] **Step 1:** `pnpm test`, `pnpm -r build`, `pnpm -r lint` en la API; `pnpm sync:shared`, `pnpm test:shared`, vitest, `tsc --noEmit` y build en el panel.
- [ ] **Step 2:** navegador contra API + base LOCAL (el 5180 lo usa otro proyecto: levantar `web-alterno` en 5183 del `.claude/launch.json` de la carpeta contenedora e interceptar CORS con Playwright). Recorrer los 9 casos del §8 del spec, a 390×844 y 1280. Datos de prueba con prefijo PRUEBA, **borrados al terminar**.
- [ ] **Step 3:** revisión final de toda la rama (`code-review`).
- [ ] **Step 4:** `CLAUDE.md` de los dos repos: sección «Encargos desde productos (2026-11-28, shared 0.107.0)» con las reglas (agrupa por producto, opción 1 de recálculo, aviso de ficha cambiada, `null` ≠ ausente, solo se revalidan líneas cambiadas, tasa de hoy).
- [ ] **Step 5:** con OK del dueño: push de la API → verificar `/api/health` con el commit nuevo → push del panel → verificar por contenido (un texto nuevo, p. ej. «Mantener el precio del encargo»).
