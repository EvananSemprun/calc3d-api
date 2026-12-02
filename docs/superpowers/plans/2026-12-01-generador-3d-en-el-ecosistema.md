# Generador 3D en el ecosistema — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el generador de archivos `.3mf` (`nametag-app`) se abra desde el panel, en una pestaña aparte y solo con sesión válida, corriendo como servicio propio en Railway.

**Architecture:** El motor Python queda como está, en un repo privado nuevo (`calc3d-generador`). La API emite un pase JWT de 60 s firmado con un secreto propio; el generador lo canjea una sola vez por una cookie de sesión suya de 12 h y un middleware global cierra todo lo demás. El panel solo gana un ítem de menú.

**Tech Stack:** Python 3.13 + FastAPI + PyJWT (única dependencia nueva de runtime) + pytest/httpx (dev) · NestJS + `@nestjs/jwt` (ya instalado) · React + Vite.

**Spec:** `calc3d-api/docs/superpowers/specs/2026-12-01-generador-3d-en-el-ecosistema-design.md`

Rutas base usadas abajo: `RAIZ` = `C:\Users\evanan-it\Desktop\Todo\mio\calculadora 3d`, `ORIGEN` = `C:\Users\evanan-it\Downloads\nametag-app`.

## Global Constraints

- Idioma: mensajes de error, comentarios y textos visibles en **español**.
- **No se toca** `engine/` ni `static/*.html`. Ningún bug conocido del generador se arregla acá.
- `calc3d-generador` es **privado**. No se versionan: los `.3mf` de la raíz, `Claude outputs/`, `__pycache__/`.
- `ORIGEN` se **copia**, no se mueve ni se borra.
- Un commit por tarea, en `main`, **sin `git push`**: un push a `main` de la API o del panel es un despliegue. El push lo pide el dueño.
- Nunca editar archivos `.env`; sí `.env.example`.
- Los secretos no se escriben en el repo, en logs ni en el chat. Los genera y carga el dueño.
- Cada test de seguridad se valida con una mutación **que compile**; restaurar con copia `cp`, **nunca con `git checkout --`**.
- Sin flags interactivos ni `--no-verify`.
- Contrato compartido entre los tres repos (valores exactos):
  - Pase: JWT **HS256**, secreto `GENERATOR_PASS_SECRET`, claims `sub`, `organizationId`, `aud: "generador"`, `jti`, `iat`, `exp = iat + 60`.
  - URL que abre el panel: `{GENERATOR_URL sin barra final}/entrar#pase={jwt}`.
  - Cookie: nombre `generador_sesion`, `HttpOnly; Secure; SameSite=Strict; Path=/`, duración **12 h**, firmada con `GENERATOR_SESSION_SECRET`.
  - Secretos: mínimo **32** caracteres; `GENERATOR_PASS_SECRET` distinto de `JWT_SECRET`.

## Review Focus

1. **La sesión vence con una pantalla abierta** (12 h): el clic en «Generar» tiene que mostrar un mensaje entendible, no un error crudo → Tarea 2, `test_api_sin_sesion_explica_que_hacer`.
2. **Recargar `/entrar` o doble clic en el menú** (pase ya usado o ausente): con sesión vigente se entra igual; sin ella, mensaje con enlace al panel → Tarea 2, `test_entrar_sin_pase_con_sesion_redirige` y `test_pase_usado_dos_veces`.
3. **Railway reinicia el servicio**: la sesión no se pierde, porque la cookie es firmada y no depende de memoria → Tarea 2, `test_la_sesion_sobrevive_a_un_reinicio`.
4. **Relojes desfasados entre la API y el generador**: un pase recién emitido no puede rechazarse por un par de segundos → Tarea 2, `test_pase_tolera_desfase_de_reloj` (margen 10 s).
5. **Entrar por `/static/lapices.html` directo**, sin pasar por las rutas de página → Tarea 2, `test_static_sin_sesion_cerrado`.
6. **`GENERATOR_URL` cargada con barra final** → Tarea 4, `la URL no lleva doble barra`.

---

### Task 1: Repo nuevo, versiones fijadas, humo y medición de memoria

