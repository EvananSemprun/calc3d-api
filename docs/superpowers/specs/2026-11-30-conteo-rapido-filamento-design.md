# Conteo rápido de filamento y valor de los rollos sin pesar — diseño

Fecha: 2026-11-30 · Repos: `calc3d-api` (shared, API, Prisma) + `calc3d-web` (pantallas)
Punto de partida: shared `0.108.0`. Spec previo que este modifica:
`2026-11-13-filamento-como-inventario-design.md`.

> **Estado (2026-12-01): las tres fases están en producción.**
> - Fase 1: API `664e668`, panel `3a20cc5`, migración `20261130100000_fechas_del_encargo`.
> - Fase 2: API `c02690d`, panel `984f5de`, shared 0.110.0, migración
>   `20261201100000_rollos_estimados`. El dueño reabrió y volvió a cerrar noviembre el
>   01/12: los 20 rollos abiertos quedaron estimados (14 × 500 g, 6 × 150 g) y el
>   inventario pasó de $175,00 a $349,08.
> - Fase 3: API `2e4f84d`, panel `1d610fe`, shared 0.111.0, sin migración. Ese mismo día
>   la lista de reposición pasó a ser un acordeón cerrado por defecto (panel `d26821e`).
> - El consumo según los encargos sigue **pospuesto**; ver «Consumo según los encargos:
>   medido el 2026-12-01» al final.

## Por qué

El 30/11/2026 el dueño cerró noviembre: 33 fichas, 28 rollos (7 sin abrir, 14 en uso,
6 por acabarse). Lo hizo **respondiendo ficha por ficha en un cuestionario aparte**,
porque la pantalla de casillas de Filamento → Stock del mes es incómoda, sobre todo en el
teléfono, que es donde está parado frente a los rollos. No pesó nada, así que los 20
rollos abiertos valen $0 y el inventario dice $175 cuando vale bastante más. Además
«Hay que reponer» marca 34 colores y la mayoría son fichas viejas que ya no compra.

Lo que se busca, en orden de valor:
1. Que contar el mes sea rápido en el teléfono (el modo que de hecho usó).
2. Que el inventario no diga $0 por un rollo abierto que nadie pesó.
3. Que la lista de reposición deje de estar inflada por fichas muertas.
4. Que la reposición diga cuánto alcanza lo que queda.
5. Que el aviso de cierre llegue cuando se PUEDE cerrar.

## Objetivos, no objetivos, anti-objetivos

**Objetivos:** modo de conteo de una ficha a la vez; estimar el valor de los rollos
abiertos sin pesar, congelado al cerrar; proponer descontinuar fichas sin uso; reposición
según el consumo; recordatorio el último día del mes; empezar a guardar cuándo un encargo
quedó listo/entregado.

**No objetivos (decididos):**
- **Consumo esperado según los encargos** (mejora 3 del pedido): **pospuesto**. Hoy no hay
  datos para hacerlo bien — la línea del encargo no sabe de qué ficha se imprimió (el color
  de la opción es texto libre, sin enlace a `Material`), no hay fecha de producido ni de
  entregado, y los encargos manuales y los servicios no tienen costeo. Lo único que se hace
  ahora es **empezar a registrar las fechas** (Fase 1), para construirlo cuando haya 2-3
  meses de datos y se decida cómo ligar la línea al color.
- Una tabla por rollo individual (se sigue con un peso por casilla, decisión medida previa).
- Peticiones por tanda ni sincronizar el borrador entre dispositivos.

**Anti-objetivos (sería un fracaso aunque funcione):**
- **Que un mes ya cerrado cambie de valor** porque alguien movió un porcentaje en
  Configuración. Lo protege `historico-no-cambia.spec.ts` y tiene que seguir verde.
- Que estimar haga aparecer **consumos negativos** o «ajustes» falsos cuando un rollo
  estimado se pesa más tarde.
- Que el modo rápido sea un segundo sistema de conteo: es otra PANTALLA sobre el mismo
  borrador y el mismo cierre.
- Mezclar dos criterios de precio en la misma tarjeta de valor.

## Restricciones

- Porcentajes como **fracción** (0.5 = 50 %). Dinero con decimal.js. Base USD.
- El cierre sigue siendo `POST /filament/stock/close` y sigue permitido **solo desde el
  último día del mes en hora de Venezuela** (`canCloseMonth`). No se adelanta.
- Precio de un rollo para valorar: el **promedio ponderado pagado** (`promedioPorFicha`),
  el mismo de sellados y pesados. Decisión del dueño (2026-11-30): no la última compra.
