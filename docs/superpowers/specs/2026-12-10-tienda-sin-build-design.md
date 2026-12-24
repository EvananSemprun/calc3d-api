# La tienda lee todo de la API, sin build — diseño

**Repo:** `calc3d-landing` (Astro + React islands, Cloudflare Pages, https://bananolab-3d.com).
**Fecha:** 2026-12-10. **Pedido por:** el dueño.

## Por qué

El dueño carga categorías y productos en el panel y quiere verlos en la tienda en el
acto, sin reconstruir el sitio. Hoy no puede: **6 de sus 11 categorías dan 404**
(hogar, sanrio, esculturas, juguetes-anti-estres, llaveros, coleccion-marvel, medido el
2026-12-10), porque `/tienda/<cat>/` solo existe si el último build la generó. Sus
palabras: «es más fácil que yo cargue y en base a lo que yo cargue se muestre en la
página». Trabajar así «de verdad no me parece cómodo».

## Decisiones del dueño (no reabrir)

- **Se pierde el SEO y la vista previa de WhatsApp por página, a propósito.** Se le
  ofrecieron el build automático (conservaba las dos cosas) y el rescate de categorías;
  eligió la tienda sin build. Un enlace compartido de un producto o una categoría va a
  mostrar la tarjeta genérica del sitio, no la del producto. Esto **revierte** la decisión
  del 2026-11-09 («El build hornea, y el navegador REFRESCA») del `CLAUDE.md` de la
  tienda, que justificaba el HTML horneado por Google y WhatsApp.
- **Se mantiene Astro.** Se descartó reescribir en React + Vite: mismo resultado para
  él, varios días más, y se perdían los tests.

## Objetivo

Cualquier cosa que el dueño carga o cambia en el panel —categoría, subcategoría,
producto, colección, banner, precio, visibilidad— se ve en la tienda **la próxima vez que
alguien abre o recarga la página**, sin despliegue. Ninguna dirección de la tienda
depende de que un build la haya visto.

## No-objetivos

- No se rediseña nada: las pantallas se ven igual que hoy una vez cargadas.
- No se toca la API ni el panel (los endpoints públicos ya dan todo lo necesario).
- No se busca SEO de reemplazo (prerender, funciones de Pages, metaetiquetas dinámicas).

## Anti-objetivos (sería un fracaso aunque funcione)

- **Que una página real quede tapada.** El 2026-11-08 un `_redirects`
  (`/producto/* -> /p/ 200`) hizo que TODAS las fichas existentes devolvieran la
  cáscara: Pages aplica las reglas de `_redirects` **antes** que los archivos estáticos.
  Con este diseño eso deja de ser un problema porque los archivos por ítem desaparecen,
  pero cualquier regla que coincida con una página estática que siga existiendo (`/`,
  `/tienda/`, `/impresion-3d/`) la va a tapar igual.
- **Que una categoría o un producto inexistente parezca un error del sitio** (pantalla
  en blanco, spinner infinito). Tiene que decir que no existe y ofrecer volver.
- **Que el cambio pase a producción sin probarlo en Pages.** `astro preview` no lee
  `_redirects`: la única prueba válida de las reglas es un despliegue de Pages.

## Cómo funciona hoy (lo que cambia)

- Hornean en el build y **refrescan en vivo** al abrir (`useEnVivo`, `lib/vivo.ts`):
  catálogo general y de categoría, ficha, relacionados, destacados y categorías del
  inicio, banners, colección de la portada. Esto ya cumple el objetivo para el contenido.
- **Lo que depende del build y es el problema:**
  1. Las **direcciones**: `tienda/[categoria]/index.astro`,
     `tienda/[categoria]/[subcategoria]/index.astro`, `producto/[slug].astro`,
     `coleccion/[slug].astro` usan `getStaticPaths` sobre `cargarTienda()`.
     Producto y colección nuevos ya los rescata la 404 (`RescatarProducto`,
     `RescatarColeccion`); categorías no.
  2. El **índice del buscador** (`pages/indice-busqueda.json.ts`, lo pide
     `Buscador.tsx`): un producto nuevo no se encuentra buscando.
  3. Los **enlaces de categorías del pie** (`Base.astro` → `Footer categorias={raices}`),
     en todas las páginas: una categoría nueva no aparece ahí.
  4. Lo que `ListadoCatalogo.astro` deriva en el servidor para una categoría: título,
     migas, banner inicial, subcategorías como insignias, botón de volver a la madre.

## Enfoques considerados

| Enfoque | Qué cuesta | Decisión |
|---|---|---|
| **A. Astro con cáscaras** — las páginas por ítem se reemplazan por 3 páginas fijas que arman todo en el navegador; `_redirects` manda cada familia de direcciones a la suya. | Reusa los componentes en vivo y sus tests. ~1-2 días. | **Elegido.** |
| B. Reescribir en React + Vite con enrutador en el navegador | Reescribe también inicio, impresión 3D y estructura; se pierden tests. Varios días más. | Descartado por el dueño. |
| C. Build automático disparado por la API (deploy hook) | Conserva SEO y WhatsApp; espera ~2 min por cambio. | Descartado por el dueño. |

## Diseño (enfoque A)

### 1. Tres cáscaras

| Direcciones | Cáscara | Qué arma en el navegador |
|---|---|---|
| `/tienda/<cat>/`, `/tienda/<cat>/<sub>/` | catálogo de categoría | lee el slug (o los dos) de `location.pathname`, pide categorías y productos, y dibuja lo mismo que hoy `ListadoCatalogo` para una categoría: título, migas, banner, insignias de subcategorías, botón «← madre» y la isla `Catalogo` con `cat`/`sub` |
| `/producto/<slug>/` | ficha | lo que hoy hace `RescatarProducto` → `FichaEnVivo inicial={null}`, más `RelacionadosEnVivo` y el banner de su categoría como la página actual |
| `/coleccion/<slug>/` | colección | lo que hoy hace `RescatarColeccion` → `PaginaColeccion inicial={null}` |

- Las tres son páginas **estáticas fijas** del build (no dependen del catálogo) en
  rutas que **no coinciden** con ninguna dirección pública. El nombre es del builder.
- Las rutas `[categoria]`, `[subcategoria]`, `producto/[slug]` y `coleccion/[slug]` **se
  borran**. Los rescates de la 404 (`RescatarProducto`, `RescatarColeccion` y el script
  `is:inline` que esconde el cartel) **se borran**: la 404 vuelve a ser solo el cartel.
- **Las funciones puras se reusan, no se reescriben**: el listado de una categoría sale
  de `listadosDe` / `vistaDeListado` / `bannerDeCategoria` / `relacionadosDe` como hoy,
  ahora ejecutadas en el navegador. Es la regla 1 de «El build hornea…»: una sola
  definición.
- Mientras carga: un esqueleto (ya existe `EsqueletoFicha`; el catálogo necesita uno
  equivalente). El `<title>` se fija con JS al llegar el dato (como ya hace
  `tituloDeFicha`), con la marca sola mientras tanto.
- **Slug inexistente** (la API dice que no está, o la categoría no está en la lista):
  un mensaje en la misma cáscara («Esta categoría no existe o ya no está publicada» /
  el equivalente del producto) con «Ver el catálogo». El estado HTTP es 200; está
  aceptado (sin SEO no hay a quién mentirle).
- **API caída**: mensaje de que no se pudo cargar, con «Reintentar» (recargar). Ya no hay
  nada horneado que mostrar en estas tres direcciones.

### 2. `public/_redirects`

Reglas de reescritura (código **200**, no redirección) de cada familia a su cáscara.
Tienen que cubrir con y sin barra final, y **no** pueden coincidir con `/tienda/` (que
sigue siendo la página estática del catálogo general). Ejemplo de la forma, a ajustar
por el builder:

```
/tienda/:cat/:sub/  /<cascara-categoria>/  200
/tienda/:cat/:sub   /<cascara-categoria>/  200
/tienda/:cat/       /<cascara-categoria>/  200
/tienda/:cat        /<cascara-categoria>/  200
/producto/*         /<cascara-ficha>/      200
/coleccion/*        /<cascara-coleccion>/  200
```

⚠️ Hay que comprobar que `/tienda/:cat/` **no** atrape `/tienda/` ni el archivo del
índice del buscador si siguiera existiendo, y que las cáscaras reciban la URL original en
`location.pathname` (con una reescritura 200 la barra de direcciones no cambia).

### 3. Lo que sigue estático y por qué está bien

- `/` (inicio), `/tienda/` (catálogo general), `/impresion-3d/`, `404`: no dependen de
  qué categorías o productos existen; su contenido ya se refresca en vivo. El build
  sigue pidiéndole datos a la API para su primer pintado.
- ⚠️ **Decisión del builder con un criterio fijo**: el build puede seguir fallando si la
  API está caída (hoy es así a propósito), pero ya no debería necesitarla para nada que
  no sea el primer pintado de esas páginas. Si es simple que el build no dependa de la
  API en absoluto, mejor; no es obligatorio.

### 4. Buscador

`Buscador.tsx` deja de pedir `/indice-busqueda.json` y arma el índice con
`indiceDeBusqueda(productos)` sobre la lista de la API (`fetchProductos`), la primera
vez que alguien enfoca el campo, como hoy. `pages/indice-busqueda.json.ts` se borra.

### 5. Pie de página

Los enlaces de categorías del pie se refrescan en vivo con las raíces de la API
(`raicesConProductos`), con lo horneado como primer pintado. Una categoría nueva tiene
que aparecer en el pie sin build.

### 6. Sitemap

Queda con las páginas estáticas solamente. El filtro de `astro.config.mjs` que excluía
`/tienda/sin-categoria/` y `/p/` se ajusta a lo que exista; las cáscaras van fuera del
sitemap y con `noindex`.

### 7. Casos borde (decisiones tomadas al escribir el diseño)

- **`/tienda/sin-categoria/` se conserva**: la cáscara lo resuelve con el mismo
  `listadosDe`, que ya arma ese listado de huérfanos.
- **Categoría sin productos publicados (decisión del dueño, 2026-12-10): sigue
  escondida** — no sale en chips ni en el pie hasta su primer producto publicado (como
  hoy, `raicesConProductos`). Si alguien abre su dirección, la cáscara dice «Por ahora no
  hay productos en esta categoría» con el botón al catálogo, **no** «no existe». Medido el
  2026-12-10: llaveros, hogar, sanrio y esculturas están así.
- **«No existe»** = el slug no está entre los listados de `listadosDe` **ni** entre las
  categorías que devuelve la API.
- **Una hija cuya madre no existe** se sigue tratando como raíz, como hoy en `listadosDe`.
  Un enlace con la madre equivocada da «no existe» (no se redirige).
- **Peticiones**: las islas de una misma página comparten UNA petición por recurso
  (categorías, productos, info), con una promesa a nivel de módulo; el pie y el buscador
  no suman peticiones propias si la página ya pidió lo mismo. Sin caché entre páginas.
- **Direcciones fuera de las reglas** (`/tienda/a/b/c/`, `/producto/` sin slug): la 404
  real de Pages. Las reglas solo cubren uno y dos segmentos bajo `/tienda/` y uno bajo
  `/producto/` y `/coleccion/`.
- **Vista previa**: la verificación se hace empujando a una rama que no sea `main`. Si
  Pages no genera la URL de vista previa, se para y se le pregunta al dueño; no se crea
  otro proyecto de Pages por iniciativa propia. Ese push, como todo push, va con el OK
  del dueño.

## Pruebas

- Las tres capas del proyecto: función pura (las que ya existen siguen verdes), pantalla
  (cada cáscara: que lea el slug de la URL, que pida a la API, que dibuje título,
  migas, subcategorías y productos; slug inexistente; API caída) y el resultado del build
  (`test:dist`: que ya no existan `tienda/<cat>/index.html` ni `producto/*/index.html`,
  que existan las tres cáscaras y que `_redirects` tenga las reglas).
- Validar los tests nuevos por mutación (que la mutación compile).
- **Verificación en Pages antes de `main`**: un push a una rama que no sea `main` crea un
  despliegue de vista previa de Pages (comprobar que el proyecto esté así configurado; si
  no, avisar al dueño antes de tocar nada). Ahí medir: las 7 categorías de producción con
  productos los muestran y las 4 vacías dicen que no hay productos; una subcategoría; 3 fichas; una colección; un slug
  inventado de cada familia; `/`, `/tienda/` e `/impresion-3d/` siguen siendo sus
  páginas (no la cáscara); buscar un producto; los enlaces del pie. A 390×844 y en
  escritorio.
- Recién con eso, el dueño da el OK para `main` (un push a `main` ES el despliegue).

## Lo que queda a criterio del builder

- Nombres y rutas de las cáscaras, forma exacta de las reglas de `_redirects`.
- Cómo comparten código la cáscara de categoría y `ListadoCatalogo.astro` (por ejemplo,
  un componente React para la cabecera usado por las dos).
- El esqueleto del catálogo.
- Actualizar el `CLAUDE.md` de la tienda: la sección «El build hornea, y el navegador
  REFRESCA» y la del rescate de la 404 quedan revertidas, y hay que decirlo con la fecha
  y la decisión del dueño, no borrarlas sin rastro.