**Files:**
- Create: `RAIZ\calc3d-generador\` (copia de `ORIGEN`)
- Create: `calc3d-generador/.gitignore`, `requirements-dev.txt`, `tests/__init__.py`, `tests/conftest.py`, `tests/test_humo.py`, `herramientas/medir_memoria.py`
- Modify: `calc3d-generador/requirements.txt`

**Interfaces:**
- Produces: fixture `cliente` (en `tests/conftest.py`) = `TestClient(app.app, base_url="https://testserver")`. ⚠️ `https`: httpx no manda cookies `Secure` por `http`, y la Tarea 2 las usa.

- [ ] **Step 1: Copiar y preparar el repo.** Copiar `ORIGEN` a `RAIZ\calc3d-generador` excluyendo `__pycache__`. `git init -b main`. `.gitignore` con: `/*.3mf`, `Claude outputs/`, `__pycache__/`, `.venv/`, `.env*`, `!.env.example`, `.pytest_cache/`. Verificar con `git status --short` que **no** aparece ningún `Pedido_*.3mf` ni `Uvas_*.3mf` y que **sí** aparece `plantilla_uvas/GrapeTray.3mf`.

- [ ] **Step 2: Entorno y versiones.** ⚠️ El Python global de esta PC (3.13.7) tiene `fastapi 0.142.2`, `manifold3d 3.5.4`, `shapely 2.1.2`, `fonttools 4.66.1`, `numpy 2.5.3`, `matplotlib 3.11.2`, `uvicorn 0.54.0`, pero **no** tiene `trimesh`, `mapbox-earcut` ni `scipy` (los broches los necesitan). Crear `.venv`, instalar esas siete versiones exactas, luego las tres que faltan sin fijar, y reescribir `requirements.txt` con `==` para las diez, tomando las tres últimas de `pip freeze`. `requirements-dev.txt`: `-r requirements.txt`, `pytest`, `httpx` (fijadas tras instalar).

- [ ] **Step 3: Escribir los tests de humo** en `tests/test_humo.py`: uno por generador (`/api/generate`, `/api/arbol/generate`, `/api/adorno/generate`, `/api/broche/generate`, `/api/uva/generate`). Cada uno arma el cuerpo mínimo válido leyendo el modelo Pydantic de esa ruta en `app.py`, y afirma: status 200, el cuerpo abre con `zipfile.ZipFile` y `"3D/3dmodel.model" in zf.namelist()`.

- [ ] **Step 4: Correr.** `python -m pytest tests/test_humo.py -v` → 5 passed. Si los broches fallan, es el dato de que hoy no funcionan en esta PC: reportarlo, no arreglar `engine/`.

- [ ] **Step 5: Medir memoria.** `herramientas/medir_memoria.py`: arranca `uvicorn app:app` como subproceso, mide su RSS (con `psutil`, solo dev) en reposo, luego tras un `POST /api/generate` con 30 nombres de 6 a 9 letras repartidos en 5 colores, y tras un `generate` de cada uno de los otros cuatro. Imprime una tabla MB por paso y el pico.

- [ ] **Step 6: PUERTA.** Informar al dueño la tabla de memoria y el plan de Railway que implica. **No seguir a la Tarea 2 sin su OK.**

- [ ] **Step 7: Commit** en `calc3d-generador`: `chore: repo inicial del generador, versiones fijadas y humo`. Y en `calc3d-api`, solo los dos archivos de docs: `docs: diseño y plan del generador 3D en el ecosistema`.

---

### Task 2: El candado del generador

**Files:**
- Create: `calc3d-generador/seguridad/__init__.py`, `seguridad/config.py`, `seguridad/pases.py`, `seguridad/sesion.py`, `seguridad/candado.py`, `seguridad/paginas.py`
- Modify: `calc3d-generador/app.py` (solo: cargar config, registrar middleware y el router de `seguridad`), `requirements.txt` (+ `PyJWT==<la instalada>`)
- Test: `tests/test_config.py`, `tests/test_pases.py`, `tests/test_candado.py`; ampliar `tests/conftest.py`

**Interfaces:**
- Consumes: fixture `cliente` (Tarea 1).
- Produces:
  - `config.cargar_config(entorno: Mapping[str, str]) -> Config` con `Config(abierto: bool, secreto_pase: str, secreto_sesion: str, url_panel: str)`. Lanza `ConfigInvalida` con mensaje en español.
  - `pases.verificar_pase(token: str, secreto: str, usados: RegistroDeUsados, ahora: float) -> DatosDePase` (`sub`, `organizationId`); lanza `PaseInvalido`. `RegistroDeUsados.marcar(jti, exp) -> bool` (False si ya estaba; purga los vencidos).
  - `sesion.emitir(datos, secreto, ahora) -> str`, `sesion.leer(token, secreto, ahora) -> DatosDePase | None`. La sesión es un JWT HS256 con `aud: "generador-sesion"` y `exp = ahora + 43200`.
  - Rutas públicas (lista blanca exacta): `GET /entrar`, `POST /sesion`, `GET /salud`.
  - Fixtures nuevos: `pase_valido(**cambios) -> str`, `cliente_con_sesion`.

- [ ] **Step 1: Tests de configuración** (`tests/test_config.py`):
  - `test_sin_secretos_no_arranca`: `cargar_config({})` lanza `ConfigInvalida`.
  - `test_secreto_corto_no_arranca`: 31 caracteres → lanza; 32 → no.
  - `test_secretos_iguales_no_arranca`: pase == sesión → lanza.
  - `test_abierto_en_railway_no_arranca`: `{"GENERADOR_ABIERTO": "1", "RAILWAY_ENVIRONMENT_NAME": "production"}` → lanza. La marca es **cualquier variable que empiece con `RAILWAY_`**.
  - `test_abierto_local_arranca_sin_secretos`: `{"GENERADOR_ABIERTO": "1"}` → `abierto is True`.
  - `test_falta_url_del_panel`: con secretos y sin `PANEL_URL` → lanza.

- [ ] **Step 2: Tests del pase** (`tests/test_pases.py`), todos contra `verificar_pase` con `ahora` inyectado:
  - `test_pase_bueno_entra` (el hermano alcanzable de todos los demás).
  - `test_pase_vencido`: `ahora = exp + 11` → `PaseInvalido`.
  - `test_pase_tolera_desfase_de_reloj`: `ahora = exp + 9` y `ahora = iat - 9` → entra.
  - `test_pase_con_otra_audiencia`: `aud="otra"` → rechazo.
  - `test_pase_con_otra_firma`, `test_pase_sin_jti`, `test_pase_con_alg_none` → rechazo.
  - `test_pase_usado_dos_veces`: segundo intento con el mismo `jti` → rechazo.
  - `test_una_sesion_no_sirve_como_pase`: un token de `sesion.emitir` pasado a `verificar_pase` → rechazo.

- [ ] **Step 3: Tests del candado** (`tests/test_candado.py`):
  - `test_inventario_todo_cerrado`: recorre `app.routes`; para cada ruta fuera de la lista blanca, sin cookie: `/api/*` → 401; el resto → 401 o 303. Falla si encuentra una ruta abierta. Rutas con parámetros se piden con un valor de relleno.
  - `test_static_sin_sesion_cerrado`: `GET /static/lapices.html` sin cookie → no 200.
  - `test_api_sin_sesion_explica_que_hacer`: `POST /api/generate` sin cookie → 401, JSON `{"detail": ...}` y el texto contiene `"desde el panel"`. (Las pantallas ya muestran `detail`.)
  - `test_canje_emite_cookie`: `POST /sesion {"pase": ...}` → 204 y `Set-Cookie` con `generador_sesion`, `HttpOnly`, `Secure`, `SameSite=strict`, `Max-Age=43200`.
  - `test_con_sesion_entra`: con `cliente_con_sesion`, `GET /lapices` → 200 y `GET /api/colors` → 200.
  - `test_entrar_sin_pase_con_sesion_redirige`: `POST /sesion` con pase inválido **teniendo** cookie vigente → 204 (ya está adentro).
  - `test_la_sesion_sobrevive_a_un_reinicio`: cookie emitida por una instancia de la app sirve en otra instancia nueva con los mismos secretos.
  - `test_cookie_manipulada`: cambiar un carácter de la cookie → 401.
  - `test_sesion_exige_json`: `POST /sesion` con `Content-Type: text/plain` → 415.
  - `test_abierto_no_pide_nada`: app construida con `GENERADOR_ABIERTO=1` → `GET /api/colors` 200 sin cookie.

- [ ] **Step 4: Correr y ver rojo.** `python -m pytest tests/test_config.py tests/test_pases.py tests/test_candado.py -v` → fallan por módulo inexistente.

- [ ] **Step 5: Implementar `seguridad/`.**
  - `candado.py`: middleware ASGI **global** registrado en `app.py`; decide por lista blanca, no por decorador. Para que la app se pueda construir con distinta configuración en tests, exponer en `app.py` `crear_app(config: Config) -> FastAPI` y dejar `app = crear_app(cargar_config(os.environ))` al final.
  - `paginas.py`: `GET /entrar` devuelve un HTML mínimo cuyo script lee `location.hash`, lo borra con `history.replaceState`, hace `fetch('/sesion', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({pase})})` y, si responde 204, `location.replace('/')`; si no, muestra «Abrí el generador desde el panel» con enlace a `url_panel`. `GET /salud` → `{"ok": true}`.
  - `PyJWT`: decodificar siempre con `algorithms=["HS256"]`, `audience` explícita, `leeway=10`, `options={"require": ["exp", "iat", "jti", "aud", "sub"]}`.
  - El tamaño del cuerpo de `POST /sesion` se limita a 4 KB.

- [ ] **Step 6: Correr todo.** `python -m pytest -v` → todo verde, incluidos los 5 de humo (que ahora usan `cliente_con_sesion`).

- [ ] **Step 7: Mutaciones** (cada una compila; anotar cuántos tests tumba; restaurar con `cp`): (a) agregar `/api/colors` a la lista blanca; (b) quitar la verificación de `aud`; (c) `marcar` que devuelve siempre `True`; (d) quitar la guarda de Railway; (e) aceptar la cookie sin verificar firma. Ninguna puede tumbar 0.

- [ ] **Step 8: Commit** `feat: candado de sesión con pase de un solo uso`.

---

### Task 3: Arranque local, imagen y documentación del generador

**Files:**
- Modify: `calc3d-generador/run.bat`, `run.sh`, `CLAUDE.md`
- Create: `calc3d-generador/Dockerfile`, `.dockerignore`, `.env.example`

- [ ] **Step 1: `run.bat` / `run.sh`.** Ponen `GENERADOR_ABIERTO=1` ellos mismos y arrancan `uvicorn app:app --host 127.0.0.1 --port 8000` (antes `0.0.0.0`). Verificar: doble clic en `run.bat`, `http://localhost:8000/lapices` responde 200 sin sesión.

- [ ] **Step 2: `Dockerfile`.** Base `python:3.13-slim`; instala `requirements.txt`; usuario no root; `CMD` con `uvicorn app:app --host 0.0.0.0 --port ${PORT}` y `--proxy-headers`. Healthcheck de Railway a `/salud`. `.dockerignore` excluye `tests/`, `herramientas/`, `.venv/`, `*.3mf` de la raíz, `Claude outputs/`.

- [ ] **Step 3: Probar la imagen** si hay Docker en la PC: `docker build`, `docker run` con secretos de prueba generados en el momento, `GET /salud` → 200 y `GET /api/colors` → 401. Sin Docker: decirlo en el informe como **no verificado**.

- [ ] **Step 4: `.env.example`** con `GENERATOR_PASS_SECRET=`, `GENERATOR_SESSION_SECRET=`, `PANEL_URL=`, `GENERADOR_ABIERTO=` y una línea de comentario por cada una.

- [ ] **Step 5: `CLAUDE.md` del generador.** Sección nueva «Candado y despliegue»: el flujo del pase, la lista blanca, las variables, por qué `run.bat` escucha en `127.0.0.1`, cómo correr los tests, y que el repo es privado por la malla de uvas y Waltograph. Corregir la sección «Cómo correr».

- [ ] **Step 6: Commit** `chore: arranque local cerrado a la red, Dockerfile y docs`.

---

### Task 4: El pase en la API

**Files:**
- Create: `calc3d-api/apps/api/src/generator/generator.module.ts`, `generator.controller.ts`, `generator-pass.service.ts`, `generator-config.ts`
- Test: `calc3d-api/apps/api/src/generator/generator-pass.spec.ts`, `generator-config.spec.ts`
- Modify: `apps/api/src/app.module.ts` (registrar `GeneratorModule`), `apps/api/.env.example`, `calc3d-api/CLAUDE.md`, la selección de tests de seguridad del `pre-push` (leer `.githooks/pre-push` para ver dónde se listan)

**Interfaces:**
- Produces: `POST /api/generator/pass` → `200 { url: string }` · `401` sin sesión · `503 { message }` sin configurar.
- `resolveGeneratorConfig(config: ConfigService): { url: string; secret: string } | null` (null = sin configurar). En producción **lanza al arrancar** si el secreto existe y mide menos de 32 o es igual a `JWT_SECRET`.
- `GeneratorPassService.emitir(user: AuthUser, ahora = new Date()): { url: string }`.

- [ ] **Step 1: Tests** (`generator-pass.spec.ts`), con `JwtService` real:
  - «sin sesión → 401»: el controller declara `JwtAuthGuard` (leer la metadata de Nest, como hacen los `*.audit.spec.ts` del repo).
  - «el pase lleva el contrato»: decodificar y afirmar `aud === 'generador'`, `sub`, `organizationId`, `jti` de al menos 16 caracteres, `exp - iat === 60`.
  - «dos pases seguidos tienen `jti` distinto».
  - «el pase NO sirve como token de la API»: verificarlo con el secreto de `resolveJwtSecret` → lanza.
  - «un access token NO sirve como pase»: verificarlo con el secreto del generador → lanza.
  - «la URL no lleva doble barra»: `GENERATOR_URL='https://g.example/'` → `url` empieza con `https://g.example/entrar#pase=`.
  - «el pase va en el fragmento, no en la query»: `new URL(url).search === ''`.
  - «sin configurar → 503 con mensaje en español».
  - `generator-config.spec.ts`: secreto de 31 en producción lanza; igual a `JWT_SECRET` lanza; fuera de producción no lanza.

- [ ] **Step 2: Rojo.** `pnpm --filter api test -- generator` → falla por módulo inexistente.

- [ ] **Step 3: Implementar.** Firmar con `JwtService.signAsync(payload, { secret, expiresIn: 60, audience: 'generador', jwtid: randomUUID() })` de una instancia propia del módulo (no la de `AuthModule`: no debe heredar su secreto por defecto). El endpoint no recibe cuerpo. Usa el rate limit por defecto del módulo (60/min).

- [ ] **Step 4: Verde + suite de seguridad.** `pnpm --filter api test -- generator` y la suite de seguridad completa del `pre-push`.

- [ ] **Step 5: Mutaciones**: (a) quitar `JwtAuthGuard`; (b) firmar con `resolveJwtSecret`; (c) quitar `audience`; (d) pase en `?pase=`. Ninguna tumba 0.

- [ ] **Step 6: Docs.** `.env.example`: `GENERATOR_URL=` y `GENERATOR_PASS_SECRET=`. `CLAUDE.md` de la API: bloque corto «Generador 3D (pase)» con el contrato y el porqué del secreto aparte.

- [ ] **Step 7: Commit** `feat(generator): pase de un solo uso para abrir el generador 3D`.

---

### Task 5: La entrada en el panel

**Files:**
- Create: `calc3d-web/apps/web/src/features/generator/abrirGenerador.ts`
- Test: `calc3d-web/apps/web/src/features/generator/abrirGenerador.spec.ts`, `calc3d-web/apps/web/src/components/AppLayout.generador.spec.tsx`
- Modify: `calc3d-web/apps/web/src/components/AppLayout.tsx` (tipo de `navGroups`, `NavItem`, y el ítem nuevo después de `/production`), `calc3d-web/CLAUDE.md`

**Interfaces:**
- Consumes: `POST /generator/pass` → `{ url }` (Tarea 4), con el cliente `api` de `@/lib/api`.
- Produces: `abrirGenerador(deps?: { abrir?: typeof window.open; pedirPase?: () => Promise<{ url: string }>; avisar?: (mensaje: string) => void }): Promise<void>`. El ítem de menú gana un campo opcional `onSelect?: () => void`; con él, `NavItem` dibuja un `<button type="button">` con las mismas clases en vez de un `NavLink`.

- [ ] **Step 1: Tests de `abrirGenerador`:**
  - «abre la pestaña EN el clic, antes de pedir el pase»: `abrir` se llama una vez con `('', '_blank')` antes de que resuelva `pedirPase`.
  - «carga la URL que devuelve la API»: `ventana.location.href === url` y `ventana.opener === null`.
  - «si la API falla, cierra la pestaña y avisa»: `ventana.close()` llamado y `avisar` recibe el `message` del 503, o «No se pudo abrir el generador. Probá de nuevo.» si no hay.
  - «si el navegador bloquea la pestaña (`abrir` devuelve null), avisa y no pide el pase»: mensaje «El navegador bloqueó la pestaña. Permití las ventanas emergentes para el panel.».
  - «el pase no se guarda»: tras la llamada, `localStorage` y `sessionStorage` sin cambios.

- [ ] **Step 2: Test de cableado** (`AppLayout.generador.spec.tsx`): renderizar el layout, encontrar el botón «Generador 3D» por rol y nombre, hacer clic y comprobar que `abrirGenerador` se invocó; comprobar que **no** es un enlace (`queryByRole('link', { name: 'Generador 3D' })` es null).

- [ ] **Step 3: Rojo.** `pnpm --filter web test -- generador`.

- [ ] **Step 4: Implementar.** Ícono `ExternalLink` de lucide. El aviso usa el toast que el panel ya monta (`@/components/toast`): leer cómo lo llaman otras features y usar la misma función. El botón lleva `aria-label="Generador 3D (se abre en otra pestaña)"` y foco visible igual al resto del menú. En móvil, llamar `onNavigate` para cerrar el cajón.

- [ ] **Step 5: Verde.** `pnpm --filter web test -- generador` y `pnpm -r lint`.

- [ ] **Step 6: Mutación**: quitar el `onClick` del botón → el test de cableado cae (≥1).

- [ ] **Step 7: Verificar en el navegador**, con los tres servicios en local (API 3001 con `GENERATOR_URL=http://localhost:8000` y un secreto de prueba cargado **por el dueño** en su `.env`; generador en 8000 **sin** `GENERADOR_ABIERTO` y con el mismo secreto; panel 5180). Clic en el menú → pestaña nueva en `/` del generador, sin `#pase` en la barra; generar un lápiz y descargar el `.3mf`; abrir `http://localhost:8000/api/colors` en ventana privada → 401; consola sin errores. ⚠️ Si el `.env` local no tiene las variables, **no editarlo**: pedírselo al dueño y dejar este paso marcado como pendiente.

- [ ] **Step 8: Docs y commit.** `CLAUDE.md` del panel: dónde vive la entrada y por qué la pestaña se abre antes del pedido. Commit `feat(generador): entrada en el menú que abre el generador 3D`.

---

### Task 6: Despliegue (lo ejecuta el dueño; el agente acompaña y verifica)

Nada de esta tarea se hace sin un OK explícito por paso. Orden fijo: **generador → API → panel**.

- [ ] **Step 1: Generador.** El dueño crea el repo **privado** en GitHub y el servicio en el proyecto de Railway de la API, con dominio público, y carga `GENERATOR_PASS_SECRET`, `GENERATOR_SESSION_SECRET` (dos valores distintos, por ejemplo `openssl rand -hex 32` cada uno) y `PANEL_URL=https://calc3d-web.pages.dev`. Push del repo del generador. Verificar: `GET {url}/salud` → 200; `GET {url}/api/colors` → 401; `GET {url}/` → mensaje «desde el panel».

- [ ] **Step 2: API.** El dueño carga en el servicio de la API `GENERATOR_URL` y el **mismo** `GENERATOR_PASS_SECRET`. Antes del push: decirle cuántos commits sin pushear tiene `calc3d-api` y qué más se desplegaría junto; este cambio **no trae migración**, pero si hay otras pendientes vale la regla de la casa (`pg_dump` y OK antes). Verificar por contenido: `POST /api/generator/pass` sin token → 401.

- [ ] **Step 3: Panel.** Mismo aviso de commits pendientes en `calc3d-web`. Tras el push, verificar por contenido que el menú de producción muestra «Generador 3D» y que el clic abre el generador con sesión.

- [ ] **Step 4: Prueba real y cierre.** El dueño genera un pedido real desde **otra PC** y lo abre en Bambu Studio. Medir en Railway la memoria del servicio tras esa prueba y compararla con la de la Tarea 1. Actualizar el `CLAUDE.md` de la carpeta contenedora (tabla de repos: ahora son 5; tabla de Producción; puerto 8000 local) y el estado del spec.
