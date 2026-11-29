# Encargos creados desde productos de la tienda — diseño

Fecha: 2026-11-28. Pedido del dueño (documento «Mejora: encargos creados desde
productos de la tienda»). Caso real: encargo **#60, The Money Bag**: 25 llaveros
«letra B» + 25 llaveros «ficha de póker» = 50 → tramo de 50, **$1,45 c/u**,
**$72,50** en total. Hubo que cargar las dos líneas a mano.

Repos: `calc3d-api` (contrato y motor en `packages/shared`, API) y `calc3d-web`
(panel; trae `shared` con `pnpm sync:shared`).

## 1. Por qué

En Encargos → Nuevo encargo → «+ Desde productos…», `addFromProduct`
(`calc3d-web/apps/web/src/pages/Orders.tsx:227`) copia **solo el nombre y el
precio de lista de 1 unidad**. Con eso:

- no se aplica el **mayoreo** (25 llaveros salen a $2,50 en vez de $1,70);
- no se pueden elegir las **opciones** (color, tamaño…) ni escribir la
  **personalización**;
- la línea queda como texto suelto y el encargo **no sabe de qué producto viene**,
  así que no puede mostrar costo ni ganancia.

El dueño carga muchos encargos de llaveros con variantes del mismo producto. Hoy
cada uno es cuentas a mano y precios equivocados.

## 2. Objetivos

1. **Opciones y personalización en la línea.** Al agregar un producto se eligen
   sus opciones (las mismas de la tienda) y se escribe una nota. Se ven en el
   detalle, en la nota de entrega, en la cotización y en el WhatsApp, **con el
   mismo texto en todos**.
2. **Precio por tramo sumando las líneas del mismo producto en el encargo.** En el
   #60: 25 + 25 = 50 → las dos líneas a $1,45. Se recalcula en vivo al cambiar
   cantidades o agregar/quitar líneas, **también al editar un encargo ya creado**.
3. **Precio sugerido pero editable.** Si el dueño escribe otro, se respeta, queda
   marcado como **«precio especial»** y se muestra el margen real. Si queda por
   debajo del costo (o del margen mínimo), **avisa sin bloquear**.
4. **Costo, ganancia y margen del encargo**, con el costo **congelado** por línea:
   si después cambia la ficha, el encargo viejo no se mueve.
5. **WhatsApp con el detalle**: cantidad total, tramo aplicado y ahorro.

## 3. Fuera de alcance (no-objetivos)

- **La tienda pública NO cambia** (decisión del dueño, 2026-11-28): su carrito y
  `priceItems` siguen calculando el tramo **línea por línea**. Consecuencia
  sabida y aceptada: el mismo pedido puede costar distinto según entre por la
  tienda o lo cargue el dueño a mano.
- Recomendaciones 1 (aviso del siguiente tramo), 2 (regalos a $0 con costo) y
  3 (horas de máquina y fecha sugerida por capacidad): quedan para después.
- Stock, SKU por combinación, ids por línea.
- Migrar los encargos viejos: siguen siendo texto suelto y se editan como hoy.

## 4. Anti-objetivos (fallaría aunque «funcione»)

- **Que el panel, la tienda y el servidor tengan tres copias de la regla de
  tramos.** La regla vive en `shared` (`precioConTramos`) y se reusa.
- **Que un precio que el dueño escribió a mano cambie solo** al editar el encargo.
- **Que el encargo viejo cambie de costo** porque se tocó la ficha, **o de precio
  sin que el dueño lo vea y lo elija** (§6.2.1).
- **Que un campo nuevo de la línea se pierda en silencio en el camino.** Hoy
  `OrderLineSchema` es un `z.object` sin `.passthrough()`: cualquier clave que no
  declare se descarta en el pipe (`common/zod-validation.pipe.ts:23`) y el encargo
  se guarda sin ella, con todos los tests en verde. Cada campo nuevo se declara en
  el schema **y** tiene un test de ida y vuelta (mandar → guardar → leer).
