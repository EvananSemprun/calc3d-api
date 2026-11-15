# El filamento es inventario, no gasto del día que se compra

**Fecha:** 2026-11-13 · **Estado:** diseño cerrado con el dueño y revisado por un
constructor ajeno. Sin plan todavía.

---

## Por qué

Hoy cada rollo que llega se resta entero del resultado, aunque siga sin abrir en
el estante. Eso subestima la ganancia, y la ganancia no es decorativa:
`equipmentRecovery` la usa para decidir cuánto hay disponible para reponer
equipos, así que una ganancia baja **frena la reposición** de máquinas ya pagadas.

El dueño lo vio el 12/11: marcar como recibida la factura C-0001 de StratoFill
($260 de filamento que seguía en el estante) tiró la ganancia acumulada de
**+$191,23 a −$48,77**. No pasó nada en el negocio; solo llegó material.

**Medido en producción el 13/11:** ingresos $3.112,83 · gastos operativos
$3.130,80 · **ganancia acumulada −$17,97**, con $1.863,91 de compras de
filamento adentro.

## La regla

```
consumo del período = inventario inicial + compras del período − inventario final
```

Sobre toda la historia el inventario inicial es cero, así que:

> **La ganancia acumulada sube exactamente el valor del inventario de hoy.**

**Caja y Deuda no cambian en nada.** La plata salió el día que compraste.

## La restricción que manda sobre todo lo demás

> **«Lo único que necesito es que los datos sean reales en base a lo que está
> registrado.»** — el dueño, 13/11

De ahí sale todo lo que sigue, y es lo que hay que defender ante una duda que
este documento no cubra: **ante la falta de un dato, vale 0 y se avisa; nunca se
estima.**

Esto **mató la convención de fracciones** (`sealed: 1, inUse: 0.5,
running: 0.125`) que `valor-inventario.ts` trae escrita y que el roadmap daba
por buena. No se usa. `FRACCIONES_DE_ROLLO` se borra.

**Por qué importaba tanto:** de los 26 rollos de octubre solo **8 estaban sin
abrir**. Según qué se suponga de los otros 18, el estante vale $187,72, $332,98
o $556,74 — **$369 de diferencia, más que el propio inventario**.

## Objetivos

- El filamento se resta cuando se consume, no cuando llega.
- Todo número sale de algo registrado. Lo que falta vale 0 y se avisa.
- Caja y Deuda quedan idénticas, al centavo.
- **Una sola definición de ganancia en toda la app.**

## No objetivos

- **Insumos con stock** (argollas, bolsitas, imanes): mismo trato, segunda fase.
  Son $118,37 contra $1.863,91 de filamento —el 6 %— y **no tienen conteo
  mensual**, así que habría que construirles uno.
- **Estimar el consumo del mes abierto.**
- La calculadora y el precio al que se cotiza: no se tocan.

## Anti objetivos (sería un fracaso aunque funcione)

- **Que Caja muestre el consumo como plata saliendo.** Contaría dos veces.
- **Que queden dos definiciones de ganancia** con números distintos según la
  pantalla.
- **Que un rollo valga algo que nadie midió.**
- **Que corregir una configuración reescriba en silencio un mes cerrado.**

---

## Las decisiones del dueño

### 1. Un rollo vale el promedio de lo que pagaste, cortado a ese mes

Promedio ponderado (PMP) por ficha: `suma(amount) / suma(quantity)`,
**contando solo las compras hasta el final del mes que se está valuando**.

⚠️ El corte importa: valuar agosto con precios de octubre cambia el inventario
de cada mes y, con él, el número titular. El repo ya decidió esto antes —
`FilamentService.purchasedUpTo` corta en el mes porque «mirar un mes de agosto
con compras de octubre sería hacer trampa» (`filament.service.ts:446-460`).
**Medido:** con corte, octubre pasa de $187,72 a **$186,47**.

El **costo por gramo** = `PMP / Material.rollGrams`.

