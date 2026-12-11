# Roles con permisos, tokens de solo lectura y registro de actividad — diseño

Fecha: 2026-12-11 · Estado: aprobado por el dueño (tabla de permisos y diseño) ·
Repos: `calc3d-api` (incluye `packages/shared`) y `calc3d-web`.

## Por qué

Hasta hoy Calc3D tiene **una sola persona**: el dueño, que sale del seed. El dueño
quiere sumar gente que **mire** el negocio sin poder romper nada (Lector) y gente
que **atienda el día a día** (encargos, abonos, mostrador, fichas de la tienda) sin
poder tocar la plata de fondo (Operador). También quiere conectar herramientas
externas que solo **lean**, con un token que se pueda revocar, y saber **quién
hizo cada cambio**.

La base de producción es la que manda y el dueño trabaja directo sobre ella, así
que un error de permisos no es teórico: es alguien borrando un encargo real.

## Objetivos

1. Tres roles: **Dueño** (`OWNER`), **Operador** (`OPERATOR`) y **Lector** (`READER`).
2. **Un solo mapa** rol → acciones, en `packages/shared`, que usan la API (para
   negar) y el panel (para esconder botones).
3. La API valida **cada** escritura. Sin permiso → **403** con un mensaje claro en
   español que nombra el rol y la acción.
4. El Dueño crea usuarios (correo + contraseña inicial + rol), cambia roles,
   desactiva, reactiva y pone una contraseña nueva. Desactivar **cierra las
   sesiones al instante**.
5. Tokens de API **de solo lectura**, que el Dueño crea, ve y revoca en
   Configuración → Accesos.
6. **Registro de actividad** de todas las escrituras, con una pantalla para el Dueño
   en la que se distinguen los cambios de un Operador.
7. Las pruebas del punto 5 del pedido corren como tests **contra el guard real**.

## No objetivos

- **Invitaciones por correo.** Decisión del dueño (2026-12-11): «yo creo el usuario
  y le paso usuario y contraseña». No hay enlace de invitación ni correo.
- **Ocultar costos y márgenes.** Decisión del dueño: los tres roles ven todo. La
  API no filtra campos por rol.
- **Valores de antes y después** en el registro de actividad. Decisión del dueño:
  se guarda quién, cuándo, qué acción y sobre qué registro.
- **`GET /api/resumen`.** Decisión del dueño: va después, como entrega aparte,
  cuando los tokens ya existan.
- **Multi-organización.** Sigue habiendo una sola org (Banano Lab). El diseño no la
  rompe (todo se filtra por `organizationId`), pero tampoco la ejercita.

## Anti-objetivos (lo que haría fracasar esto aunque «funcione»)

- **Una ruta de escritura nueva que nace sin protección** porque nadie se acordó de
  anotarla. Por eso el guard **niega por defecto** y un test lo exige.
- Que el panel **esconda** un botón y la API lo **permita**. El panel es
  comodidad; la seguridad vive en la API.
- Que el Dueño **se quede sin dueño**: desactivarse o bajarse el rol a sí mismo,
  o dejar la organización sin ningún `OWNER` activo.
- Que un token de solo lectura **escriba** de alguna manera, aunque sea un
  `POST` que «solo calcula».
- Que se guarde un token o una contraseña en claro.

## La tabla de permisos (aprobada)

✅ sí · ❌ no. «Ver» incluye listados, detalles, PDFs, CSV, el Excel y el backup JSON.

