# Generador 3D dentro del ecosistema — diseño

Fecha: 2026-12-01 · Repos: **nuevo** `calc3d-generador` (privado) + `calc3d-api` (un
endpoint) + `calc3d-web` (una entrada de menú)
Estado: **en producción desde el 2026-12-01.** Generador `ebbb24a` en
https://calc3d-generador-production.up.railway.app, API `a786dac`, panel `0d9b72f`. Sin migración.
Verificado contra producción: salud 200, todo lo demás 401 sin sesión, pase sin sesión 401,
el ítem en el bundle publicado. **Pendiente de una persona:** el clic real desde el panel
(el navegador de pruebas bloquea las pestañas nuevas). **Los broches llegaron rotos** en el
código original (`app.py` y `engine/broches.py` desfasados) y siguen así.

## Por qué

El dueño tiene un programa local, `nametag-app` (hoy en `C:\Users\evanan-it\Downloads\nametag-app`),
que genera los archivos `.3mf` listos para Bambu Studio de cinco productos: lápices,
árboles, adornos, broches y uvas. Corre solo en su PC con `run.bat`.

Dos problemas, en sus palabras y medidos:

1. **«A veces necesito usarlo en otra PC.»** Hoy no puede: hay que tener Python y la
   carpeta en esa máquina.
2. **No está versionado ni respaldado** (medido: la carpeta no es un repo git). El motor
   tiene geometría calibrada contra piezas impresas (el encaje de los broches, el formato
   3MF de Bambu); si ese disco se rompe, se pierde.

Lo quiere **dentro del mismo ecosistema** que el panel, la API y la tienda, y usable en
producción desde el navegador. **Es una herramienta interna del dueño: no se ofrece en la
tienda ni a clientes.**

## Qué es el programa hoy (medido)

- FastAPI, ~5.200 líneas: `app.py` (841) + `engine/` + cinco páginas HTML en `static/`
  (~1.900 líneas) que llaman a su propia API con rutas relativas (`/api/...`).
- Librerías Python puras: `manifold3d`, `shapely`, `fonttools`, `numpy`, `matplotlib`,
  `trimesh`, `mapbox-earcut`, `scipy`. **No llama a ningún programa de escritorio** (ni
  Bambu Studio, ni `subprocess`).
- **Sin estado**: no tiene base de datos ni guarda pedidos. Recibe nombres y devuelve el
  archivo. Usa carpetas temporales y cachés en memoria (`lru_cache`).
- **Sin login.** 28 rutas, todas abiertas.
- Su propio `CLAUDE.md` documenta cada generador con detalle; viaja con el código.

## Objetivos, no objetivos, anti-objetivos

**Objetivos**
- Abrir el generador desde cualquier PC con un navegador, entrando por el panel.
- Que solo entre quien tiene sesión válida en el panel. Un solo login.
- Versionar y respaldar el código del generador.
- No tocar la geometría ni las cinco pantallas.

**No objetivos** (decididos, no olvidados)
- Reescribir las pantallas en React dentro del panel (se evaluó y se descartó por costo;
  queda como posible paso siguiente, generador por generador).
- Que un encargo del panel abra el generador con los nombres ya cargados.
- Ofrecerlo en la tienda o a clientes.
- Guardar los archivos generados o un historial de pedidos.
- Arreglar los bugs conocidos del generador (los lista su `CLAUDE.md`: nombres con `&`
  sin escapar en el XML, el rótulo «Lapicero (10mm)», el layout de camas duplicado…).
- Uso cómodo desde el teléfono: el `.3mf` se abre en Bambu Studio, que es de escritorio.

**Anti-objetivos** (sería un fracaso aunque funcione)
- Que el servicio quede alcanzable sin sesión: es cómputo pesado gratis para cualquiera.
- Que la malla de las uvas (Aruba3D, uso personal) o la fuente Waltograph (CC BY-NC-SA)
  terminen en un repo **público**. Los repos de Calc3D son públicos; este no puede serlo.
- Que el servicio Python pueda fabricar tokens del panel, o que un pase del generador
  sirva como token de la API.
- Romper el uso local (`run.bat`) mientras esto se construye.

## Caminos considerados

| | Qué es | A favor | En contra |
|---|---|---|---|
| **A** ✅ | Servicio Python aparte en Railway, repo privado, se abre desde el panel con la sesión | Poco trabajo, no toca lo calibrado, un login | Las pantallas se ven como hoy; suma un servicio a Railway |
| B | Igual, pero las 5 pantallas reescritas en React dentro del panel | Se ve como una sola app | Varias veces más trabajo para algo que solo ve el dueño; cada generador nuevo toca dos repos |
| C | Solo repo privado, clonarlo en la otra PC | Costo cero | Pide Python en cada PC; no es web |