- **Un texto de línea distinto en cada salida** (detalle, nota de entrega,
  cotización, WhatsApp).

## 5. Enfoques evaluados

| | Enfoque | Por qué sí / por qué no |
|---|---|---|
| **A ✅ elegido** | El cálculo vive en `shared`; el panel lo usa en vivo; el servidor valida producto/opciones y congela el costo. | La regla queda en un solo lugar, el precio se ve al instante y el servidor no tiene que repetir una cuenta que el dueño puede pisar a mano. |
| B | El servidor calcula todo; el panel pregunta en cada cambio (endpoint de previsualización). | Demora al escribir y más idas y vueltas. Como el precio igual es editable, el servidor no protege nada que A no proteja. |
| C | Todo en la pantalla, sin función en `shared`. | Tercera copia de la regla de tramos: exactamente como se desalinean precios entre pantallas. |

El dueño eligió **A** (2026-11-28) con estas razones: un solo lugar para la regla,
precio instantáneo, y como el panel es solo suyo, validar el precio en el servidor
no protege nada; alcanza con verificar que producto y opciones existan y congelar
el costo.

## 6. Diseño

### 6.1 Contrato de la línea (`shared`, `OrderLineSchema`)

Se agregan campos **opcionales** (los encargos viejos y los de la bandeja no los
tienen y siguen valiendo):

| Campo | Tipo | Qué es |
|---|---|---|
| `productId` | `string \| null` | La ficha (`StoreProduct.id`) de la que sale la línea. |
| `options` | `{ grupo: string; valor: string }[]` | Las opciones elegidas, **en arreglo y no en objeto**: `Order.lines` es JSONB y JSONB no conserva el orden de las claves de un objeto, así que `descripcionDeLinea` no podría respetar el orden. (Decisión de Claude, tras la revisión.) |
| `customNote` | `string \| null` | Personalización (nombre, texto, logo descrito). Tope de largo razonable (el builder lo fija, del orden de 500). |
| `priceMode` | `'SUGERIDO' \| 'ESPECIAL'` | Si el `unitPrice` lo puso el tramo o el dueño a mano. Ausente = línea vieja/suelta (se trata como `ESPECIAL`: nadie lo recalcula). |
| `unitCost` | `number \| null` | Costo por unidad **congelado** (USD de costeo, o sea USDT). Lo pone el servidor (§6.4). |

- `description` sigue siendo obligatoria. En una línea de producto guarda **el
  nombre del producto** (editable); las opciones y la nota NO se escriben dentro:
  se componen al mostrar (§6.3). En una línea vieja o suelta, es el texto de
  siempre.
- `orderTotal` no cambia: sigue sumando `quantity × unitPrice`.
- Los demás lectores de `Order.lines` (campañas, clientes, reportes, metas,
  impresoras) solo leen `quantity`/`unitPrice`/`description` y no se tocan.
- Sube `SHARED_VERSION` y el `version` del `package.json` a la par en los dos
  repos.

### 6.2 La regla del precio (`shared`, función pura nueva)

`preciosDeEncargo(lineas, productos)` → para cada línea: `sugerido` (o `null` si
no es de producto o el producto ya no existe), `cantidadDelProducto`, el
`tramo` aplicado (o ninguno) y `esEspecial`.

- **Agrupa por `productId`** (no por opciones): la cantidad del tramo es la suma
  de todas las líneas de ese producto en el encargo.
- Por línea: `base = priceUsd + Σ recargos de sus opciones`;
  `sugerido = precioConTramos(base, cantidadDelProducto, priceTiers, recargos)`.
  Las líneas del mismo producto con opciones de recargo distinto quedan con
  sugeridos distintos (mismo tramo, distinto recargo). Es lo correcto y lo que
  hace la tienda por línea.
