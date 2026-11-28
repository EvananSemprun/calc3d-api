# Plan — Compras, insumos y abonos (mejoras del 28/11/2026)

Origen: documento del dueño «Calc3D-mejoras-pendientes» (28/11). Repos: **`calc3d-api`** (API + `packages/shared` canónico) y **`calc3d-web`** (panel; `shared` se trae con `pnpm sync:shared`). Una tarea → un subagente → commit(s) en `main`. **Sin push** hasta el final: un push ES un despliegue; la fase 3 lleva migración → respaldo de producción y OK del dueño antes.

Fuera de este plan, por decisión del dueño: el voseo de 3 productos (lo corrige él a mano en el panel) y la regla del árbol en el servidor (postergada).

## Decisiones del dueño (no reabrir)

| Tema | Decisión |
|---|---|
| Bs del abono | Mostrar lo que **realmente se pagó** (`amountForeign`) y la tasa, nunca USD × tasa recalculado. Compras y Encargos. Formato: `$9,86 · Bs 14.116,32 a 1.432`. |
| Envío / otros cargos | Campo de la factura, en **USD o en Bs con tasa** (como los abonos: el servidor resuelve la tasa). Se reparte entre las líneas **en proporción a su valor neto** y sube el costo por unidad. Entra al total y al saldo. |
| Envío y recepción | **Solo se puede agregar/editar mientras NO se haya recibido nada** de la factura. Si ya se recibió algo, se anota como gasto aparte (la pantalla lo dice). Repartirlo después obligaría a recalcular el costo de lo que ya entró y en parte se usó. |
| Descuento por línea | Selector **«$ / %» por unidad**. Se guarda el **precio de lista** y el descuento; el **neto** (lista − descuento) es lo que cuesta y lo que entra al inventario. |
| Argolla llavero | Al terminar la fase 2, revisar la ficha «Argolla llavero», que el dueño dejó a mano en $9,86 por paquete: confirmar si recibir la C-0009 la recalcula o no, y decirlo. |

## Diagnóstico (leído en el código el 28/11)

- **Compras, línea de insumo sin nombre:** `calc3d-web/apps/web/src/pages/Purchases.tsx:467` pinta `l.materialName ?? l.printerName ?? l.nombreNuevo`; la API ya manda `componentName` y nadie lo usa. Mismo hueco en `:318` (borrar línea), `:938` (título de Recibir), `:470` (badge «nuevo») y `:911` (`fichaNueva` ignora `componentId`).
- **Precio con 2 decimales:** `money(l.unitPrice)` (`:477`, `:489`, `:961`) usa `formatMoney` sin opciones → $0,0986 se ve $0,10. `unitPrice` es `Decimal(12,4)`.
- **Abonos:** `PurchaseInvoicePayment` y `Payment` ya guardan `amount` (USD), `rate`, `currencyCode`, `currencyLabel`, `amountForeign`. Compras (`Purchases.tsx:563-626`) muestra solo USD; Encargos (`OrderDetail.tsx:290-325`) muestra `≈ moneyAtRate(amount, rate)` = USD × tasa.
- **Unir insumos (bug):** `Expense.quantity` de un insumo significa **paquetes** si viene de «Registrar compra» (`ExpenseModal.tsx` guarda amount/quantity como `packagePrice`) y **unidades** si viene de recibir una factura (`purchase-invoices.module.ts` ~:774 crea fichas con `unitsPerPackage: 1` y cuenta unidades). `planearUnion` (`components.module.ts` ~:133-165) + `paquetePrecioDesdeCompra` (`shared/src/calc/unir-fichas.ts:60-63`) tratan todo como unidades → con una compra de paquetes multiplica otra vez por `unitsPerPackage` (paquete de $9,84 → $984).
- **Recibir factura no actualiza el insumo existente:** `receive` crea el `Expense` pero no toca `Component.packagePrice` (el filamento sí: `expenses.recalcularPrecioDelRollo`). Por eso la C-0009 no movió el costo de la argolla.
- **No existen** descuento por línea ni envío: la línea es `quantity × unitPrice` y los totales salen de `invoiceTotals` (`shared/src/calc/purchase-invoice.ts:190-218`), derivados, sin nada guardado.