| Sección | Acción | Dueño | Operador | Lector |
|---|---|---|---|---|
| Todas | Ver todo, costos y márgenes incluidos | ✅ | ✅ | ✅ |
| Calculadora | Previsualizar (`POST /calc`, no guarda nada) | ✅ | ✅ | ✅ |
| Encargos | Crear, con líneas «Desde productos» | ✅ | ✅ | ❌ |
| Encargos | Precio especial / precio a mano en una línea | ✅ | ✅ | ❌ |
| Encargos | Editar (fecha, notas, líneas, impresora, atribución) | ✅ | ✅ (\*) | ❌ |
| Encargos | Cambiar estado entre Cotizado … Entregado | ✅ | ✅ (\*) | ❌ |
| Encargos | Pasar a Cancelado | ✅ | ❌ | ❌ |
| Encargos | Registrar abono | ✅ | ✅ | ❌ |
| Encargos | Borrar encargo, borrar abono, cerrar en Bs (`settle`) | ✅ | ❌ | ❌ |
| Mostrador | Registrar venta | ✅ | ✅ | ❌ |
| Mostrador | Editar o borrar venta | ✅ | ❌ | ❌ |
| Contactos / clientes | Crear (también al vuelo dentro de un encargo) | ✅ | ✅ | ❌ |
| Contactos / clientes | Editar | ✅ | ✅ | ❌ |
| Contactos / clientes | Borrar | ✅ | ❌ | ❌ |
| Bandeja de la tienda | Confirmar (crea el encargo) | ✅ | ✅ | ❌ |
| Bandeja de la tienda | Descartar o borrar | ✅ | ❌ | ❌ |
| Tienda | Crear producto (**siempre en borrador**) | ✅ | ✅ | ❌ |
| Tienda | Editar texto, ficha, opciones, días, categoría, fotos | ✅ | ✅ | ❌ |
| Tienda | Precio, precio tachado, tramos, recargos de opciones, mínimo de compra y costeo de un **borrador** | ✅ | ✅ | ❌ |
| Tienda | Lo mismo en un **publicado** | ✅ | ❌ | ❌ |
| Tienda | Publicar u ocultar (incluye el interruptor de categoría) | ✅ | ❌ | ❌ |
| Tienda | Borrar producto; categorías, banners, colecciones, orden | ✅ | ❌ | ❌ |
| Caja, Deuda, Metas, Publicidad, Compras, Gastos | Cualquier escritura | ✅ | ❌ | ❌ |
| Filamento, Insumos (materiales y componentes), Producción | Cualquier escritura | ✅ | ❌ | ❌ |
| Tasas, Configuración, tipos de carrete, plantillas | Cualquier escritura | ✅ | ❌ | ❌ |
| Generador 3D | Abrirlo (`POST /generator/pass`) | ✅ | ✅ | ❌ |
| Mi perfil | Cambiar mi nombre, correo y contraseña | ✅ | ✅ | ✅ |
| Usuarios, Accesos, Actividad | Ver y gestionar | ✅ | ❌ | ❌ |

(\*) **Regla del Operador sobre encargos** (decisión del dueño): mueve el estado
hacia cualquier valor **menos `CANCELLED`**, y **no edita** un encargo que ya está
en `DELIVERED` o `CANCELLED` (ni su estado, ni sus líneas, ni nada). Con abonos sí
lo edita mientras no esté entregado (abonos no se editan nunca: solo se crean, y
borrarlos es del Dueño). Registrar un abono en un encargo **entregado** (cobrar un
saldo pendiente) **sí** le está permitido: es cobrar, no editar. En uno
**cancelado**, no: cobrar sobre algo cancelado es una decisión del Dueño
(decisión del constructor, ver «Lo que decidí»).

**Recargos y mínimo cuentan como precio** (decisión del dueño, 2026-12-11): en un
producto publicado el Operador edita el texto de las opciones pero no sus
`priceDeltaUsd`, ni `minQty`, ni el `input` del costeo.

**Conciliación** (decisión del dueño, 2026-12-11): el Operador **sí** puede pasar
el aviso «Guardar igual» al registrar una venta o un abono con fecha de un día ya
conciliado. Es el caso normal (cierra a las 3, llega un cliente a las 4); queda en
Actividad y la conciliación queda marcada como desactualizada para el Dueño.

**Nota sobre el precio especial.** El servidor acepta `unitPrice` tal como llega
del panel, así que el Operador puede cobrar cualquier monto. El dueño lo decidió
así a sabiendas: lo controla el registro de actividad.

## Cómo se construye

### Enfoques considerados