- **Reusa `precioConTramos`** tal cual (con su regla de recargos sobre precio
  fijo). No reimplementar.
- El panel aplica el resultado: las líneas `SUGERIDO` toman `unitPrice =
  sugerido`; las `ESPECIAL` conservan el suyo. Escribir a mano un precio distinto
  del sugerido pasa la línea a `ESPECIAL`; un botón «Usar el sugerido» la devuelve
  a `SUGERIDO`.
- Casos que la función tiene que cubrir con tests de números a mano: el #60
  (25 + 25 → $1,45 las dos, total $72,50); una sola línea de 25 → $1,70; quitar
  una de las dos líneas → la otra vuelve a $1,70; una `ESPECIAL` no se toca pero
  **sí cuenta** para la cantidad del tramo de las demás; tramos viejos por
  `discountPct`; producto sin tramos; producto borrado (sugerido `null`).

### 6.2.1 Recalcular al editar un encargo ya creado (decisión del dueño, 2026-11-28)

**Opción 1:** las líneas `SUGERIDO` de un producto se recalculan **solo si en
esta edición se tocaron las líneas de ESE producto**: cambiar una cantidad o sus
opciones, o agregar o quitar una línea de ese mismo producto. Si se cambia otra
cosa (la fecha, otro producto), sus líneas conservan su precio aunque la ficha
haya cambiado. Un precio `ESPECIAL` nunca cambia solo. En «Nuevo encargo» todo
producto se calcula en vivo (no hay precio anterior que conservar).

**Aviso «la ficha cambió de precio» (agregado del dueño).** Si al recalcular una
línea **que ya existía** su precio por unidad cambia **porque la ficha cambió de
precio o de tramos**, antes de guardar se muestra el antes y el después de cada
línea afectada, con dos botones:
- **«Aplicar precios de hoy»**: guarda los recalculados.
- **«Mantener el precio del encargo»**: esas líneas conservan su precio anterior
  y pasan a `ESPECIAL`.

Cómo se distingue «cambió la ficha» de «cambió el tramo por la cantidad» **sin
guardar la ficha vieja en la línea** (decisión de Claude): se aplica la ficha de
HOY a la cantidad ORIGINAL del producto (la que tenía el encargo guardado). Si
eso no da el precio que la línea tenía, la ficha cambió → aviso. Si lo da, la
ficha es la misma y el cambio de precio es solo el tramo nuevo por la cantidad →
se aplica sin preguntar, que es lo esperado. Una línea agregada en esta edición
no tiene «antes» y no avisa. Esto es una función pura en `shared`, con tests.

Prueba del dueño: en el #60 se sube el tramo de 50 de la ficha a $1,50; se edita
el encargo y una línea pasa de 25 a 30 (total 55, sigue en el tramo de 50). Sale
el aviso. «Mantener» → las dos líneas quedan en $1,45 como precio especial.
«Aplicar» → las dos pasan a $1,50.

### 6.3 La descripción que se lee (`shared`, función pura nueva)

`descripcionDeLinea(linea)` → `"Llaveros personalizados · Ficha de póker · Negro y
blanco · \"THE MONEY BAG\""`: el nombre, los valores de las opciones en el orden
del arreglo (el de los grupos en la ficha al elegirlas) y la nota entre comillas. Línea sin `options`/`customNote` → la
`description` tal cual (encargos viejos y de la bandeja salen idénticos a hoy).

La usan **todas** las salidas, y es la única que arma ese texto:
- detalle del encargo (`OrderDetail.tsx`, tabla de artículos);
- nota de entrega (`documents/delivery-note.service.ts`);
- cotización al cliente (`documents/quote-note.service.ts`);
- mensaje de WhatsApp (`OrderDetail.tsx`, el armado del texto de `wa.me`).

### 6.4 El servidor (`calc3d-api`, `orders/`)

