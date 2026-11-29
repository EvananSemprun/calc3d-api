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