Reescribir el motor en TypeScript se descartó sin llegar a la tabla: la geometría ya está
calibrada y no hay equivalente directo de `manifold3d`/`shapely`.

**El dueño eligió A.** Dentro de A, eligió **abrirlo en pestaña aparte** en vez de
embeberlo en un marco dentro del panel: el marco obligaba a tocar las cinco pantallas
para que mandaran el token y a reenviarlo cada 15 minutos (lo que dura el token del panel).

## Cómo funciona

```
Panel (calc3d-web)            API (calc3d-api)              Generador (calc3d-generador)
   clic «Generador 3D»
   ───────────────────────►  POST /api/generator/pass
                              (JwtAuthGuard)
   ◄───────────────────────  { url }  ← pase de 60 s
   abre pestaña nueva: url
   ─────────────────────────────────────────────────────►  /entrar#pase=…
                                                            canjea el pase (un solo uso)
                                                            → cookie de sesión propia
                                                            → redirige a /
                                                            las 5 pantallas, sin cambios
```

### 1. El pase (API)

- `POST /api/generator/pass`, tras `JwtAuthGuard`. Sin cuerpo.
- Devuelve `{ url }`: la URL del generador con el pase **en el fragmento** (`#pase=…`).
  El fragmento no viaja al servidor ni queda en logs de acceso ni en el `Referer`.
- El pase es un JWT **firmado con un secreto propio** (`GENERATOR_PASS_SECRET`), distinto
  de `JWT_SECRET`. Con eso se cumplen las dos mitades del anti-objetivo: el generador no
  conoce el secreto del panel, y la estrategia JWT de la API rechaza un pase.
- Contenido: `sub` (userId), `organizationId`, `aud: 'generador'`, `jti` aleatorio,
  vencimiento a **60 segundos**.
- Configuración: `GENERATOR_URL` y `GENERATOR_PASS_SECRET`. Si falta alguna, el endpoint
  responde **503** con un mensaje en español (como R2 sin configurar): la API arranca igual.
  En producción el secreto sigue la regla de `jwt-secret.ts`: mínimo 32 caracteres y
  distinto de `JWT_SECRET`.
- Entra cualquier miembro válido de la organización (OWNER o COLLABORATOR). *Decisión del
  autor del diseño:* hoy hay un solo usuario; restringir a OWNER no cierra nada real.

### 2. El candado (generador)

- `GET /entrar`: página mínima y pública. Lee el pase del fragmento, lo manda por `POST`
  a `/sesion` y lo borra de la barra de direcciones.
- `POST /sesion`: verifica firma, `aud`, vencimiento y que el `jti` no se haya usado
  (registro en memoria; alcanza porque el pase muere a los 60 s y hay una sola instancia).
  Si pasa, emite una cookie de sesión **propia**: `HttpOnly`, `Secure`, `SameSite=Strict`,
  firmada con `GENERATOR_SESSION_SECRET`, de **12 horas**.
- **Todo lo demás exige la cookie.** Sin ella: las rutas `/api/*` responden 401 en JSON;
  las páginas muestran «Abrí el generador desde el panel» con el enlace a `PANEL_URL`.
  Quedan públicas solo `/entrar`, `/sesion` y una ruta de salud para Railway.
- El candado es un **middleware global con lista blanca**, no un decorador por ruta: una
  ruta nueva nace cerrada sin que nadie tenga que acordarse.
- Las cinco pantallas **no se tocan**: la cookie viaja sola porque llaman a su mismo origen.
- **Uso local**: `run.bat` tiene que seguir funcionando sin panel. Variable
  `GENERADOR_ABIERTO=1` apaga el candado, y el servicio **se niega a arrancar** con ella
  si detecta que corre en Railway. Sin esa variable y sin los secretos, tampoco arranca.

### 3. La entrada en el panel

- Un ítem «Generador 3D» en el menú lateral, junto a «Producción», con ícono de enlace
  externo.
- Al hacer clic pide el pase y abre la URL en pestaña nueva. ⚠️ Los navegadores bloquean
  una pestaña abierta después de una espera: hay que abrirla **en el mismo clic** y
  cargarle la URL cuando llega (o tener el pase pedido de antemano). Queda a criterio de
  quien lo construya; lo que no puede pasar es que el clic no haga nada.
- Si la API responde 503 u otro error, se avisa con el sistema de avisos que el panel ya
  usa, y la pestaña en blanco se cierra.
- El CSP del panel (hoy Report-Only) no restringe abrir otra pestaña; no hay que tocarlo.

### 4. El repo y el despliegue

- Repo nuevo **privado** `calc3d-generador`, como quinta carpeta hermana dentro de
  `calculadora 3d/`. Se **copia** desde `Downloads\nametag-app`; el original no se borra
  hasta que el dueño confirme que el nuevo funciona.