⚠️ **`valorDelInventario` hoy usa `Material.rollPrice`**, el precio de la última
compra — costo de reposición. El propio módulo lo advierte en su cabecera. Hay
que cambiarle el precio de entrada.

**Por qué el promedio y no la reposición:** con costo de reposición, si sube el
precio del PLA la ganancia sube sin que se venda ni se consuma nada.

**Qué compras entran en el promedio** — *decisión del ingeniero*:

- **Las de $0 quedan afuera**, de numerador y denominador. El precedente está
  escrito en `filament-type-price.ts`: «el gasto en $0 es verdadero y se queda
  en el ledger, pero no es una señal de precio». Es el rollo regalado.
- **Las de cantidad nula o 0 quedan afuera.** Hoy no existe ninguna, pero
  `purchaseCostPerRoll(amount, quantity ?? 0)` las admite; si entraran, sumarían
  al numerador sin sumar al denominador e **inflarían** el costo de la ficha.
- Una ficha **sin ninguna compra válida** no vale 0: cae en `sinPrecio`, sus
  rollos se cuentan aparte y se avisan. Que valga 0 en silencio sería decir
  «no vale nada» cuando lo cierto es «no sé».
- **Medido:** hay **1** compra en $0 y **1** ficha sin compra válida; esa ficha
  **no tiene rollos sin abrir en octubre**, así que hoy esto no mueve un centavo
  de la tabla de aceptación. Se escribe igual, porque mañana sí.

### 2. Hasta el cierre de octubre: solo cuentan los rollos sin abrir

No hay dato de los empezados en los meses ya cerrados, así que valen 0.

| Mes | Sin abrir | Abiertos | Inventario |
|---|---|---|---|
| Agosto | 2 | 26 | $37,00 |
| Septiembre | 4 | 24 | $90,91 |
| Octubre | 8 | 18 | **$186,47** |

### 3. Desde el cierre de noviembre: los rollos empezados se pesan

En **Stock del mes**, cada rollo «En uso» o «Por acabarse» tiene una casilla
**«Peso en balanza (g)»**.

```
gramos restantes = peso en balanza − peso del carrete vacío
valor del rollo  = gramos restantes × costo por gramo de esa ficha
```

**El carrete es el que tiene el rollo puesto AL PESARLO, no el que dijo la
compra.** Una recarga puede estar montada en un carrete reutilizable; lo que
pesa la balanza es la realidad física, no lo que declaró el proveedor.

Al escribir el peso, el panel pregunta **«¿En qué carrete está?»**, con opciones
por tipo (carrete Bambu Lab, carrete reutilizable, carrete Creality…, **«Sin
carrete»**):

- La compra dice **«con carrete»** → preseleccionado el carrete de esa marca.
- La compra dice **«recarga»** → preseleccionado el carrete reutilizable.
- La compra **no lo dice** → nada preseleccionado; hay que elegirlo.

Lo elegido **queda guardado en ese rollo** y se ofrece igual el mes siguiente;
no se vuelve a preguntar salvo que se cambie.

Los **pesos de carrete vacío son configurables por tipo**, en Configuración.

⚠️ **El dato de la compra casi no existe:** `isRefill` está registrado en **13
de 71** compras; las otras 58 están en `null`, y el schema es explícito en que
`null` significa *no se registró*, **no** «con carrete». La preselección va a
estar vacía la mayoría de las veces, y eso **no es un error**.

**Si un rollo empezado no se pesa, o no se le elige carrete, vale 0**, y entra
en el aviso del cierre: **«quedaron N rollos empezados sin pesar»**.

### 4. Se aplica a toda la historia

Agosto, septiembre y octubre cambian sus números. Es la única forma de que el
acumulado signifique algo: si no, sumaría gastos calculados con dos reglas.

### 5. El mes abierto no estima nada

⚠️ **El plan del 12/11 decía «consumo provisional estimado por gramos». Eso no
se puede hacer:** no existe ningún campo de gramos en la base. Una `Sale`
guarda fecha, monto y cliente, y **no se ata a ningún producto costeado**
(`productId` solo aparece en los modelos de colecciones de la tienda).