- Cambios de motor/contratos en `calc3d-api/packages/shared`, luego `pnpm sync:shared` en
  la web; subir `SHARED_VERSION` y el `version` del package a la par.
- Un push a `main` despliega y aplica migraciones a producción: `pg_dump` y OK del dueño
  antes de cada push con migración.
- UI en español con tuteo. Panel: los componentes que ya usa `calc3d-web`.

## Enfoques considerados

Para el **modo rápido**:
- **A (elegido): pantalla nueva sobre el MISMO borrador local** (`filament:stock:draft:AAAA-MM`)
  y el mismo cierre. Se puede empezar en casillas y seguir en rápido, o al revés. Cero API.
- B: guardar el borrador en el servidor para seguir en otro dispositivo. Descartado por
  ahora: el dueño cuenta en un solo dispositivo y suma una tabla y endpoints.

Para el **valor de los rollos sin pesar**:
- **A (elegido por el dueño): estimar y CONGELAR los gramos estimados en el conteo al
  cerrar.** Alimenta inventario, resultado y ganancia. Cambiar el % mueve solo cierres
  futuros (o un mes que se reabre y se vuelve a cerrar).
- B: estimar solo para mostrar, con la ganancia en $0. Descartado: el número que importa
  (la ganancia) seguiría subestimado.
- C: seguir en $0 y facilitar pesar. Descartado como única medida; el peso sigue siendo
  opcional dentro del modo rápido y, si está, manda.

Esto **revierte** la regla del dueño «ante la falta de un dato, vale 0 y se avisa; nunca se
estima» (`valor-inventario.ts:6-11`) **solo para rollos abiertos sin pesar**. Una ficha
sin ninguna compra válida sigue sin precio y sigue avisándose: eso no se estima.

## Diseño

### Fase 1 — Conteo rápido, descontinuar y recordatorio

**1.1 Modo «Contar una por una»** (web). En el mes abierto, botón «Contar en modo rápido»
junto a las casillas. Ruta propia (`/filament/stock/rapido?mes=AAAA-MM`), pensada para
390 px de ancho, un pulgar.

Cada tarjeta, una ficha a la vez, en el mismo orden que la tabla:
- Nombre, marca, muestrario del color, progreso («12 de 33»).
- Cómo cerró el mes anterior (sin abrir / en uso / por acabarse) y «Entraron N rollos» por
  compras recibidas en el mes (el mismo `rollsReceivedIn` de la sugerencia actual).
- Botones de un toque, cada uno fija el estado COMPLETO de la ficha y avanza:
  «Igual que el mes pasado» · «Se acabó (0)» · «1 sin abrir» · «1 en uso» ·
  «1 por acabarse» · «Otro…». *Mi decisión:* si entraron rollos, aparece además
  «Igual + N sin abrir que entraron», porque es el caso más común al recibir compras.
- *Mi decisión:* **«Igual que el mes pasado» copia las CANTIDADES, no el peso.** Un peso es
  la medición de ese día; arrastrarlo valoraría un rollo ya gastado como si estuviera
  medido. La tarjeta muestra «Pesado el mes pasado: 600 g» como referencia y «Otro…» deja
  pesar de nuevo. Sin peso nuevo, la casilla queda estimada.
- «Otro…» abre las tres cantidades y, para las casillas abiertas, el peso opcional (el
  mismo `PesoDelRollo` de hoy).
- Atrás / saltar; lo ya respondido se ve marcado. Todo va al borrador local compartido.

Al terminar, **resumen**: solo las fichas que cambiaron frente al mes anterior (antes →
ahora), el resto colapsado («21 sin cambios»), el valor que va a quedar separado en
«Sellados $X · Abiertos pesados $Y · Abiertos estimados $Z» (lo estimado llega en la
Fase 2; antes de ella, la tercera parte no aparece), y **«Guardar y cerrar»**. Si todavía
no es el último día, el botón se ve deshabilitado con «Podrás cerrar desde el DD/MM» y el
borrador queda guardado.

Antes del resumen, la pregunta **«¿Hay algún rollo que no esté en la lista?»**: deja
**reactivar** una ficha agotada, descontinuada o solo para pedido especial (se agrega al
final y se cuenta como las demás). *Decisión al planificar:* no existe un endpoint para dar
de alta una ficha suelta —nacen al registrar una compra o recibir una factura— y
`FichaDialog` solo edita; por eso, para un filamento nuevo, la pregunta enlaza a «regístralo
como compra» (`/filament/compras`).