- **No se versionan**: los `.3mf` de pedidos de la raíz (llevan nombres de clientes),
  `Claude outputs/`, `__pycache__/`. Sí se versionan las plantillas, las fuentes y
  `plantilla_uvas/GrapeTray.3mf`, porque el repo es privado.
- `Dockerfile` propio (imagen Python delgada) y un segundo servicio en el proyecto de
  Railway que ya aloja la API. Necesita dominio público de Railway: el navegador lo abre
  directo.
- **Orden de despliegue**: generador → API → panel. El panel es el último porque su
  entrada de menú no sirve sin los otros dos.
- Recordatorio de la casa: un push a `main` de la API o del panel **es** un despliegue.
  Este cambio **no trae migración de base**.

## Pruebas

**API** (va a la suite de seguridad):
- Sin sesión → 401.
- El pase **no** sirve como token de acceso de la API (contra la estrategia real).
- El pase trae `aud`, `jti` y vence en 60 s; sin configuración → 503.

**Generador** (`pytest` con `TestClient`, suite nueva):
- **Inventario**: recorre **todas** las rutas registradas en la app y exige 401/redirección
  sin cookie, salvo la lista blanca. Es el test que impide que una ruta nueva nazca abierta.
- Pase vencido, con otra `aud`, con otra firma, y **usado dos veces** → rechazo. Cada uno
  con su hermano alcanzable (un pase bueno sí entra).
- Con `GENERADOR_ABIERTO=1` y la marca de Railway presente, la app no arranca.
- Humo de regresión: cada uno de los cinco `generate` devuelve un `.3mf` que abre como ZIP
  y contiene `3D/3dmodel.model`. No se valida geometría: no se toca.

Cada test de seguridad se valida rompiéndolo a propósito (mutación que compile).

## Costo y riesgos

- **Railway**: un servicio más. Memoria y costo **sin medir**; `scipy` + `matplotlib` +
  `manifold3d` cargados no son livianos. Hay que medir la memoria en reposo y generando el
  pedido más grande real (`Pedido_30nombres`) **antes** de desplegar, y decirle el número
  al dueño.
- **La generación bloquea el servidor** mientras corre (es cómputo dentro de rutas
  `async`). Con un solo usuario es aceptable; no se resuelve acá.
- **Licencias**: el repo privado evita redistribuir la malla de las uvas y Waltograph. No
  cambia que ambas son de uso no comercial; eso es decisión del dueño al vender.
- **Sesión de 12 horas en otra PC**: si usa una máquina ajena, la cookie queda hasta que
  venza. No hay «cerrar sesión» en este alcance. *Decisión del autor:* se acepta; agregar
  un botón de salida es barato si lo pide.

## Lo que hace el dueño con sus manos

- Crear el repo privado en GitHub (o dar el visto bueno para crearlo).
- Crear el servicio en Railway y cargar las variables (`GENERATOR_PASS_SECRET` en los dos
  servicios, `GENERATOR_SESSION_SECRET` y `PANEL_URL` en el generador, `GENERATOR_URL` en
  la API). Los secretos los genera y los pega él; no pasan por el chat ni por el repo.
- Dar el OK antes de cada push que despliega.

## Tres precisiones que salieron de la revisión (decisiones del autor del diseño)

1. **Las versiones de las librerías se FIJAN** a las que hoy tiene instaladas la PC del
   dueño. `requirements.txt` usa `>=` y la suite no valida geometría: sin fijarlas, la
   imagen podría traer un `manifold3d` o `shapely` distinto al calibrado sin que ningún
   test lo note.
2. **Medir la memoria es la PRIMERA tarea**, antes de escribir el candado, para que el
   dueño vea el número antes de invertir el resto. `Pedido_30nombres.3mf` es una salida,
   no una entrada: se usa una lista de 30 nombres de largo parecido.
3. **`run.bat` del repo nuevo** pone él mismo `GENERADOR_ABIERTO=1` y pasa a escuchar en
   `127.0.0.1` en vez de `0.0.0.0`: con el candado apagado, hoy queda abierto a toda la
   red local. ⚠️ Consecuencia: en local deja de poder abrirse desde otro equipo de la
   misma red; para eso está la versión web.

## Queda a criterio de quien lo construya

- Librería de JWT y de cookies firmadas en Python (una dependencia nueva como máximo,
  avisada).
- Nombre exacto de rutas, variables y archivos, respetando lo de arriba.
- Cómo se esquiva el bloqueo de ventanas emergentes.
- Texto y estilo de la página «Abrí el generador desde el panel».
- Si el módulo de la API es propio (`generator/`) o cuelga de `auth/`.