**Qué líneas se validan (decisión de Claude, tras la revisión):** las fichas se
borran de verdad y sus opciones se pueden renombrar, así que revalidar TODAS las
líneas en cada `update` dejaría un encargo viejo imposible de editar por una línea
que nadie tocó. Regla: en `update`, una línea con `productId` que llega **igual**
(mismo `productId` y mismas `options`) a una ya guardada en ese encargo **no se
revalida** y conserva su `unitCost`; solo se validan las nuevas o cambiadas. En
`create` se validan todas. En el panel, una línea cuyo producto ya no existe se
queda como está (sugerido `null`, se comporta como `ESPECIAL`) con el aviso
«este producto ya no existe».

En `create` y `update`, para cada línea con `productId` que se valida:
1. **El producto existe y es de la organización** (filtrar por `organizationId`:
   es una puerta de IDOR, test de aislamiento **con su hermano alcanzable**).
   Si no → 400 con el nombre de la línea.
2. **Cada grupo y cada valor de `options` existe en esa ficha.** Un grupo o un
   valor desconocido se **rechaza**, no se ignora (misma regla que `priceItems`).
3. **Congela el costo:** si la línea llega **sin `unitCost`**, el servidor pone
   el costo de hoy por unidad (`recost.costNow`, el mismo que usa la alerta de
   rentabilidad; ficha sin costeo → `null`). Si llega **con `unitCost`**, lo
   conserva: es una línea ya congelada que el panel devuelve intacta al editar.
   - Por qué `costNow` y no `costAtPublish`: es lo que cuesta producirlo hoy, que
     es cuando se toma el encargo. (Decisión propuesta por Claude.)
   - El panel **borra** `unitCost` de una línea cuando cambia su producto (para
     que se vuelva a congelar). Cambiar cantidad, opciones o precio no lo borra:
     el costo por unidad de la ficha no depende de eso.
   - **«Sin `unitCost`» es la clave AUSENTE, no `null`** (decisión de Claude).
     `null` es un dato congelado: «la ficha no tenía costeo cuando se tomó el
     encargo». Si `null` se volviera a congelar, un encargo viejo ganaría costo
     —y ganancia— el primer día que se edite después de costear la ficha, y eso
     es justo «el encargo viejo se mueve». El panel quita la clave (no la pone en
     `null`) cuando la línea cambia de producto. Test propio para las dos ramas.
   - ⚠️ El `unitCost` viaja en el cuerpo. Se acepta a sabiendas: el panel es de un
     solo dueño y no hay ids por línea para saber cuál es vieja. Validar `≥ 0` y
     un tope (`.max()`), como el resto de los montos.
4. **El precio NO se valida contra el tramo** (decisión del dueño): lo que mande
   el panel se guarda.

Opciones obligatorias sin elegir y cantidad bajo `minQty` **no** se rechazan en
el servidor: el encargo es del dueño y puede cargarlo antes de saberlo. El panel
avisa (§6.5).

### 6.5 El panel (`calc3d-web`)

**Agregar desde productos** (Nuevo encargo **y** Editar artículos, que hoy no lo
tiene): el selector abre la elección de opciones de esa ficha (los mismos grupos,
con su recargo a la vista) y el campo de personalización, y agrega una línea
`SUGERIDO` con `productId`, `options`, `customNote`. Se puede agregar el mismo
producto varias veces con otras opciones.

**`OrderLinesEditor`** (escritorio y móvil):
- la línea de producto muestra debajo del nombre sus opciones y la nota (con
  `descripcionDeLinea`), y un control para cambiarlas;
- el precio sugerido se recalcula en cada cambio con `preciosDeEncargo`;
- junto al precio: «tramo de 50 · $1,45» cuando aplica tramo, o la insignia
  **«precio especial»** con «Usar el sugerido»;
- **aviso de margen** por línea con costo: «por debajo del costo» (rojo, como el
  precio bajo costo de una ficha) y «bajo el margen mínimo» (ámbar). **No
  bloquean**. Margen en USDT con `useUsdt().margen(precio, costo)`; sin tasas, se
  rotula nominal, nunca «real»;