El mes abierto no estima: lo comprado queda en el estante hasta el cierre, y el
panel lo dice («noviembre: $270,00 comprados, todavía en el estante»).

### 6. La carga inicial de agosto no lleva excepción

El 31/08 se cargaron como compras rollos que ya estaban abiertos. No se marca ni
se excluye: una excepción permanente por un mes de hace tres meses es deuda
escondida.

### 7. La pantalla principal usa la regla nueva

`Dashboard.tsx:171-178` calcula hoy **en el navegador**, sobre las filas crudas
de `GET /expenses`:

```ts
const gastosOperativos = gastos - inversion;
const utilidad = ingresos - gastosOperativos;
```

Eso alimenta «Gastos» y «Resultado de la operación». Con la regla puesta sería
un cuarto lector con la definición vieja, y la pantalla que más se mira diría un
número distinto del de reposición de equipos.

**Ese cálculo se muda al servidor.** Cambia la forma de la respuesta, así que el
despliegue va **API primero, panel después**, como manda `CLAUDE.md`.

⚠️ **El Dashboard permite rangos libres de fecha y el inventario solo existe en
los cierres de mes.** Un rango de diez días no tiene inventario inicial ni
final. Regla: **un rango cuenta el consumo de los meses cerrados que caigan
enteros adentro**; el filamento de los tramos sueltos queda en el estante, y la
pantalla lo dice en una línea. No se prorratea: prorratear es estimar.

### 8. El consumo por mes se ve en Filamento → Análisis

Una tabla por mes: compras, inventario al cierre, consumo y ajuste. Es la única
superficie donde la decisión 9 se puede ver; sin ella, esa decisión no tiene
efecto observable.

Hoy no existe nada que sirva: `/printers/recovery` devuelve solo acumulados,
`FilamentSummary.consumption` son **rollos** de un mes y recorta los negativos
en 0 (`stock.ts`) —justo lo que hay que poder ver—, y la hoja «Resumen» del
Excel también es acumulada.

### 9. ⚠️ El cambio de método es un término PERMANENTE, no una línea de noviembre

**Este es el punto que muerde si no se resuelve.** Al empezar a pesar, los
rollos empezados pasan de valer 0 a valer lo que diga la balanza. Como el
consumo es `inicial + compras − final`, un inventario final más grande **baja el
consumo calculado y puede darlo negativo**: noviembre aparecería como un mes que
generó plata por haber comprado filamento.

**Y no pasa una sola vez.** Un rollo sin pesar vale 0 *siempre*, y el peso no se
puede arrastrar del mes anterior (sería «un rollo que vale algo que nadie
midió»). Con 18 rollos abiertos, lo normal es pesar algunos meses sí y otros no,
así que el salto ocurre **en las dos direcciones**:

- rollos que valían 0 y se pesan → **consumo artificialmente bajo**;
- rollos pesados que el mes siguiente no se pesan → su inventario cae a 0 y
  aparece un **pico de consumo falso**.

Por eso la función pura devuelve **todos los meses** `{ consumo, ajuste }`, y el
ajuste es el delta que causaron los rollos que entraron o salieron del estado
«pesado». Va separado y con nombre:

```
Noviembre
  Consumo de filamento ................. $X
  Ajuste por cambio de medición ........ ±$Y   (rollos que entraron o salieron de «pesado»)
```

Es un número real y explicable, no una estimación. **Si se mezcla con el
consumo, el mes miente.** — *decisión del ingeniero, derivada de la regla del
dueño: todo número tiene que poder explicarse.*

### 10. El peso del carrete se CONGELA en el cierre — *decisión del ingeniero*

Los pesos de carrete son configurables, así que hay que decidir si se leen en
vivo o se congelan. **Se congelan.**

