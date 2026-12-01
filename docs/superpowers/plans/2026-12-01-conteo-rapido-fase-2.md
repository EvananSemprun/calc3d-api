# Fase 2 — Valor estimado de los rollos abiertos sin pesar — plan

> Ejecución: inline, tarea por tarea (como la fase 1). Commit por tarea en `main`, **sin push**.

**Goal:** que un rollo abierto que nadie pesó deje de valer $0: se estima (en uso 50 %, por
acabarse 15 %, configurable), se CONGELA en gramos al cerrar y alimenta inventario, resultado y
ganancia, sin consumos negativos falsos.

**Spec:** `docs/superpowers/specs/2026-11-30-conteo-rapido-filamento-design.md` (§ Fase 2).

## Global Constraints

- Fracciones (0.5 = 50 %). Dinero con decimal.js. Precio = promedio ponderado (`promedioPorFicha`).
- Un mes ya cerrado NO cambia de valor si se mueve un porcentaje: los gramos estimados se congelan
  en `StockCount` al cerrar. `historico-no-cambia.spec.ts` sigue verde.
- Cierres viejos (estimado `null`) calculan EXACTAMENTE lo mismo que hoy.
- El peso, si está, manda. Una ficha sin precio sigue sin precio (no se estima).
- shared 0.109.0 → **0.110.0** (SHARED_VERSION + package.json, los dos repos).
- UI en español con tuteo; el guardián de voseo rechaza -ás.

## La decisión del algoritmo (la deja el spec a quien construya)

Cada casilla tiene una BASE: *vacía* (V) · *sin valor* (S, cierre viejo) · *estimada* (E) ·
*pesada* (P). El crédito pendiente de `consumoPorMes` pasa a ser **con signo**:

| Transición | Crédito |
|---|---|
| a V o a S | 0 (igual que hoy) |
| S → E o S → P | `v` (nace: ese valor ya se contó como consumo cuando valía 0) |
| E ↔ P (cambio de base con valor) | `C_prev + (v − v_prev)` → la diferencia es **ajuste** |
| misma base, o desde V | `C_prev ≥ 0 ? min(C_prev, v) : C_prev` (igual que hoy para P) |

**Ruling:** el spec dice «si la base cambia, la diferencia es ajuste». Se cumple en el MES del
cambio, pero el ajuste se arrastra como crédito y se libera después, para que el acumulado siga
cerrando (`Σ consumos = compras − estante honesto`), que es la propiedad que fija la suite del
consumo. Leído literal (ajuste suelto, sin arrastre) el sobreconteo de octubre quedaría para
siempre. Costo si está mal: el consumo de los meses siguientes sale algo más bajo mientras se
liberan los créditos de noviembre.

Consecuencia que hay que decirle al dueño: re-cerrar noviembre sube la TARJETA de valor, pero
la ganancia acumulada no salta ese mes (el ajuste lo compensa); se va reconociendo a medida que
esos rollos se gastan.

## Tareas

1. **shared — motor.** `gramosEstimadosDeCasilla`, `FichaValorizable.gramosEstimados` →
   `abiertosEstimados`, `RolloDelMes.estimado` + crédito con signo, contadores por signo del
   delta. Settings schema: `filamentoEstimadoEnUso`/`PorAcabarse` (0..1). `StockCountRow`
   no cambia. Tests: las 8 historias del spec + el caso de noviembre (14 en uso, 6 por acabarse)
   + que las historias viejas no cambian.
2. **API — migración + cierre.** Settings (Float, defaults 0.5/0.15) y StockCount
   `inUseGramosEstimados`/`runningGramosEstimados Int?` (aditiva). `closeMonth` congela el
   estimado; `summary`, `impactoDeReabrir` y `ConsumoService.valuarConteo` lo valúan.
3. **Web.** Configuración → Filamento (los dos %); `ValorCard` con tres partes y textos
   corregidos (no es «última compra», es promedio pagado); encabezado «valen 0» → estimados;
   textos del ajuste en Análisis.

## Review Focus

- Re-cerrar un mes reabierto vuelve a calcular el estimado con el % de HOY (es lo pedido).
- Casilla con 2 rollos y uno pesado: estima solo el otro.
- `rollGrams` 0 o ficha sin precio: no rompe, vale 0.
- Fracción 0: la casilla queda como «sin valor», no como estimada en 0.