| Enfoque | Por qué sí / por qué no |
|---|---|
| **A. Guard global que niega por defecto + decorador `@Permiso()` + mapa único en `shared`** (elegido) | Una sola fuente. Una ruta nueva sin anotar **falla** (403 en runtime y rojo en el test de cobertura). El panel reutiliza el mismo mapa. |
| B. Chequear el rol a mano en cada controller | Rompe el «un solo mapa», se olvida en las rutas nuevas, no hay forma de auditarlo de un vistazo. |
| C. Librería de autorización (CASL o similar) | Dependencia nueva para lo que resuelven ~80 líneas propias; las reglas por campo igual quedan en el servicio. |

### 1. Modelo de datos (Prisma)

Una migración (o las que pida el orden del plan) que hace:

- `enum Role { OWNER OPERATOR READER }`. `COLLABORATOR` **se elimina**; toda
  membresía que lo tenga pasa a `READER` (lo más seguro). La migración es SQL a
  mano: renombrar el tipo y remapear, porque Postgres no borra valores de un enum.
- `enum MembershipStatus { ACTIVE DISABLED }` y en `Membership`:
  `status MembershipStatus @default(ACTIVE)`, `lastSeenAt DateTime?`,
  `disabledAt DateTime?`.
- `model ApiToken`: `id`, `organizationId`, `name` (máx. 60), `tokenHash` (único,
  SHA-256 hex), `prefix` (los primeros caracteres visibles, para reconocerlo en la
  lista), `createdById`, `createdAt`, `lastUsedAt?`, `revokedAt?`.
  Índice por `organizationId`.
- `model ActivityLog`: `id`, `organizationId`, `actorType` (`USER` | `API_TOKEN`,
  aunque hoy un token nunca escribe), `userId?`, `actorName` y `actorRole`
  **congelados** (si mañana se cambia el rol o se borra el usuario, la historia
  dice lo que era), `action` (la clave del mapa, p. ej. `orders.delete`),
  `method`, `path` (la ruta con los `:id` ya resueltos), `entityType?`,
  `entityId?`, `createdAt`. Índices por `(organizationId, createdAt)` y por
  `(organizationId, userId, createdAt)`.

`OWNER` es el default de `Membership.role` hoy; pasa a no tener default (lo pone
siempre quien crea la membresía), para que ningún alta futura nazca dueña por
accidente.

### 2. El mapa único (`packages/shared/src/permisos.ts`)

- `type Accion` = unión de strings con forma `seccion.verbo`
  (`orders.create`, `orders.update`, `orders.cancel`, `orders.delete`,
  `orders.payment.create`, `orders.payment.delete`, `orders.settle`,
  `sales.create`, `sales.update`, `sales.delete`, `clients.create`, …,
  `store.product.create`, `store.product.update`, `store.product.price`,
  `store.product.publish`, `store.product.delete`, `store.catalog.manage`,
  `store.requests.confirm`, `store.requests.discard`, `cash.manage`,
  `loans.manage`, `goals.manage`, …, `generator.open`, `profile.update`,
  `users.manage`, `tokens.manage`, `activity.view`).
- `PERMISOS: Record<Rol, ReadonlySet<Accion>>` y `puede(rol, accion): boolean`.
- `ETIQUETA_ACCION: Record<Accion, string>`: la frase legible para 403 y para la
  pantalla de Actividad («borrar encargos», «Registró un abono»).
- `NOMBRE_ROL`: Dueño, Operador, Lector.
- El Dueño tiene **todas** las acciones; el mapa del Dueño se arma como «todas»
  para que una acción nueva no lo deje afuera.
- Specs puros: que el Lector no tenga ninguna acción de escritura salvo
  `profile.update`; que el Operador tenga exactamente las de la tabla.

Sube `SHARED_VERSION` y el `version` del `package.json` (minor) y se sincroniza al
panel con `pnpm sync:shared`.

### 3. El guard (API)

⚠️ En Nest los `APP_GUARD` globales corren **antes** que los guards de
controller, y hoy `JwtAuthGuard` está puesto en cada controller (28 archivos).
Por eso **la autenticación también pasa a ser global**: un `AutenticacionGuard`
(`APP_GUARD`, registrado primero) que resuelve JWT o token y respeta
`@Publica()`, y después el `PermisosGuard` (`APP_GUARD`, registrado segundo).
Los `@UseGuards(JwtAuthGuard)` de los controllers se quitan; el
`ProxyThrottlerGuard` de las rutas públicas se queda.