- avisos sin bloquear: opción obligatoria sin elegir, total del producto bajo su
  `minQty`, producto que ya no existe.
- Las líneas sueltas (sin producto) se editan como hoy.

**Días de producción:** la línea muestra el mayor entre `leadTimeDays` del
producto y el de sus opciones elegidas. Si el encargo **no tiene fecha de
entrega**, se propone hoy + el mayor de todas las líneas; si ya tiene, no se toca.

**Detalle del encargo:** bloque de costo con **costo total** (Σ `quantity ×
unitCost`), **lo que entra en USDT**, **ganancia** y **margen real**. Las líneas
sin costo quedan fuera y se dice cuántas («2 líneas sin costeo, no cuentan»).
Sin ninguna línea con costo, el bloque no se dibuja.
- **«Lo que entra en USDT» y el margen van a la tasa de HOY** (decisión de
  Claude), con el rótulo «a la tasa de hoy». Es la misma regla que el dueño fijó
  para el margen de las fichas (2026-11-08): la brecha BCV/Binance que se abre
  ES la erosión que hay que ver. Lo congelado son el costo y el precio en USD;
  el margen convertido se mueve con la tasa a propósito.

**WhatsApp:** cada línea con `descripcionDeLinea`; cuando hay tramo, la cantidad
total del producto, el precio del tramo y el ahorro contra el precio de lista
(«50 llaveros a $1,45 c/u (precio al mayor desde 50) — total $72,50»).

### 6.6 El margen mínimo

El aviso «bajo el margen mínimo» usa **`productAlertMinMarginPct`**, el mismo piso
que la alerta de rentabilidad de las fichas (una sola definición). ⚠️ Hoy ese
valor es **0,15 (15 %)**, no el 120 % del documento del dueño: con 15 % el aviso
casi nunca salta. Cambiarlo es un ajuste en Configuración que hace el dueño; este
trabajo no lo toca.

## 7. Despliegue

Sin migración (`Order.lines` es JSON). Cambia el contrato de la línea, así que
**primero la API y después el panel**: un panel nuevo contra la API vieja
mandaría campos que el schema viejo **descarta en silencio**.

## 8. Cómo lo comprueba el dueño

1. Encargo de prueba con «Llaveros personalizados», 25 u → $1,70 c/u.
2. Otra línea del mismo producto con otra opción, 25 u → las dos a $1,45, total
   $72,50.
3. Quitar una línea → la otra vuelve a $1,70.
4. Opciones y personalización en el detalle, la nota de entrega y el WhatsApp,
   con el mismo texto en los tres.
5. Precio a mano de $0,20 → aviso de debajo del costo; al guardar se respeta.
6. Editar la cantidad de un encargo con precio especial → el especial no cambia.
7. El detalle muestra costo congelado, ganancia y margen; cambiar el costo de la
   ficha después no mueve el encargo.
8. Los encargos viejos sin producto se abren y editan igual que antes.
9. #60 con el tramo de 50 subido a $1,50 y una línea de 25 a 30 → aviso con el
   antes y el después; «Mantener» deja las dos en $1,45 (especial); «Aplicar»
   las pasa a $1,50.

**Aprobado por el dueño el 2026-11-28** (enfoque A, recalcular con la opción 1
y el aviso de la ficha que cambió).

## 9. Lo que queda al builder

- Forma exacta de la elección de opciones (diálogo propio o desplegable en la
  línea), respetando `FieldGrid`/`Field`/`Select` y los patrones del panel.
- Tope de largo de `customNote` y el `.max()` de `unitCost`.
- Nombres finales de las funciones de `shared` y dónde viven (`calc/order.ts` o
  un archivo nuevo).
- El orden de las tareas, siempre con test primero y mutación que compile.