**1.2 Sugerir descontinuar** (shared + web). Después de cerrar (en el resumen del modo
rápido y en la pantalla del mes cerrado): «Estas N fichas no se usan desde hace 3 meses.
¿Descontinuarlas?», con casillas marcadas por defecto y un botón que usa el
`POST /materials/status-batch` existente.
Criterio (función pura en shared, con tests): ficha `ACTIVE`, **0 rollos** en el mes que
se acaba de cerrar, y **ninguna compra** (`Expense` con `materialId`, cualquier
`isInvestment`) con fecha desde el primer día de hace 2 meses (o sea, el mes cerrado y los
dos anteriores). `SOLO_PEDIDO_ESPECIAL` no se sugiere: ya está fuera de la reposición.
*Mi decisión:* una ficha creada en esos 3 meses tampoco se sugiere (no tuvo tiempo de
usarse).

**1.3 Recordatorio** (shared + web). `conteoDeStockPendiente` avisa además **el último día
del mes en curso** (misma regla de fecha que `canCloseMonth`) si ese mes no está cerrado:
«Te toca contar el filamento de noviembre». El enlace va al **modo rápido**. Se mantiene el
aviso actual de meses anteriores sin cerrar.

**1.4 Fechas del encargo** (Prisma + API). `Order.readyAt` y `Order.deliveredAt`
(`DateTime?`). Se fijan al pasar a `READY` / `DELIVERED`; *mi decisión:* si el encargo
vuelve a un estado anterior se borran, y pasar directo a `DELIVERED` fija las dos si
`readyAt` estaba vacía. Sin backfill (no hay de dónde sacarlo). No se muestran todavía.

### Fase 2 — Valor estimado de los rollos abiertos sin pesar

**Configuración → Filamento:** dos ajustes en `Settings`, fracciones:
`filamentoEstimadoEnUso` = 0.5 y `filamentoEstimadoPorAcabarse` = 0.15, editables
(0 a 1). Junto al catálogo de carretes, con una línea que explique que el peso, si está,
siempre manda.

**Congelado al cerrar:** `StockCount` suma `inUseGramosEstimados Int?` y
`runningGramosEstimados Int?`. Al cerrar, por casilla abierta:
`rollos sin pesar de la casilla × fracción × rollGrams` (redondeado a gramo), donde
«rollos sin pesar» es `inUse` si no hay peso, o `inUse − 1` si hay uno pesado (hoy ese
resto vale 0). Se escribe en la misma transacción del cierre; un mes ya cerrado no se toca.
Los cierres anteriores a esta fase quedan con null = $0, como estaban. **Para aplicarlo a
noviembre el dueño reabre y vuelve a cerrar el mes.**

**Valoración** (`valorDelInventario`): el valor de una casilla abierta = gramos pesados (si
hay) + gramos estimados congelados, × promedio / `rollGrams`. El resultado separa
`sellados`, `abiertosPesados`, `abiertosEstimados` y sigue contando
`rollosSinPesar` (ahora «estimados, no pesados») para el aviso. La tarjeta de valor muestra
las tres partes. Lo estimado alimenta inventario, resultado del negocio y ganancia, por los
mismos caminos que hoy (`valuarConteo`, `summary`, aviso de reabrir).

**El ajuste del consumo — el punto delicado.** Hoy el «crédito pendiente» de
`consumo-de-filamento.ts` existe porque un rollo sin pesar valía 0 (dado por consumido
entero). Con estimación eso ya no pasa, pero cuando un rollo estimado se pesa después, su
valor salta (arriba o abajo) por una corrección de MEDICIÓN, no de consumo. Requisito: esa
diferencia va al **ajuste por medición**, no al consumo, y no enciende
`mesesConConsumoNegativo`. Los estados por casilla pasan a ser: *vacía* · *presente sin
valor* (cierre viejo, $0) · *presente y estimada* · *presente y pesada*; y los meses viejos
(sin estimado, valor 0) deben seguir calculando exactamente lo mismo que hoy.

*Mi decisión (principio del ajuste):* **si la BASE de valoración de una casilla cambia
entre dos cierres** (sin valor → estimada, sin valor → pesada, estimada ↔ pesada), la
diferencia de valor de esa casilla es **ajuste por medición**; si la base es la misma
(estimada → estimada, pesada → pesada), la diferencia es **consumo**. Casilla que se vacía:
su valor previo es consumo, sea cual sea la base. Costo conocido y aceptado: el mes en que
una casilla cambia de base, lo que realmente se gastó de ESE rollo ese mes queda dentro del
ajuste y no del consumo. Es raro (pasa cuando se pesa por primera vez o se deja de pesar) y
es preferible a un consumo negativo falso.