Reglas del `PermisosGuard`, en orden:

1. Ruta marcada `@Publica()` (login, refresh, logout, forgot/reset, health, la
   tienda pública, los pedidos públicos de la tienda) → pasa sin más. Hoy esas
   rutas no usan `JwtAuthGuard`; pasan a llevar `@Publica()` explícito.
2. Sin usuario autenticado → 401 (lo resuelve la autenticación).
3. Método `GET`/`HEAD` → pasa si la ruta no está marcada `@SoloDueno()` (Usuarios,
   Accesos, Actividad). **Ver es libre para los tres roles**: no se anota cada GET.
4. Cualquier otro método → la ruta **tiene que** tener `@Permiso('accion')`. Si no
   lo tiene → **403** «Esta acción no tiene permiso declarado» (niega por defecto).
   Si lo tiene y `puede(rol, accion)` es falso → **403** con
   `«Tu rol (Operador) no puede borrar encargos.»`.

Autenticación: la estrategia JWT actual se mantiene y suma:
- la membresía debe estar `ACTIVE`; si no → 401 «Tu cuenta está desactivada»;
- actualiza `lastSeenAt` como mucho una vez cada 5 minutos (para no escribir en
  cada request).

**Token de API**: un `Authorization: Bearer c3d_ro_<48 bytes hex>` se reconoce por
el prefijo y lo resuelve una estrategia aparte (o el mismo guard de autenticación,
lo decide el plan), que busca el hash, exige `revokedAt = null`, actualiza
`lastUsedAt` (con el mismo enfriamiento de 5 min) y produce un `AuthUser` con
`role: 'READER'`, `actorType: 'API_TOKEN'`. El `PermisosGuard` además rechaza
**cualquier** método que no sea `GET`/`HEAD` si el actor es un token (aunque la
ruta sea `POST /calc`) y cualquier ruta `@SoloDueno()`. `/auth/me` y
`/users/me` con token responden 403 (no hay «yo» detrás de un token).

El login de un usuario desactivado responde 401 «Tu cuenta está desactivada», y
su refresh también.

`AuthUser` cambia: `role: Rol`, y suma `actorType` y `tokenId?`.

**Test de cobertura** (`permisos-cobertura.spec.ts`): levanta el `AppModule`
(o la lista de controllers) con `DiscoveryService` y recorre **todas** las rutas
registradas: toda ruta no-GET debe tener `@Permiso` o `@Publica`, y toda acción
declarada debe existir en el mapa. Es el que caza a quien agregue un endpoint sin
anotar.

### 4. Reglas por campo (en el servicio, no en el guard)

El guard decide por ruta; hay `PATCH` que mezclan campos de distintos permisos.
Funciones puras en la API (o en `shared`, si el panel las necesita para
desactivar campos):

- **Abono** (`OrdersService.addPayment`): si el actor es Operador y el encargo
  está `CANCELLED` → 403.
- **Encargo** (`OrdersService.update`): si el actor no puede
  `orders.cancel` y `dto.status === 'CANCELLED'` → 403. Si el actor es Operador y
  el encargo **actual** está en `DELIVERED` o `CANCELLED` → 403 «Un encargo
  entregado o cancelado solo lo edita el Dueño». `create` con
  `status: 'CANCELLED'` también → 403.
- **Producto de la tienda** (`create`): si el actor no puede
  `store.product.publish`, `visible` se **fuerza** a `false` (no 403: el panel
  manda el default). `update`: si no puede `store.product.publish` y el dto trae
  `visible` distinto del actual → 403. Si no puede `store.product.price`, el
  producto **actual** está visible y el dto trae `priceUsd`, `compareAtUsd` o
  `priceTiers` distintos de los actuales → 403. Lo mismo con `minQty`, `input` y
con cualquier `priceDeltaUsd` de `optionGroups`: se compara opción por opción
contra las guardadas **por id**; una opción nueva con recargo distinto de 0, o
borrar una que tenía recargo, también es cambiar el precio. (Comparar contra el actual evita
  el 403 cuando el panel reenvía el formulario completo sin cambios.)
