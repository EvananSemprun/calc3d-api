# Fase 3 — Reposición según el consumo · plan

Spec: `docs/superpowers/specs/2026-11-30-conteo-rapido-filamento-design.md` §Fase 3.
shared 0.110.0 → **0.111.0**. Sin migración. La API va antes que el panel (campo nuevo
opcional en cada grupo de reposición: un panel viejo lo ignora, un panel nuevo tolera
que falte).

## Global

- Agrupar por `restockKey` (tipo + color, sin marca), la MISMA clave de la lista.
- Rollos-equivalentes: sellado = 1; abierto pesado = gramos / `rollGrams`; abiertos sin
  pesar = sus gramos estimados congelados / `rollGrams`; en un cierre viejo sin estimado,
  rollos × fracción ACTUAL de Configuración (es pronóstico, no plata).
- `consumo(N) = equiv(N−1) + rollos comprados en N − equiv(N)`, solo si N y N−1 están
  CERRADOS; negativo → 0. Promedio de los últimos 3 consumos con dato; 0 consumos → sin
  pronóstico.
- Días que alcanza = `floor(quedan / porMes × 30)`; sin consumo (porMes 0) → null.
- Pedido: `max(1, ceil(porMes − quedan))` por color; sin pronóstico → `ROLLOS_SUGERIDOS`.
  El pedido se ordena por días (menos primero; sin dato al final, conservando el orden).

## Tareas

1. **shared** `calc/pronostico-de-reposicion.ts` (+ spec): `rollosEquivalentes`,
   `pronosticoPorColor`, `rollosParaElPedido`. `RestockGroup.pronostico?` opcional.
   `suggestRestockLines` usa el pronóstico para cantidad y orden. Bump de versión.
2. **API** `FilamentService.summary`: cargar los cierres hasta el mes (conteos + meses
   cerrados), las compras por mes (de `comprasHasta`, ya cargadas) y las fracciones de
   `Settings`; adjuntar `pronostico` a cada grupo. Spec del servicio con números a mano.
3. **Panel** `sync:shared`; `RestockCard` muestra «~3 rollos/mes · te quedan 1,6 · alcanza
   para ~10 días» (y «con N meses» si son menos de 3); el texto del botón deja de decir
   «a un rollo cada una». Specs de pantalla.
4. Revisión final, CLAUDE.md de los dos repos, verificación en el navegador.

## Review focus

- Un color con fichas de marcas distintas: suma todas (también descontinuadas).
- Meses cerrados no consecutivos: no forman par.
- `rollGrams` 0 o ausente: no dividir por cero (cae a la fracción).
- Un mes con conteo raro (consumo negativo) cuenta como 0 en el promedio, no se salta.
- Mes abierto: sin pronóstico (la lista ya viene vacía).