El caso que va a pasar PRIMERO: **reabrir noviembre y cerrarlo con estimados**, con octubre
en $0. Es *sin valor → estimada*: ajuste, no consumo negativo. Debe tener su test con los
números del cierre real (14 en uso, 6 por acabarse).

El algoritmo concreto lo decide quien construya, pero tiene que venir con tests de:
sin valor → estimada (el de noviembre), estimado → pesado más alto, estimado → pesado más
bajo, pesado → estimado, estimado → estimado (consumo normal), estimado → vacío (se
terminó), sellado → pesado al toque, y un historial viejo con $0 que no cambia.

### Fase 3 — Reposición según el consumo

Consumo por color (agrupando como `restockByColor`: tipo + color, no marca), en
**rollos-equivalentes**: sellado = 1; abierto pesado = gramos/`rollGrams`; abierto sin
pesar = sus gramos estimados congelados/`rollGrams` y, en un cierre viejo sin estimado, la
fracción ACTUAL de Configuración (*mi decisión*: esto es un pronóstico, no plata; usar la
de hoy para el pasado no mueve ningún número de dinero).

Límite conocido y aceptado: un rollo que sigue «en uso» entre dos cierres sin pesarse
aporta consumo 0 aunque se haya gastado; el promedio tiende a SUBESTIMAR. Por eso el texto
dice «~» y el pedido sugerido redondea hacia arriba. Pesar mejora el pronóstico.
`consumo del mes = cierre anterior + rollos comprados en el mes − cierre actual`, promedio
de los **últimos 3 cierres** con dato (con 1 o 2 se usa lo que hay y se dice; con 0, no se
muestra). Consumos negativos de un mes (conteo raro) se tratan como 0 en el promedio.

En «Hay que reponer», por color: «~3 rollos/mes · te quedan 1,6 · alcanza para ~10 días».
«Armar pedido con lo que falta» se ordena por días que alcanza (menos primero) y sugiere
`max(1, ceil(consumo mensual − lo que queda))` rollos en vez del 1 fijo
(`ROLLOS_SUGERIDOS`). Sin consumo conocido, sigue el 1 de hoy.

## Lo que queda a criterio de quien construya

- Estructura de componentes del modo rápido, animaciones, gestos (deslizar).
- El algoritmo del ajuste por medición, con los tests listados.
- Cómo se ve el resumen y la sugerencia de descontinuar (lista con casillas, a gusto).
- Nombres de funciones nuevas de shared.

## Versionado y despliegue

Cada fase es su propio lote de commits y su propio push (cada uno con OK del dueño):
- Fase 1: shared minor (descontinuar + recordatorio), migración de `Order` (`pg_dump` antes).
- Fase 2: shared minor, migración de `Settings` y `StockCount`. Tras desplegar, el dueño
  reabre noviembre y lo vuelve a cerrar.
- Fase 3: shared minor, sin migración.

## Consumo según los encargos: medido el 2026-12-01

El dueño pidió retomarlo después de desplegar la fase 3. Se midió en producción (solo
lectura) y **sigue sin haber con qué**:

| Lo que haría falta | Lo que había el 2026-12-01 |
|---|---|
| Saber cuándo se imprimió cada encargo | 0 de 61 encargos con `readyAt` o `deliveredAt` (se guardan desde el 30/11) |
| Saber de qué ficha es cada línea | 1 de 61 encargos con una línea ligada a un producto (`productId`); el resto es texto libre |
| Saber qué COLOR se gastó | Los 36 productos con costeo están costeados con «PLA (promedio)», no con un color |

Aunque se junten las fechas, la app no sabría si un llavero salió en rojo o en negro. El
requisito de fondo es que **una línea de encargo apunte a un filamento concreto** (una
ficha de `Material`, o un mapeo de la opción «Color» de la tienda a una ficha), y eso
cambia cómo se cargan los encargos: es una decisión del dueño, no un detalle técnico.

Mientras tanto, lo que más mejora el pronóstico de la fase 3 es **pesar los rollos
abiertos al cerrar el mes**: sin peso, un rollo que sigue «en uso» entre dos cierres
aporta consumo 0. Volver a evaluarlo hacia febrero de 2027, con dos o tres meses de
fechas de encargo.