- **Interruptor de categoría** (`POST store/categories/:id/visibility`) es
  `store.product.publish` por ruta.

El servicio recibe el `AuthUser` (hoy recibe solo `organizationId`) en esos
métodos.

### 5. Usuarios (API + panel)

Endpoints bajo `/users` (todos `@SoloDueno()` salvo `me`):
`GET /users` (lista con nombre, correo, rol, estado, último acceso),
`POST /users` (nombre, correo, contraseña inicial ≥ 8, rol),
`PATCH /users/:id/role`, `POST /users/:id/disable`, `POST /users/:id/enable`,
`POST /users/:id/password` (contraseña nueva).

- Desactivar: `status = DISABLED`, `disabledAt`, y `revokeAllForUser`. El
  access token vigente cae en el siguiente request por el chequeo de la estrategia.
- Contraseña nueva: también `revokeAllForUser`.
- **Guardas**: no se puede desactivar ni cambiar el rol de **uno mismo**; no se
  puede dejar a la org sin al menos un `OWNER` activo; correo duplicado → 409
  (con el mismo mensaje que `PATCH /users/me`). El `:id` siempre se busca **dentro**
  de la org del actor (IDOR).
- El usuario creado entra con su contraseña y puede cambiarla en «Mi perfil».

Pantalla **Configuración → Usuarios**: tabla (nombre, correo, rol, estado, último
acceso), botón «Nuevo usuario» (diálogo con nombre, correo, contraseña con botón
«Generar» y elegir rol, con la descripción de cada rol), y por fila: cambiar rol,
desactivar/reactivar, poner contraseña nueva. La fila propia no tiene esas
acciones.

### 6. Accesos (tokens)

`GET /api-tokens`, `POST /api-tokens` (nombre) → responde **una sola vez** el token
completo, `POST /api-tokens/:id/revoke`. Todos `@SoloDueno()`; revocar busca dentro
de la org. Pantalla **Configuración → Accesos**: lista (nombre, prefijo, creado,
último uso, estado), «Nuevo token» muestra el valor completo en un diálogo con
botón copiar y el aviso de que no se vuelve a mostrar, y «Revocar» con
confirmación.

### 7. Registro de actividad

`ActividadInterceptor` global: para toda request no-GET de un actor autenticado
que **termina bien** (sin excepción), escribe un `ActivityLog` con la acción
declarada en `@Permiso` (o `profile.update`, etc.). El registro afectado:
`entityType` sale de un metadato del controller/ruta (`@Entidad('order')`), y
`entityId` del `:id` de la ruta o, en una creación, del `id` de la respuesta. Si
escribir el log falla, **se loguea el error y la respuesta igual sale** (el log no
puede tumbar un cobro), pero el test verifica que se escriba.

Pantalla **Configuración → Actividad** (`GET /activity`, `@SoloDueno()`, paginada
por cursor, filtros por usuario, rol y rango de fechas): fecha y hora, quién (con
una insignia de rol; las filas de Operador resaltadas), la frase de la acción y
un enlace al registro cuando hay pantalla para él (encargo, producto, cliente,
venta).

### 8. El panel según el rol

- `usePuede(accion)` lee el rol de la sesión y consulta el mismo `puede()` de
  `shared`.
- Botones de acción que el rol no puede usar: **se ocultan** cuando no aportan
  nada (borrar, publicar) y **se desactivan con un tooltip** cuando su ausencia
  confundiría (campos de precio de un producto publicado para el Operador).
- El Lector ve una etiqueta **«Solo lectura»** fija en la barra superior.
- Las tres pantallas nuevas solo aparecen en el menú del Dueño.
- Un 403 de la API muestra su mensaje (por si algo se escapó del panel).

## Pruebas (el punto 5 del pedido)

Todo con la disciplina de «Pruebas anti-exploit»: primero el test que ejecuta el
ataque, verlo **fallar** contra el código actual, recién después el fix. Las
mutaciones se restauran con `cp`.