Si se leyeran en vivo, corregir «carrete Bambu Lab: 215 g → 230 g» en
Configuración **reescribiría en silencio el inventario y la ganancia acumulada
de todos los meses cerrados**. Es exactamente el modo de falla que la fase B
cerró para Caja el 13/11, y el precedente del repo es claro: una conciliación
confirmada congela sus importes.

El conteo guarda, por cada rollo pesado: **el peso en balanza, el tipo de
carrete elegido, el peso de carrete que se usó y los gramos restantes
resultantes**. Los cuatro, para que el número se pueda explicar sin depender de
una configuración que puede haber cambiado después.

Cambiar el peso de un tipo de carrete afecta **solo los cierres futuros**.

### 11. Reabrir un mes avisa qué se mueve — *decisión del ingeniero*

`reopenMonth` no toca los conteos y `closeMonth` los reescribe. Con la regla
puesta, corregir un conteo de agosto **cambia la ganancia acumulada y la cascada
de reposición de equipos**, que es lo que decide si una máquina se puede
reponer. Hoy reabrir solo mueve un consumo en rollos que nadie mira.

Mismo tratamiento que la fase B le dio a Caja: **avisar qué números se mueven
antes de re-cerrar**. El repo ya decidió cerrar este patrón dos veces.

---

## Dónde se guarda el peso — *decisión del ingeniero*

Casillas anulables en la fila del conteo (`StockCount`), una para el rollo «en
uso» y otra para el «por acabarse». **No se crea una tabla de rollos
individuales.**

**Medido:** en octubre, de **57 filas de conteo, ninguna** tiene más de un rollo
abierto del mismo tipo. El modelo permite `inUse = 3`, pero no ocurre.

**Si alguna vez ocurre:** el segundo rollo cuenta como no pesado, vale 0 y el
aviso del cierre lo dice. Degrada por el lado seguro. Si empieza a pasar
seguido, ahí conviene la tabla por rollo.

«Ese rollo» significa *el rollo que ocupa la casilla «en uso» de esta ficha*. Si
se cambia de rollo físico, se cambia el carrete a mano.

## Cómo se construye

### Las tres formas que se consideraron

**(a) Se calcula al leer, sin tocar datos. ← ELEGIDA.** La compra se guarda
igual que hoy; cambian los lugares que calculan un resultado.

**(b) Marcar la compra como inventario y crear un gasto de consumo al cerrar.**
**Descartada:** esa fila aparecería en Caja como plata saliendo y contaría dos
veces. Además escribe en el historial del dueño, y corregir un conteo viejo
obliga a reescribir filas.

**(c) Un inventario de verdad, con entradas y salidas.** **Descartada:** el
conteo mensual ya da el dato; sería una segunda fuente de verdad por varias
veces el trabajo.

### Quién aplica la regla y quién no

| Lector | Qué calcula | ¿Aplica? |
|---|---|---|
| `apps/api/src/printers/printers.module.ts:154` | `accumulatedProfit` y la cascada de reposición | **SÍ** |
| `apps/api/src/reports/reports.module.ts:92` | el reporte en Excel | **SÍ** |
| `calc3d-web/apps/web/src/pages/Dashboard.tsx:171` | «Gastos» y «Resultado de la operación» | **SÍ** (se muda al servidor, decisión 7) |
| `apps/api/src/cash/datos-de-caja.ts:89` | Caja | **NO, nunca** |

⚠️ **El lector de campañas NO está en esta tabla, y la primera versión de este
documento lo incluía por error.** `campaigns.module.ts:115` filtra
`campaignId: { not: null }` y una compra de filamento nunca lo lleva; y la
ganancia por campaña está **muerta** desde el 2026-09-07 — `emptyStats()` fija
`hasCost: false` (línea 99) y nada lo pone en `true`, así que `roi` y
`netAfterAds` salen como «—». No hay nada ahí que la regla pueda cambiar.

### Dónde vive

Función pura en `packages/shared` (fuente de verdad en `calc3d-api`), al lado de
`valor-inventario.ts`. Los tres lectores la llaman; Caja no.