## Tareas

### Tarea 1 — Compras: nombre del insumo y precio con hasta 4 decimales (solo `calc3d-web`)
- Usar `componentName` en los 5 lugares del diagnóstico (nombre de la línea, borrar, título de Recibir, badge «nuevo», `fichaNueva`).
- Formato de precio unitario: **hasta 4 decimales cuando es menor a $1** (sin ceros de relleno inútiles: $0,0986, $0,50, $0,125), 2 decimales desde $1. Una sola función (en el panel, o en `shared/calc/format.ts` si encaja: si toca `shared`, va en `calc3d-api` primero y se sincroniza) y usarla en todos los precios unitarios de Compras (`:477`, `:489`, `:961` y cualquier otro precio unitario de la pantalla). Totales y saldos siguen con 2.
- Tests de pantalla: una línea de insumo del catálogo muestra «Argolla llavero · 100 × $0,0986»; la de filamento sigue igual. Mutación: quitar `?? l.componentName` → ROJO.

### Tarea 2 — Bs reales y tasa en cada abono (solo `calc3d-web`)
- Un componente/función única para la «línea de moneda» de un abono, usada en Compras y Encargos: si hay `amountForeign` → `Bs 14.116,32 a 1.432` (moneda según `currencyCode`, tasa con los decimales que tenga, y el `currencyLabel` si aporta, p. ej. en un `title`/texto chico). Si NO hay `amountForeign` (pagado en USD o abono viejo) → no se muestra línea en Bs: **nunca** se recalcula USD × tasa.
- Encargos deja de usar `moneyAtRate(p.amount, p.rate)`.
- Tests de pantalla en las dos pantallas, con los números de la C-0009 (USD 9,86; Bs 14.116,32; tasa 1.432). Mutación: volver a USD × tasa → ROJO.

### Tarea 3 — Unir insumos: costo por unidad correcto (`calc3d-api` + `shared` + `calc3d-web`)
- Calcular el costo **por unidad** de cada compra según su origen: `Expense` con `purchaseInvoiceLineId` → `amount / quantity` es por **unidad**; sin él (Registrar compra) → `amount / quantity` es por **paquete** de la ficha de esa compra → dividir por el `unitsPerPackage` de la ficha a la que pertenece la compra (origen o destino, que pueden tener paquetes distintos). Luego el paquete del destino = costo por unidad × `unitsPerPackage` del destino. No se reescribe el historial (sin migración).
- «Última compra»: la más reciente por fecha entre las dos fichas, venga de Registrar compra o de recibir factura (ambas son `Expense`). Las líneas de factura **no recibidas** no cuentan (no son compra todavía).
- El diálogo muestra también el **precio del paquete que va a quedar** («el paquete de 100 queda en $9,86»), además del costo por unidad, para que un error de orden de magnitud se vea antes de confirmar.
- Tests (función pura en `shared` + servicio): el caso real — «Argollas» (paquete de 25) y «Argolla llavero» (paquete de 100, compra de $9,84 por 1 paquete) y la compra por factura de 100 × $0,0986 → paquete resultante en el orden de $9,86, no $984. Mutación: volver a tratar todo como unidades → ROJO.
- Subir `SHARED_VERSION` y el `version` del `package.json` de `shared` a la par; `pnpm sync:shared` en web.

