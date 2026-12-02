# Texto de promoción por producto — diseño corto

Fecha: 2026-11-29. Pedido del dueño: guardar en cada producto de la tienda un
texto para promocionarlo por WhatsApp y copiarlo desde la tarjeta del listado
(Tienda) sin entrar a la ficha, con un aviso «Texto copiado».

## Decisiones del dueño
- El texto lleva **datos que se rellenan solos al copiar** (para no mandar un
  precio viejo).
- **Se puede modificar siempre**: el texto base en la ficha (se guarda) y,
  además, el texto ya rellenado en una vista previa editable de la ficha, para
  retocar solo esa vez (NO se guarda).

## Enfoques
| | Enfoque | Por qué sí / no |
|---|---|---|
| ✅ | Texto base guardado en la ficha + función pura en `shared` que rellena; la usan la tarjeta y la ficha | una sola regla; la tarjeta y la ficha copian lo mismo |
| ✗ | Texto fijo sin datos | se queda viejo al cambiar el precio (descartado por el dueño) |
| ✗ | Rellenar en el servidor | no aporta: el texto es privado del dueño y el panel ya tiene el producto |

## Diseño
- **Dato:** `StoreProduct.promoText String?` (migración aditiva, nullable).
  Contrato: `promoText: z.string().max(2000).nullable().optional()` en los
  campos de la ficha. ⚠️ **Privado:** NO se agrega a la proyección pública
  (`store-public.service.ts`, lista blanca a mano); test que lo exige.
- **Datos que se rellenan** (función pura `rellenarTextoPromo(texto, producto,
  urlTienda)` en `shared`):
  - `{nombre}` → el nombre de la ficha.
  - `{precio}` → precio de lista, `$2,50` (coma decimal, 2 decimales).
  - `{tramos}` → `5 u: $2,10 · 10 u: $1,90` ordenado por cantidad; usa
    `precioConTramos(precio, minQty, tramos, 0)`, así los tramos viejos por %
    también salen en precio. Sin tramos → cadena vacía.
  - `{enlace}` → `${urlTienda}/producto/${slug}`.
  - Un dato desconocido (`{precios}`) **se deja tal cual** y la función lo
    reporta.
- **Avisos (función pura `avisosDeTextoPromo`)**, que la ficha muestra en ámbar y
  no bloquean: dato desconocido; `{enlace}` con la ficha en borrador (el enlace
  no abre nada); `{tramos}` sin tramos.
- **Ficha (panel):** sección «Texto de promoción (WhatsApp)»: `Textarea` (texto
  base, se guarda con el resto de la ficha), botones para insertar cada dato en
  el cursor, avisos, y una **vista previa editable** del texto rellenado con
  botón «Copiar» (lo editado ahí no se guarda; vuelve a rellenarse si cambia el
  texto base).
- **Tarjeta de Tienda:** botón «Copiar texto» como hermano del enlace (igual que
  los controles de orden: siempre visible en móvil), solo si la ficha tiene
  texto. Copia el texto rellenado con `navigator.clipboard.writeText` y muestra
  `notify.success('Texto copiado')`; si el portapapeles falla, `notify.error`.
- **URL de la tienda:** el panel la toma de `VITE_STORE_URL` con
  `https://bananolab-3d.com` por defecto (no se edita ningún `.env`).
- **Despliegue:** respaldo, API (migración) → verificar `/api/health` → panel.
  `SHARED_VERSION` 0.107.0 → 0.108.0.

## Comprobación
1. Ficha: escribir «🔑 {nombre} a {precio} · al mayor: {tramos} · {enlace}» →
   la vista previa muestra los valores; guardar.
2. Tarjeta: «Copiar texto» → aviso «Texto copiado» y el portapapeles tiene el
   texto rellenado.
3. Cambiar el precio de la ficha → copiar de nuevo trae el precio nuevo.
4. `{precios}` y `{enlace}` en borrador → avisos.
5. La API pública de la tienda no devuelve `promoText`.

**Aprobado por el dueño el 2026-11-29.**


## Ampliación del 2026-12-02: `{opciones}`, `{dias}` y `{tramos}` en lista (shared 0.113.0)

Pedido del dueño, aprobado ese día. Sin migración.

**Por qué:** el texto de WhatsApp salía con los tramos en una sola línea y sin decir ni los
tamaños ni cuánto tarda, que es lo primero que pregunta el cliente.

**Qué hace cada dato**
- `{tramos}`: un tramo por línea, `• Desde 10 u: $1,25 c/u`.
- `{dias}`: `Listo en 2 días`; con opciones que tardan distinto,
  `Listo en 2 días (25 cm y 30 cm: 3 días)`; sin dato, `Entrega a convenir`.
- `{opciones}`: los grupos que cambian el precio, en lista con el precio final (lista +
  recargo); los que no, en una línea (`Color: rojo, verde, marrón o blanco`).
- Los tres están en el menú «Insertar» y tienen su aviso cuando van a salir vacíos.

**Caminos considerados**
- Calcular los textos en el panel: descartado, la regla del texto ya vive en `shared` y
  ahí están sus tests.
- Combinar los recargos de dos grupos en una tabla N×M: descartado, ilegible en WhatsApp.

**Decisiones del autor, aceptadas por el dueño**
1. Un precio entero sale sin decimales (`$6`), también en `{precio}` y `{tramos}`.
2. Los nombres de las opciones salen como están escritos en la ficha.
3. Con dos grupos que cambian el precio, cada lista suma solo su recargo.
4. El formato viejo de `{tramos}` en una línea desaparece.

**Cómo se comprueba:** el Reno copia sus cuatro tamaños en lista con «Listo en 2 días
(25 cm y 30 cm: 3 días)», y los Identificadores copian sus tramos uno debajo del otro.
Ambos casos son tests de `calc/texto-promo.spec.ts`.