⚠️ **El riesgo de (a) es que mañana nazca un lector nuevo con la regla vieja.**
Se cierra con un **test que barre el código** y se pone rojo nombrando
archivo:línea cuando alguien suma gastos operativos sin pasar por la función.

**Va en los DOS repos**, como `estado-de-ficha.inventario.spec.ts`, que existe
duplicado y cada copia recorre su propio árbol. Sin la copia del panel, el
`ingresos - gastosOperativos` del Dashboard no lo caza nadie — que es
precisamente el lector que esta revisión encontró.

## Lo que decide quien lo construya

- Nombres y el archivo exacto en `packages/shared/src/calc/`.
- Cómo se dibujan la casilla del peso, el selector de carrete, la tabla por mes
  de Análisis y la tarjeta del panel.
- Cómo se implementa el barrido (con sus propios tests de lo que caza y de lo
  que deja pasar).
- Dónde viven los pesos de carrete configurables (`Settings` de la organización
  o catálogo propio).
- Validar un peso menor al carrete o mayor al rollo, y el alta de tipos de
  carrete.

## Prueba de aceptación

Medido contra producción el 13/11, con PMP **cortado al mes** y **solo rollos
sin abrir**:

| Mes | Compras | Inventario al cierre | Consumo |
|---|---|---|---|
| Agosto | $1.290,00 | $37,00 | $1.253,00 |
| Septiembre | $108,91 | $90,91 | $55,00 |
| Octubre | $195,00 | $186,47 | $99,44 |
| Noviembre (abierto) | $270,00 | — | **$0,00** |

- Los tres consumos suman **$1.407,44**, que es `1.863,91 − 456,47` (compras
  totales menos lo que hay hoy en el estante: octubre $186,47 + noviembre
  $270,00). **Si esa igualdad no da, la regla está mal.**
  ⚠️ **CORRECCIÓN DEL 15/11: la igualdad lleva un término más, y este documento
  se contradecía a sí mismo.** La identidad completa es

  ```
  Σ consumos = compras totales − inventario final + Σ ajustes
  ```

  Los términos de inventario se telescopian y dejan **`+ Σ ajustes`**; el
  párrafo original lo omitía. Se cumple sin ese término **solo cuando ningún
  rollo cambia de estado de medición**, que es exactamente el caso de los
  números de arriba: hoy no hay un solo rollo pesado, así que Σ ajustes = 0 y
  **las tres cifras medidas siguen valiendo**.
  Lo que NO vale es llamarla «la igualdad que no caduca»: caduca en cuanto el
  dueño empiece a pesar, o sea en cuanto las tareas 4 a 6 le den la casilla.
  La **decisión 9 de este mismo documento ya lo decía** («el cambio de método
  es un término PERMANENTE, no una línea de noviembre») y esta prueba de
  aceptación no lo había propagado. Lo encontró la Tarea 2 al implementarla.
  **Lo que hay que fijar en los tests es la identidad con el término**, y el
  Σ ajustes se calcula desde las ENTRADAS: leerlo de la salida haría que un
  signo invertido cumpliera la igualdad igual.
- **Ganancia acumulada: −$17,97 → +$438,50.**
- **Caja: sin un centavo de diferencia.** Es el control que prueba que no se
  rompió lo que no se quería tocar.
- **El Dashboard y `/printers/recovery` dicen el MISMO número.**
- **Un rollo empezado sin peso vale 0** y aparece en el aviso del cierre.
- **El ajuste por cambio de medición NO se suma al consumo** (decisión 9), y
  existe en los dos sentidos.
- **Cambiar un peso de carrete no mueve ningún mes ya cerrado** (decisión 10).

⚠️ Estos números son de una medición del 13/11 y **el dueño carga datos todos
los días**. Quien implemente debe volver a medirlos antes de fijarlos en un
test, o fijar la **igualdad** (compras − inventario = suma de consumos), que no
caduca.