### Tarea 4 — Recibir una factura actualiza el precio del insumo existente (`calc3d-api`)
- Al recibir una línea de un insumo que ya existe (`componentId`), si esa compra es la **más reciente** de la ficha, `packagePrice = costo por unidad × unitsPerPackage` (misma regla que la tarea 3, una sola función). Espejo de `recalcularPrecioDelRollo` del filamento. Si hay una compra posterior (fecha mayor), no se toca.
- Ojo con el aviso de conciliación (fechas anteriores a una conciliación) y con las transacciones: no reintentar dentro de una transacción.
- Tests de servicio. Mutación: no actualizar → ROJO.
- **Pendiente del dueño:** al terminar, consultar la base LOCAL (copia) y decir qué haría con «Argolla llavero» y la C-0009: si la C-0009 ya está recibida, este cambio NO la recalcula sola (actúa al recibir); decir si conviene recalcular la ficha y cómo.

### Tarea 5 — Descuento por línea en facturas de compra (`shared` + `calc3d-api` con migración + `calc3d-web`)
- Modelo: en `PurchaseInvoiceLine`, `listPrice Decimal(12,4)?`, `discountType` (`AMOUNT`|`PERCENT`)?, `discountValue Decimal(12,4)?`. `unitPrice` pasa a ser el **neto** por unidad (lo que ya consumen los totales y la recepción: así nada de lo existente cambia de significado). Sin descuento → los tres en null y `unitPrice` como hoy. Migración aditiva y nullable.
- Contrato Zod: la línea acepta `listPrice` + descuento; el **servidor** calcula `unitPrice` neto (el neto que mande el cliente se ignora: regla anti-exploit de precio del lado del cliente). Validar: descuento ≥ 0, % ≤ 100, neto ≥ 0.
- Panel «Nueva factura» y edición: por línea «Precio de lista» + «Descuento [$|%]» + neto calculado a la vista; la tarjeta de la factura muestra lista, descuento y neto. El total en vivo usa el neto.
- Tests: 1 rollo a $25 con $5 → línea $20 y entra al inventario a $20; 20 % sobre $25 → $20; validaciones. Test anti-exploit: mandar `unitPrice` falso con descuento → se ignora.

### Tarea 6 — Envío / otros cargos en la factura (`shared` + `calc3d-api` con migración + `calc3d-web`)
- Modelo: en `PurchaseInvoice`, `extraCharges Decimal(12,4)?` (USD) + `extraChargesForeign`, `extraChargesRate`, `extraChargesCurrencyCode`, `extraChargesCurrencyLabel` (como los abonos). Aditiva y nullable.
- Contrato: USD directo, o Bs + nombre de tasa → el servidor resuelve la tasa vigente y calcula USD (igual que `montoDelAbono`; el USD del cliente se descarta si viene en Bs).
- **Regla:** solo se puede fijar/editar si la factura **no tiene ninguna línea recibida**; si ya hay algo recibido, la API responde 409 con un mensaje que dice anotarlo como gasto aparte, y el panel deshabilita el campo con ese mismo texto.
- Reparto: al recibir, el costo por unidad de cada línea = neto + (cargo × valor neto de la línea ÷ valor neto total de la factura) ÷ cantidad. Una función pura en `shared` (redondeo a 4 decimales; que la suma repartida cuadre con el cargo: el resto de redondeo va a la línea de mayor valor). `invoiceTotals` suma el cargo al total y al saldo.
- Tests: factura de $10 con $2 de envío → total $12 y el costo por unidad de cada ítem sube 20 %; envío en Bs con tasa; rechazo con algo recibido (servicio y pantalla).

### Tarea 7 — Verificación y cierre
- `pnpm test` (y la suite de seguridad: tareas 5 y 6 tocan DTOs de entrada y dinero), `pnpm -r build`/`lint` en api; `pnpm test`, build y tipos en web; `pnpm test:shared` en los dos.
- Navegador contra API + base LOCAL: Compras (C-0009 con nombre y $0,0986), abonos con Bs, unir insumos de prueba, factura con descuento y envío.
- Revisión final de toda la rama, `CLAUDE.md` de los dos repos al día.
- Push: respaldo `pg_dump` de producción → API primero (migración) → verificar columnas → panel. **Con OK del dueño.**