**Capa HTTP contra el guard real**: se levanta la app Nest de verdad
(`Test.createTestingModule` + `createNestApplication`, `app.listen(0)` y `fetch`
nativo de Node 22: **sin dependencias nuevas**) con los controllers, el guard
global, las pipes y el interceptor reales. Lo único que se reemplaza es
`PrismaService` por una base en memoria para las tablas de auth, tokens y
actividad, y los servicios de dominio por dobles que registran la llamada (las
reglas por campo se prueban aparte, abajo). Casos:

- **Lector**: todos los GET del panel responden 200; cada ruta no-GET registrada
  (recorrida desde Nest, no una lista a mano) responde 403.
- **Operador**: crear encargo + abono → 2xx; crear producto → 2xx; borrar encargo,
  `PATCH` de precio de un producto publicado, `POST /cash/movements` (pago al
  dueño), `PUT /exchange-rates` → 403.
- **Token**: GET → 200; `POST`, `PATCH`, `DELETE` → 403; revocado → 401 en el
  siguiente request; `POST /calc` → 403; `/users` → 403.
- **Desactivado**: con un access token emitido antes de desactivar → 401 en el
  siguiente request; su refresh token → 401.
- **Actividad**: después de las escrituras de arriba, el log tiene una entrada por
  cada una con el usuario y rol correctos, y ninguna por los 403.

**Capa servicio** (con el mock de Prisma de siempre): las reglas por campo de
encargos y productos, la creación forzada en borrador, las guardas de Usuarios
(uno mismo, último dueño, IDOR), el hash del token.

**Capa pura** (`shared`): el mapa de permisos.

**Capa pantalla** (`*.spec.tsx`): con un usuario Lector no se dibuja ningún botón
de escritura en Encargos, Tienda y Caja, y aparece «Solo lectura»; con Operador
aparece «Nuevo encargo» y no «Borrar»; las pantallas de Usuarios y Accesos
(crear, el token mostrado una vez, revocar).

**En el navegador local**, con un usuario de cada rol creado desde la pantalla de
Usuarios: el Lector recorre todas las secciones sin errores de consola; el
Operador crea un encargo con abono y un producto en borrador; el Dueño ve todo eso
en Actividad.

## Despliegue

- Las migraciones tocan `Role`, que usa la tabla `Membership` de producción. Antes
  del push: `pg_dump` de producción y OK explícito del dueño. Nada de push sin eso.
- Cambia la forma de `/auth/me`, `/auth/login` y `/auth/refresh` (`role` admite
  valores nuevos): **primero la API, después el panel**, como manda el `CLAUDE.md`
  de la API. El panel nuevo tiene que tolerar un rol desconocido tratándolo como
  Lector (lo más restrictivo), nunca como Dueño.
- Verificar después del despliegue: el dueño entra igual que antes, `/auth/me`
  devuelve `OWNER`, y un GET con un token nuevo funciona.

## Lo que decidí yo (para que el dueño lo revise)

- **`GET /exchange-rates` sigue refrescando las tasas AUTO vencidas** aunque lo
  pida un Lector o un token. Es una escritura **del sistema** (trae el valor de
  `dolarapi`), no del actor: nadie elige qué se guarda. Bloquearla dejaría a la
  app mostrando tasas viejas según quién entró primero. No va a Actividad.
  El anti-objetivo «un token no escribe» se refiere a datos que el actor elige.
- **Los `POST` que no escriben** (`/calc`, `/generator/pass`) no van a
  Actividad: el registro es de cambios.
- **El Operador no cobra sobre un encargo cancelado** (ver la regla de encargos).
- **Los tres roles cambian su propio nombre, correo y contraseña**; el Dueño no se
  desactiva ni se cambia el rol a sí mismo; si existe algún `COLLABORATOR` pasa a
  Lector.

## Lo que queda a criterio del que construye

- Los nombres exactos de las acciones del mapa, siempre que cubran la tabla.
- Si el token se resuelve en una estrategia de Passport propia o dentro de un
  guard de autenticación combinado.
- El orden de las fases, con una condición: **el guard que niega por defecto y su
  test de cobertura van antes de cualquier pantalla**, y la migración de `Role`
  antes que el guard.
- El tamaño de página y el diseño visual de las pantallas, siguiendo el sistema de
  componentes que ya usa el panel.
