# Roles, tokens de solo lectura y registro de actividad — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tres roles (Dueño, Operador, Lector) validados en la API con un guard
que niega por defecto, tokens de API de solo lectura, gestión de usuarios y un
registro de actividad, más el panel que se adapta al rol.

**Architecture:** Un mapa único rol → acciones en `packages/shared`. En la API,
dos `APP_GUARD` globales: autenticación (JWT o token, respeta `@Publica()`) y
permisos (`@Permiso('accion')` en cada ruta que escribe; GET libre salvo
`@SoloDueno()`). Las reglas que dependen de campos (precio de un publicado,
cancelar, encargo cerrado) viven en funciones puras que llama el servicio. Un
interceptor global escribe `ActivityLog` por cada escritura que sale bien.

**Tech Stack:** NestJS 10 + Prisma 6 (PostgreSQL), Zod, Jest/ts-jest; React +
Vite + React Query, Vitest + Testing Library.

**Spec:** `calc3d-api/docs/superpowers/specs/2026-12-11-roles-permisos-tokens-actividad-design.md`
(leerlo entero antes de la tarea 1; la tabla de permisos manda).

## Global Constraints

- Todo texto de cara al usuario en **español y con tuteo**. Mensaje de 403: `Tu rol (<Nombre>) no puede <etiqueta>.`
- Roles: `OWNER` / `OPERATOR` / `READER`; nombres visibles **Dueño / Operador / Lector**.
- Tokens: prefijo `c3d_ro_` + 48 bytes hex; en la base **solo** el SHA-256 hex; se muestran completos **una sola vez**.
- `lastSeenAt` y `lastUsedAt` se escriben **como mucho cada 5 minutos**.
- Contraseña inicial de un usuario creado por el Dueño: mínimo **8** caracteres.
- **Sin dependencias nuevas** (los tests HTTP usan `app.listen(0)` + `fetch` de Node 22).
- `shared` sube a **0.115.0** (`SHARED_VERSION` y `package.json` a la par); el panel lo trae con `pnpm sync:shared`, nunca se edita allá.
- Disciplina anti-exploit: cada puerta = test del ataque → verlo **fallar** → fix. Mutación de verificación por guarda; restaurar con `cp`, **nunca** `git checkout --`; la mutación tiene que compilar.
- Un commit por tarea en `main`, en el repo que corresponda (`calc3d-api` o `calc3d-web`), con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. **Nunca push.** No commitear archivos ajenos (hay un spec sin trackear de otra sesión).
- No editar ningún `.env`.
- El panel trata un rol desconocido como **Lector**.

## Review Focus

1. **Una ruta que escribe y no fue anotada** (incluidas las que se agreguen mañana) → tiene que dar 403, no 200. Lo fija el test de cobertura de la tarea 4.
2. **El panel reenvía el formulario completo de un producto publicado sin cambiar el precio** → el Operador tiene que poder guardar el texto (comparar contra lo actual, no presencia del campo). Test en la tarea 6.
3. **Access token emitido antes de desactivar** → el siguiente request da 401, aunque el JWT siga vigente 15 min. Test en las tareas 3 y 9.
4. **Token de API contra un POST que «no escribe»** (`POST /calc`, `POST /generator/pass`) → 403. Test en la tarea 5.
5. **El Dueño se desactiva o se baja el rol a sí mismo, o desactiva al último dueño activo** → 400 con mensaje, y la org nunca queda sin dueño. Test en la tarea 7.

---

## Mapa de archivos

**calc3d-api / packages/shared**
- Create `src/permisos.ts` — `Rol`, `Accion`, `PERMISOS`, `puede`, `rolSeguro`, `ETIQUETA_ACCION`, `NOMBRE_ROL`, `ACCIONES_SIN_REGISTRO`.
- Create `src/permisos.spec.ts`.
- Modify `src/schemas/api.ts` — contratos de usuarios, tokens y actividad.
- Modify `src/index.ts`, `src/version.ts`, `package.json`.

**calc3d-api / apps/api**
- Modify `prisma/schema.prisma`; create `prisma/migrations/20261211100000_roles_tokens_actividad/migration.sql`; modify `prisma/seed.ts`.
- Create `src/permisos/decoradores.ts` (`@Publica`, `@Permiso`, `@SoloDueno`, `@Entidad`).
- Create `src/permisos/autenticacion.guard.ts`, `src/permisos/permisos.guard.ts`, `src/permisos/permisos.module.ts`.
- Create `src/permisos/reglas-de-encargo.ts`, `src/permisos/reglas-de-producto.ts` (+ specs).
- Create `src/api-tokens/api-tokens.module.ts` (service + controller).
- Create `src/actividad/actividad.interceptor.ts`, `src/actividad/actividad.module.ts` (service + controller).
- Modify `src/users/users.module.ts` (gestión de usuarios).
- Modify `src/auth/jwt.strategy.ts`, `src/auth/auth.service.ts`, `src/common/auth-user.ts`, `src/app.module.ts`.
- Modify **todos** los controllers: quitar `@UseGuards(JwtAuthGuard)`, agregar `@Permiso`/`@Entidad`/`@Publica`.
- Modify `src/common/guard-de-controllers.audit.spec.ts` (la regla nueva).
- Create `src/permisos/permisos-cobertura.spec.ts`, `src/permisos/test/prisma-en-memoria.ts`, `src/permisos/roles.e2e.spec.ts`.

**calc3d-web / apps/web/src**
- Modify `auth/AuthContext.tsx`; create `auth/permisos.tsx` (`usePuede`, `<SiPuede>`).
- Modify `components/AppLayout.tsx` (rol visible, «Solo lectura»).
- Create `features/usuarios/*`, `features/accesos/*`, `features/actividad/*`; modify `pages/Settings.tsx`.
- Modify las páginas con acciones (lista en las tareas 11 y 12).

---

### Task 1: El mapa único de permisos (shared)

**Files:**
- Create: `calc3d-api/packages/shared/src/permisos.ts`, `calc3d-api/packages/shared/src/permisos.spec.ts`
- Modify: `calc3d-api/packages/shared/src/schemas/api.ts`, `src/index.ts`, `src/version.ts`, `package.json`

**Interfaces:**
- Produces:
  - `type Rol = 'OWNER' | 'OPERATOR' | 'READER'`
  - `const ACCIONES` (tupla `as const`) y `type Accion = (typeof ACCIONES)[number]`
  - `const PERMISOS: Record<Rol, ReadonlySet<Accion>>`
  - `function puede(rol: Rol, accion: Accion): boolean`
  - `function rolSeguro(valor: unknown): Rol` — cualquier cosa que no sea uno de los tres → `'READER'`
  - `const ETIQUETA_ACCION: Record<Accion, { permiso: string; hecho: string }>` — `permiso` completa la frase «no puede …» («borrar encargos»), `hecho` es la línea de Actividad («Borró un encargo»)
  - `const NOMBRE_ROL: Record<Rol, string>` = `{ OWNER: 'Dueño', OPERATOR: 'Operador', READER: 'Lector' }`
  - `const ACCIONES_SIN_REGISTRO: ReadonlySet<Accion>` = `calc.preview`, `generator.open`
  - Schemas: `UsuarioCrearSchema` `{ name: 1..80, email, password: min 8, role: enum Rol }`, `UsuarioRolSchema` `{ role }`, `UsuarioPasswordSchema` `{ password: min 8 }`, `ApiTokenCrearSchema` `{ name: 1..60 }`, `ActividadQuerySchema` `{ cursor?, userId?, role?, from?: FECHA_OPCIONAL, to?: FECHA_OPCIONAL }` y los tipos de respuesta `UsuarioVista`, `ApiTokenVista`, `ApiTokenCreado` (`ApiTokenVista & { token: string }`), `ActividadVista`, `ActividadPagina` (`{ items, nextCursor: string | null }`).

`ACCIONES` (exactamente estas):

| Grupo | Acciones |
|---|---|
| Operador y Dueño | `orders.create`, `orders.update`, `orders.payment.create`, `sales.create`, `clients.create`, `clients.update`, `store.product.create`, `store.product.update`, `store.requests.confirm`, `generator.open` |
| Los tres | `profile.update`, `calc.preview` |
| Solo Dueño | `orders.cancel`, `orders.editClosed`, `orders.delete`, `orders.payment.delete`, `orders.settle`, `sales.update`, `sales.delete`, `clients.delete`, `store.product.pricePublished`, `store.product.publish`, `store.product.delete`, `store.catalog.manage`, `store.requests.discard`, `cash.manage`, `loans.manage`, `goals.manage`, `campaigns.manage`, `purchases.manage`, `expenses.manage`, `filament.manage`, `catalogs.manage`, `production.manage`, `rates.manage`, `settings.manage`, `users.manage`, `tokens.manage`, `activity.view` |

`catalogs.manage` cubre materiales, componentes, opciones de catálogo, tipos de carrete y la siembra de plantillas. `production.manage` cubre impresoras y sus lecturas. `store.catalog.manage` cubre categorías, banners, colecciones y el orden de la vitrina. El Dueño se arma como `new Set(ACCIONES)`.

- [ ] **Step 1: Escribir `permisos.spec.ts`** con estos tests:
  - `el Lector solo puede profile.update y calc.preview` → `[...PERMISOS.READER].sort()` igual a `['calc.preview','profile.update']`.
  - `el Operador tiene exactamente las de la tabla` → igual a la lista de arriba (Operador y Dueño + Los tres), ordenada.
  - `el Dueño tiene todas, incluidas las que se agreguen` → `ACCIONES.every(a => puede('OWNER', a))`.
  - `rolSeguro degrada lo desconocido a Lector` → `rolSeguro('COLLABORATOR')`, `rolSeguro(undefined)`, `rolSeguro('owner')` dan `'READER'`; `rolSeguro('OPERATOR')` da `'OPERATOR'`.
  - `toda acción tiene etiqueta` → `ACCIONES.every(a => ETIQUETA_ACCION[a].permiso && ETIQUETA_ACCION[a].hecho)`.
  - Schemas: `UsuarioCrearSchema` rechaza `password: '1234567'` y `role: 'COLLABORATOR'`; acepta uno válido.
- [ ] **Step 2: Correr y ver que falla.** `pnpm --filter @calc3d/shared exec jest permisos` → FAIL (módulo no existe).
- [ ] **Step 3: Implementar `permisos.ts`** y los schemas; exportar desde `index.ts`; subir a `0.115.0` en `version.ts` y `package.json`.
- [ ] **Step 4: Correr.** `pnpm --filter @calc3d/shared exec jest` → todo verde (incluye `version.spec.ts`).
- [ ] **Step 5: Mutación.** Agregar `'orders.delete'` al set del Operador → cae «el Operador tiene exactamente…». Restaurar desde la copia `cp`.
- [ ] **Step 6: Commit** (`calc3d-api`): `feat(permisos): mapa único rol → acciones en shared (0.115.0)`.

---

### Task 2: Modelo de datos — roles, estado de la cuenta, tokens y actividad

**Files:**
- Modify: `calc3d-api/apps/api/prisma/schema.prisma`, `prisma/seed.ts`, `src/common/auth-user.ts`, `src/auth/auth.service.ts`, `src/auth/jwt.strategy.ts` (solo tipos)
- Create: `prisma/migrations/20261211100000_roles_tokens_actividad/migration.sql`

**Interfaces:**
- Produces (Prisma): `enum Role { OWNER OPERATOR READER }`, `enum MembershipStatus { ACTIVE DISABLED }`, `enum ActorType { USER API_TOKEN }`; `Membership.role` sin default, `status` (default `ACTIVE`), `lastSeenAt?`, `disabledAt?`; `model ApiToken` y `model ActivityLog` con los campos e índices de la §1 del spec (`ActivityLog.userId` con `onDelete: SetNull`).
- Produces (TS): `interface AuthUser { userId: string | null; email: string; name: string; organizationId: string; role: Rol; actorType: 'USER' | 'API_TOKEN'; tokenId?: string }` (para un token: `userId: null`, `email: ''`, `name` = nombre del token).

- [ ] **Step 1: Escribir la migración a mano** (no `prisma migrate dev` interactivo): crear `Role_new` con los tres valores; `ALTER TABLE "Membership" ALTER COLUMN role DROP DEFAULT`; `ALTER COLUMN role TYPE "Role_new" USING (CASE role::text WHEN 'COLLABORATOR' THEN 'READER' ELSE role::text END)::"Role_new"`; borrar `Role`, renombrar `Role_new` → `Role`; después las columnas y tablas nuevas. Ajustar `schema.prisma` a lo mismo.
- [ ] **Step 2: Aplicar en la base local y verificar.** `pnpm --filter api exec prisma migrate deploy`, después `prisma migrate status` (sin pendientes) y `prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code` (código 0: la base quedó igual que el schema). Comprobar con `psql` que la membresía del dueño sigue en `OWNER` y `ACTIVE`.
- [ ] **Step 3: `seed.ts`** pasa `role: 'OWNER'` explícito al crear la membresía (ya no hay default).
- [ ] **Step 4: Tipos.** `AuthUser` como arriba; `auth.service.ts` y `jwt.strategy.ts` tipan `role: Rol`; `JwtStrategy.validate` devuelve `actorType: 'USER'`. `pnpm --filter api exec tsc --noEmit` limpio (los usos de `user.userId` que asumían `string` se corrigen donde el compilador lo pida).
- [ ] **Step 5: Correr la suite de la API.** `pnpm --filter api test` → verde.
- [ ] **Step 6: Commit**: `feat(db): roles Operador/Lector, estado de cuenta, tokens y actividad`.

---

### Task 3: Autenticación global y cuentas desactivadas

**Files:**
- Create: `src/permisos/decoradores.ts`, `src/permisos/autenticacion.guard.ts`, `src/permisos/permisos.module.ts`, `src/permisos/autenticacion.guard.spec.ts`
- Modify: `src/auth/jwt.strategy.ts`, `src/auth/auth.service.ts`, `src/app.module.ts`, **todos** los controllers (quitar `@UseGuards(JwtAuthGuard)`; `AuthController`, `HealthController`, `StorePublicController`, `StoreRequestsPublicController` → `@Publica()`), `src/common/guard-de-controllers.audit.spec.ts`

**Interfaces:**
- Produces: `Publica()`, `Permiso(accion: Accion)`, `SoloDueno()`, `Entidad(tipo: string)` y las claves `PUBLICA_KEY`, `PERMISO_KEY`, `SOLO_DUENO_KEY`, `ENTIDAD_KEY` en `decoradores.ts`.
- Produces: `AutenticacionGuard` (`APP_GUARD`, registrado en `PermisosModule`, que `AppModule` importa **primero** después de `AuthModule`). Lógica: `@Publica()` → pasa. Si no, delega en `AuthGuard('jwt')`. (El camino del token lo agrega la tarea 5.)
- `JwtStrategy.validate`: membresía con `status !== 'ACTIVE'` → `UnauthorizedException('Tu cuenta está desactivada')`; si `lastSeenAt` es null o tiene más de 5 min, lo actualiza (sin esperar el resultado para responder, con `.catch` que loguea).
- `AuthService.login` y `refresh`: membresía desactivada → 401 `Tu cuenta está desactivada`.

- [ ] **Step 1: Tests que fallan** en `autenticacion.guard.spec.ts` (estrategia real con Prisma mockeado como en `token.service.spec.ts`):
  - `rechaza un JWT vigente de una cuenta desactivada` → `validate` lanza 401 con ese mensaje.
  - `login de una cuenta desactivada → 401`; `refresh de una cuenta desactivada → 401` (y su hermano: la misma cuenta activa entra).
  - `no reescribe lastSeenAt si pasó menos de 5 minutos` / `lo escribe si pasaron más`.
  - Guard: `una ruta sin @Publica y sin token → 401`; `una ruta @Publica pasa sin token`.
- [ ] **Step 2: Correr y ver que fallan.**
- [ ] **Step 3: Implementar** decoradores, guard, cambios en estrategia y servicio; registrar el guard; barrer los controllers.
- [ ] **Step 4: Reescribir `guard-de-controllers.audit.spec.ts`**: la regla pasa a ser «ningún controller declara `JwtAuthGuard` (la autenticación es global) y todo controller con `@Publica()` está en `PUBLICOS` con su motivo y, si `exigeTope`, con `ProxyThrottlerGuard`; ninguno fuera de `PUBLICOS` lleva `@Publica()`». Conservar el test «el análisis encuentra los controllers del proyecto».
- [ ] **Step 5: Correr** `pnpm --filter api test` → verde. **Mutación:** sacar el chequeo de `status` en la estrategia → cae «rechaza un JWT vigente…».
- [ ] **Step 6: Commit**: `feat(auth): autenticación global y cuentas desactivadas`.

---

### Task 4: El guard de permisos y la anotación de todas las rutas

**Files:**
- Create: `src/permisos/permisos.guard.ts`, `src/permisos/permisos.guard.spec.ts`, `src/permisos/permisos-cobertura.spec.ts`
- Modify: `src/permisos/permisos.module.ts`, todos los controllers con rutas no-GET

**Interfaces:**
- Consumes: `puede`, `ETIQUETA_ACCION`, `NOMBRE_ROL` (tarea 1); decoradores (tarea 3).
- Produces: `PermisosGuard` (`APP_GUARD`, registrado **después** de `AutenticacionGuard`), con las 4 reglas de la §3 del spec. Mensajes exactos:
  - sin permiso: `Tu rol (${NOMBRE_ROL[rol]}) no puede ${ETIQUETA_ACCION[a].permiso}.`
  - no-GET sin `@Permiso`: `Esta acción no tiene permiso declarado.`
  - `@SoloDueno()` y no es Dueño: `Esta sección es solo del Dueño.`

Anotación por ruta (la tabla del spec manda; en duda, la acción más restrictiva):
- `orders`: `POST /` create · `PATCH /:id` update · `DELETE /:id` delete · `POST /:id/payments` payment.create · `DELETE /:id/payments/:pid` payment.delete · `POST /:id/settle` settle.
- `sales`: POST create · PATCH update · DELETE delete. `clients`: POST create · PATCH update · DELETE delete.
- `store`: `POST products` product.create · `PATCH products/:id` product.update · `DELETE products/:id` product.delete · los 4 de imágenes product.update · `POST categories/:id/visibility` product.publish · resto de categorías, banners, colecciones y `PATCH products/reorder` store.catalog.manage.
- `store/requests`: confirm → store.requests.confirm · discard y DELETE → store.requests.discard.
- `cash`, `counterparties`, `cash-accounts` → cash.manage · `loans` → loans.manage · `goals` → goals.manage · `campaigns` → campaigns.manage · `purchase-invoices` → purchases.manage · `expenses` → expenses.manage · `filament` → filament.manage · `materials`, `components`, `catalog-options`, `settings/carretes`, `onboarding` → catalogs.manage · `printers` → production.manage · `exchange-rates` → rates.manage · `settings` (incl. logo) → settings.manage · `calc` → calc.preview · `generator/pass` → generator.open · `PATCH users/me` → profile.update.
- `@Entidad(...)` en los controllers cuyas rutas tienen pantalla: `order`, `sale`, `client`, `storeProduct`, `storeRequest` (lo usa la tarea 8).

- [ ] **Step 1: Tests que fallan** en `permisos.guard.spec.ts` (guard real + `Reflector` real, contexto con un handler decorado de verdad):
  - `Lector en POST con @Permiso('orders.create') → 403 «Tu rol (Lector) no puede crear encargos.»`
  - `Operador en DELETE con @Permiso('orders.delete') → 403` y su hermano `Dueño → pasa`.
  - `GET sin anotar pasa para el Lector`; `GET @SoloDueno → 403 para Operador`.
  - `PATCH sin @Permiso → 403 «Esta acción no tiene permiso declarado.» aun para el Dueño`.
- [ ] **Step 2: `permisos-cobertura.spec.ts`**: recorre los archivos de `src` como el audit de controllers, **importa cada clase controller** y lee `PATH_METADATA`/`METHOD_METADATA` de cada método. Tests: `hay más de 150 rutas` (instrumento vivo); `toda ruta no-GET tiene @Permiso o su controller es @Publica`; `toda acción declarada existe en ACCIONES`; `toda acción de ACCIONES salvo users.manage, tokens.manage, activity.view y orders.cancel / orders.editClosed / store.product.pricePublished está usada por alguna ruta` (las excepciones son reglas de servicio o `@SoloDueno`).
- [ ] **Step 3: Correr y ver que fallan.**
- [ ] **Step 4: Implementar el guard y anotar todas las rutas.**
- [ ] **Step 5: Correr** `pnpm --filter api test` → verde. **Mutaciones:** (a) que el guard deje pasar el no-GET sin `@Permiso` → cae el test correspondiente; (b) borrar un `@Permiso` cualquiera → cae la cobertura.
- [ ] **Step 6: Commit**: `feat(permisos): guard que niega por defecto y anotación de todas las rutas`.

---

### Task 5: Tokens de API de solo lectura

**Files:**
- Create: `src/api-tokens/api-tokens.module.ts`, `src/api-tokens/api-tokens.service.spec.ts`
- Modify: `src/permisos/autenticacion.guard.ts`, `src/permisos/permisos.guard.ts`, `src/app.module.ts`, `src/auth/auth.controller.ts` y `src/users/users.module.ts` (`me` con token → 403)

**Interfaces:**
- Produces: `ApiTokensService` con `crear(actor: AuthUser, name: string): Promise<ApiTokenCreado>`, `listar(orgId): Promise<ApiTokenVista[]>`, `revocar(orgId, id): Promise<ApiTokenVista>` (404 si no es de la org; revocar dos veces es idempotente), `resolver(raw: string): Promise<AuthUser | null>` (hash → fila no revocada → `AuthUser` con `role: 'READER'`, `actorType: 'API_TOKEN'`, `tokenId`; actualiza `lastUsedAt` con el enfriamiento de 5 min).
- Controller `api-tokens`, todo `@SoloDueno()`: `GET /`, `POST /` (`@Permiso('tokens.manage')`), `POST /:id/revoke` (`@Permiso('tokens.manage')`).
- `AutenticacionGuard`: si el bearer empieza con `c3d_ro_`, usa `resolver`; `null` → 401 `Token inválido o revocado`.
- `PermisosGuard`: si `actorType === 'API_TOKEN'` y el método no es GET/HEAD → 403 `Un token de solo lectura no puede escribir.`; `@SoloDueno` → 403.

- [ ] **Step 1: Tests que fallan** (`api-tokens.service.spec.ts`, Prisma mockeado):
  - `guarda el hash y no el token` (el token cumple `/^c3d_ro_[a-f0-9]{96}$/` y la fila no lo contiene).
  - `el listado nunca trae el token ni el hash`.
  - `un token revocado no resuelve` y su hermano `uno vigente sí`.
  - `revocar el token de otra organización → 404` y su hermano alcanzable.
  - En `permisos.guard.spec.ts`: `token en POST /calc → 403`, `token en GET → pasa`, `token en GET @SoloDueno → 403`.
- [ ] **Step 2: Correr y ver que fallan.**
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Correr y mutar:** quitar el chequeo de `revokedAt` → cae «un token revocado no resuelve».
- [ ] **Step 5: Commit**: `feat(tokens): tokens de API de solo lectura`.

---

### Task 6: Reglas por campo en encargos y productos

**Files:**
- Create: `src/permisos/reglas-de-encargo.ts`, `src/permisos/reglas-de-encargo.spec.ts`, `src/permisos/reglas-de-producto.ts`, `src/permisos/reglas-de-producto.spec.ts`
- Modify: `src/orders/orders.module.ts` (`create`, `update`, `addPayment` reciben `actor: AuthUser`), `src/store/store.service.ts` o donde vivan `createProduct`/`updateProduct` (reciben `actor`), sus controllers y los specs existentes que llaman a esos métodos.

**Interfaces:**
- Produces: `exigirReglasDeEncargo(rol: Rol, actual: { status: OrderStatus } | null, dto: { status?: OrderStatus }): void` — lanza `ForbiddenException`: `dto.status === 'CANCELLED'` sin `orders.cancel` → `Tu rol (Operador) no puede cancelar encargos.`; `actual` en DELIVERED/CANCELLED sin `orders.editClosed` → `Un encargo entregado o cancelado solo lo edita el Dueño.`
- Produces: `exigirAbonoPermitido(rol: Rol, actual: { status: OrderStatus }): void` — CANCELLED sin `orders.editClosed` → `Un encargo cancelado solo lo cobra el Dueño.`
- Produces: `camposDePrecioCambiados(actual: ProductoParaPrecio, dto: StoreProductUpdateDto): string[]` (compara `priceUsd`, `compareAtUsd`, `priceTiers`, `minQty`, `input` y los `priceDeltaUsd` de `optionGroups` **por id de opción**; opción nueva con recargo ≠ 0 u opción con recargo que desaparece cuenta) y `exigirReglasDeProducto(rol, actual: { visible: boolean } & ProductoParaPrecio, dto): void` — `dto.visible !== undefined && dto.visible !== actual.visible` sin `store.product.publish` → `Tu rol (Operador) no puede publicar u ocultar productos.`; `actual.visible` y campos de precio cambiados sin `store.product.pricePublished` → `Tu rol (Operador) no puede cambiar el precio de un producto publicado.`
- `create` de producto sin `store.product.publish` → `visible` forzado a `false` (sin error).
- Los números se comparan como montos (`Decimal`/`Number`, no strings de Prisma) y `priceTiers`/`input` con igualdad estructural.

- [ ] **Step 1: Tests que fallan** (puros, más uno de cableado por servicio con el mock de Prisma de cada spec existente):
  - Encargo: `Operador pasa a CANCELLED → 403`; `Operador mueve QUOTED→DELIVERED → ok`; `Operador edita un DELIVERED → 403`; `Operador crea con status CANCELLED → 403`; `Dueño hace todo lo anterior → ok`; `Operador abona en DELIVERED → ok`; `Operador abona en CANCELLED → 403`.
  - Producto: `Operador reenvía el formulario completo de un publicado sin cambios de precio → ok` (Review Focus 2); `Operador cambia priceUsd de un publicado → 403`; `… cambia el recargo de una opción → 403`; `… agrega una opción con recargo 2 → 403` y `… con recargo 0 → ok`; `… cambia minQty → 403`; `Operador cambia priceUsd de un borrador → ok`; `Operador manda visible: true → 403`; `Operador crea con visible: true → se guarda false`; `Dueño cambia todo → ok`.
  - Cableado: `OrdersService.update` con actor Operador sobre un encargo DELIVERED no llama a `order.update`; `updateProduct` con Operador y precio cambiado en publicado no escribe.
- [ ] **Step 2: Correr y ver que fallan.**
- [ ] **Step 3: Implementar** y pasar `@CurrentUser()` a esos métodos desde el controller.
- [ ] **Step 4: Correr y mutar:** (a) comparar por presencia del campo en vez de por valor → cae «reenvía el formulario completo»; (b) ignorar `optionGroups` → cae «cambia el recargo».
- [ ] **Step 5: Commit**: `feat(permisos): reglas por campo en encargos y productos`.

---

### Task 7: Gestión de usuarios (API)

**Files:**
- Modify: `src/users/users.module.ts`; create `src/users/usuarios.service.spec.ts`
- Modify: `src/auth/token.service.ts` solo si `revokeAllForUser` no existe con esa firma (existe: reusarla).

**Interfaces:**
- Consumes: `UsuarioCrearSchema`, `UsuarioRolSchema`, `UsuarioPasswordSchema`, `UsuarioVista` (tarea 1); `TokenService.revokeAllForUser(userId)`.
- Produces (todos `@SoloDueno()` con `@Permiso('users.manage')` en los no-GET): `GET /users` → `UsuarioVista[]` (`{ id, name, email, role, status, lastSeenAt, createdAt, esTuCuenta: boolean }`), `POST /users`, `PATCH /users/:id/role`, `POST /users/:id/disable`, `POST /users/:id/enable`, `POST /users/:id/password`. `GET /users/me` y `PATCH /users/me` siguen igual (`me` con token → 403, de la tarea 5).
- El `:id` es el `userId` y se busca **por membresía de la org del actor** (404 si no la tiene).

- [ ] **Step 1: Tests que fallan** (`usuarios.service.spec.ts`, mock de Prisma que filtra por `where`):
  - `crea usuario + membresía con el rol pedido y la contraseña hasheada`; `correo duplicado → 409 «Ya existe una cuenta con ese correo»`.
  - `desactivar marca DISABLED y revoca todos sus refresh tokens`; `poner contraseña nueva revoca sus sesiones`.
  - `no te puedes desactivar a ti mismo → 400 «No puedes desactivar tu propia cuenta.»`; `no te puedes cambiar el rol → 400 «No puedes cambiar tu propio rol.»`.
  - `no deja a la organización sin dueño activo → 400 «La organización necesita al menos un Dueño activo.»`: la regla vive en una función pura `quedaAlgunDuenoActivo(miembros, cambio): boolean` y se prueba ahí (por la API es inalcanzable mientras el actor sea Dueño y no pueda tocarse a sí mismo, pero la guarda se queda). Hermano: con dos dueños activos, bajar a uno a Operador → ok.
  - `un usuario de otra organización → 404` y su hermano alcanzable.
  - `el listado no trae passwordHash`.
- [ ] **Step 2: Correr y ver que fallan.**
- [ ] **Step 3: Implementar** (servicio `UsuariosService` en el mismo módulo; el `UsersService` de `me` se conserva).
- [ ] **Step 4: Correr y mutar:** quitar el `revokeAllForUser` de desactivar → cae su test.
- [ ] **Step 5: Commit**: `feat(usuarios): el Dueño crea, cambia de rol y desactiva usuarios`.

---

### Task 8: Registro de actividad

**Files:**
- Create: `src/actividad/actividad.interceptor.ts`, `src/actividad/actividad.module.ts`, `src/actividad/actividad.interceptor.spec.ts`
- Modify: `src/app.module.ts`

**Interfaces:**
- Consumes: `PERMISO_KEY`, `ENTIDAD_KEY` (tarea 3), `ACCIONES_SIN_REGISTRO`, `ETIQUETA_ACCION` (tarea 1).
- Produces: `ActividadInterceptor` (`APP_INTERCEPTOR`): solo métodos no-GET, solo actor `USER`, solo si la acción no está en `ACCIONES_SIN_REGISTRO`; escribe **después** de que el handler termina sin excepción (`tap`), con `actorName`/`actorRole` congelados, `path` = `req.originalUrl` sin query, `entityType` del `@Entidad`, `entityId` = `req.params.id ?? respuesta?.id ?? null`. Un fallo al escribir el log se loguea con `Logger.error` y no cambia la respuesta.
- Produces: `GET /activity` (`@SoloDueno()`) con `ActividadQuerySchema` → `ActividadPagina` de 50, ordenada por `createdAt desc, id desc`, cursor = `id` del último; cada item `{ id, createdAt, actorName, actorRole, action, accion: ETIQUETA_ACCION[action].hecho, entityType, entityId, path }`.

- [ ] **Step 1: Tests que fallan:**
  - `una escritura que sale bien deja una fila con usuario, rol, acción y entidad`.
  - `un 403 o un error del servicio no deja fila`.
  - `un GET no deja fila`; `POST /calc no deja fila`.
  - `en una creación toma el id de la respuesta`.
  - `si escribir el log falla, la respuesta sale igual`.
  - `GET /activity filtra por organización` (hermano alcanzable) y `por rol`.
- [ ] **Step 2: Correr y ver que fallan.**
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Correr y mutar:** registrar antes de que termine el handler (sin `tap`) → cae «un error del servicio no deja fila».
- [ ] **Step 5: Commit**: `feat(actividad): registro de quién hizo cada cambio`.

---

### Task 9: Las pruebas del pedido, contra la app real (HTTP)

**Files:**
- Create: `src/permisos/test/prisma-en-memoria.ts`, `src/permisos/roles.e2e.spec.ts`

**Interfaces:**
- Consumes: todo lo anterior.
- `prisma-en-memoria.ts`: un `PrismaService` falso que implementa lo que usan auth, tokens, usuarios y actividad (`user`, `membership`, `refreshToken`, `authToken`, `apiToken`, `activityLog`: `findUnique`, `findFirst`, `findMany`, `create`, `update`, `updateMany`, `$transaction(fn)`), filtrando por `where` de igualdad. Cualquier otra tabla → `{}` vacío (las rutas de dominio que se ejercitan con éxito usan servicios dobles).
- Setup: `Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue(fake)` + `.overrideProvider(OrdersService)`, `StoreService` (el que corresponda), `SalesService`, `ClientsService` con dobles que devuelven `{ id }`; `app.setGlobalPrefix('api')`; `app.listen(0)`; requests con `fetch`. Tres usuarios sembrados en el fake (Dueño, Operador, Lector) y sus JWT firmados con el `JwtService` del módulo; las rutas se recorren desde el `DiscoveryService`/metadata, **no** de una lista a mano.

- [ ] **Step 1: Escribir los tests** (cada caso del punto 5 del pedido es un `it`):
  - Lector: `todos los GET responden distinto de 401/403` (los que fallen por el fake de datos con 500 no cuentan como permiso: se afirma `not 401/403`); `toda ruta no-GET responde 403` con el mensaje del rol.
  - Operador: `crea un encargo (201) y le registra un abono (201)`; `crea un producto (201)`; `borrar un encargo → 403`; `PATCH de precio de un producto publicado → 403` (el doble devuelve un producto visible y la regla real corre); `POST /cash/movements → 403`; `PUT /exchange-rates → 403`.
  - Token: `GET /api/orders → 200`; `POST`, `PATCH`, `DELETE → 403`; `POST /calc → 403`; `revocado → 401 en el siguiente request`; `GET /api/users → 403`.
  - Desactivado: `un JWT emitido antes de desactivar → 401 en el siguiente request`; `su refresh → 401`.
  - Actividad: `después de lo anterior, GET /api/activity (Dueño) lista cada escritura exitosa del Operador con actorRole OPERATOR y ninguna por los 403`.
- [ ] **Step 2: Correr.** `pnpm --filter api exec jest roles.e2e` → verde. Si algo falla, el arreglo va en el código de producción, no en el test.
- [ ] **Step 3: Mutación de punta a punta:** quitar el `PermisosGuard` del `PermisosModule` → caen los de Lector y Operador. Restaurar con `cp`.
- [ ] **Step 4: Suite completa** `pnpm -r build && pnpm -r lint && pnpm -r test` en `calc3d-api` → verde; anotar el tiempo del `pre-push`.
- [ ] **Step 5: Commit**: `test(permisos): las pruebas del pedido contra la app real`.

---

### Task 10: El panel conoce el rol

**Files:**
- Modify (`calc3d-web`): `packages/shared` (vía `pnpm sync:shared`), `apps/web/src/auth/AuthContext.tsx`, `apps/web/src/components/AppLayout.tsx`
- Create: `apps/web/src/auth/permisos.tsx`, `apps/web/src/auth/permisos.spec.tsx`

**Interfaces:**
- Consumes: `Rol`, `Accion`, `puede`, `rolSeguro`, `NOMBRE_ROL` de `@calc3d/shared`.
- Produces: `AuthUser.role: Rol` (pasado por `rolSeguro` al leer `/auth/me`); `usePuede(accion: Accion): boolean`; `<SiPuede accion={…} sino?={ReactNode}>{children}</SiPuede>`; `useEsDueno(): boolean`.
- `AppLayout`: muestra `· ${NOMBRE_ROL[rol]}` donde hoy dice Dueño/Colaborador, y para el Lector una insignia fija **«Solo lectura»** en la barra superior.
- El interceptor de errores del cliente (`lib/api.ts`): un 403 muestra su `message` en un toast (si ya lo hace para otros errores, verificarlo).

- [ ] **Step 1: `pnpm sync:shared` y `pnpm test:shared`** → verde.
- [ ] **Step 2: Tests que fallan** en `permisos.spec.tsx`: `un rol desconocido de /auth/me se trata como Lector`; `SiPuede oculta a un Lector lo que exige orders.create`; `muestra «Solo lectura» al Lector y no al Operador`.
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: `pnpm --filter web test`** → verde.
- [ ] **Step 5: Commit** (`calc3d-web`): `feat(permisos): el panel conoce el rol (shared 0.115.0)`.

---

### Task 11: Acciones por rol — operación diaria

**Files (`calc3d-web/apps/web/src`):** `pages/Orders.tsx`, `pages/OrderDetail.tsx`, `pages/Sales.tsx`, `pages/Contacts.tsx`, `pages/ContactDetail.tsx`, `pages/StoreRequests.tsx`, `pages/Store.tsx`, `pages/StoreProductDetail.tsx`, `pages/StoreBanners.tsx`, `pages/StoreColecciones.tsx`, `pages/Catalog.tsx`, `pages/Calculator.tsx`, el menú del Generador; specs nuevos `pages/Orders.roles.spec.tsx`, `pages/StoreProductDetail.roles.spec.tsx`.

**Interfaces:** Consumes `SiPuede`, `usePuede` (tarea 10).

Reglas de UI: se **ocultan** borrar, anular, publicar/ocultar, descartar, cerrar en Bs y todo lo de categorías/banners/colecciones; se **desactivan con `title` explicativo** los campos de precio, tramos, recargos y mínimo de un producto publicado para el Operador, y el selector de estado no ofrece «Cancelado» al Operador; un encargo entregado/cancelado no muestra «Editar» al Operador. El Lector no ve ningún botón de alta ni de edición.

- [ ] **Step 1: Tests que fallan** (con el usuario del contexto fijado por rol, siguiendo el armado de los `*.spec.tsx` existentes de cada página): Lector en Encargos no ve «Nuevo encargo» ni «Borrar»; Operador ve «Nuevo encargo» y no «Borrar»; Operador en el detalle de un encargo entregado no ve «Editar»; Operador en la ficha de un publicado tiene el precio desactivado y el texto habilitado; Lector en la ficha no tiene ningún campo editable.
- [ ] **Step 2: Correr y ver que fallan.**
- [ ] **Step 3: Implementar** página por página.
- [ ] **Step 4: `pnpm --filter web test`** → verde (los specs existentes corren con el Dueño; si alguno arma el usuario sin rol, fijarlo en `OWNER`).
- [ ] **Step 5: Commit**: `feat(permisos): acciones según el rol en la operación diaria`.

---

### Task 12: Acciones por rol — administración

**Files:** `pages/Cash.tsx`, `pages/Loans.tsx`, `pages/Goals.tsx`, `pages/Campaigns.tsx`, `pages/CampaignDetail.tsx`, `pages/Purchases.tsx`, `pages/Expenses.tsx`, `pages/Filament.tsx`, `pages/Production.tsx`, las pantallas de catálogos (materiales, componentes, impresoras), `pages/Settings.tsx` (todas sus secciones salvo «Mi cuenta» quedan de solo lectura para no-Dueños); spec `pages/administracion.roles.spec.tsx`.

- [ ] **Step 1: Tests que fallan**: con Operador y con Lector, Caja, Deuda, Compras y Gastos no muestran ningún botón de alta, edición, abono, anulación ni conciliación; Configuración no deja guardar nada salvo «Mi cuenta».
- [ ] **Step 2: Correr y ver que fallan.**
- [ ] **Step 3: Implementar.**
- [ ] **Step 4: `pnpm --filter web test`** → verde.
- [ ] **Step 5: Commit**: `feat(permisos): administración de solo lectura para Operador y Lector`.

---

### Task 13: Pantallas de Usuarios, Accesos y Actividad

**Files:**
- Create: `features/usuarios/api.ts`, `features/usuarios/UsuariosSection.tsx`, `features/accesos/api.ts`, `features/accesos/AccesosSection.tsx`, `features/actividad/api.ts`, `features/actividad/ActividadSection.tsx` y un `*.spec.tsx` por sección
- Modify: `pages/Settings.tsx` (tres entradas nuevas en `sections`, solo si `useEsDueno()`)

**Interfaces:** Consumes los endpoints y tipos de las tareas 5, 7 y 8.

- **Usuarios**: tabla nombre · correo · rol · estado · último acceso («nunca» si es null); «Nuevo usuario» abre un diálogo con nombre, correo, contraseña (botón «Generar»: 12 caracteres aleatorios con `crypto.getRandomValues`) y rol con una línea de descripción por rol; por fila: cambiar rol, desactivar/reactivar (con confirmación que dice «cierra sus sesiones al instante»), «Poner contraseña nueva». La fila propia sin acciones.
- **Accesos**: lista nombre · prefijo · creado · último uso · estado; «Nuevo token» muestra el token en un diálogo con «Copiar» y el aviso «No se vuelve a mostrar: guárdalo ahora.»; «Revocar» con confirmación.
- **Actividad**: lista paginada (botón «Cargar más»), filtros por usuario y rol, filas de Operador con fondo resaltado e insignia de rol, enlace al registro cuando `entityType` tiene ruta (`order` → `/orders/:id`, `storeProduct` → su ficha, `client` → `/contacts/:id`).

- [ ] **Step 1: Tests que fallan**: crear usuario manda el rol elegido y refresca la lista; la fila propia no tiene «Desactivar»; el token creado se muestra una vez y al cerrar el diálogo ya no está en el DOM; «Revocar» llama al endpoint; Actividad resalta las filas de Operador; un Operador no ve las tres secciones en Configuración.
- [ ] **Step 2: Correr y ver que fallan.**
- [ ] **Step 3: Implementar** con los componentes de `components/ui.tsx` (Card, Button, Field, Select, Badge, EmptyState).
- [ ] **Step 4: `pnpm --filter web test`** → verde.
- [ ] **Step 5: Commit**: `feat(usuarios): pantallas de Usuarios, Accesos y Actividad`.

---

### Task 14: Verificación de punta a punta y documentación

- [ ] **Step 1: Builds y suites.** En `calc3d-api`: `pnpm -r build`, `pnpm -r lint`, `pnpm -r test`. En `calc3d-web`: `pnpm test:shared`, `pnpm -r build`, `pnpm -r lint`, `pnpm -r test`. Todo verde; pegar los totales.
- [ ] **Step 2: Navegador local** (API en 3001, panel en 5180). Desde el Dueño crear un Operador y un Lector en Configuración → Usuarios.
  - Lector: recorrer todas las secciones del menú; consola sin errores; insignia «Solo lectura»; ningún botón de escritura. Un `fetch` manual a `POST /api/orders` con su token → 403.
  - Operador: crear un encargo con un abono y un producto en borrador; intentar borrar el encargo (no hay botón; por `fetch` → 403).
  - Dueño: crear un token en Accesos, usarlo con `fetch` en un GET (200) y un POST (403), revocarlo y repetir el GET (401). Desactivar al Operador con su pestaña abierta: su siguiente acción lo saca al login. Actividad muestra lo que hizo el Operador, resaltado.
  - Capturas de cada rol.
- [ ] **Step 3: Documentar.** `calc3d-api/CLAUDE.md`: sección «Roles, permisos, tokens y actividad» (el mapa en shared, el guard global que niega por defecto, cómo anotar una ruta nueva, las reglas por campo, el e2e); corregir las menciones viejas a `COLLABORATOR` y a «la autenticación es opt-in». `calc3d-web/CLAUDE.md`: `usePuede`/`SiPuede` y la regla «rol desconocido = Lector». CLAUDE.md de la carpeta contenedora: una línea en «Producción» sobre el orden de despliegue (API primero).
- [ ] **Step 4: Commits** en cada repo: `docs: roles, permisos, tokens y actividad`.
- [ ] **Step 5: Parar.** Reportar al dueño. **No hacer push**: el push necesita su OK explícito y antes un `pg_dump` de producción (la migración toca `Role` en `Membership`). Despliegue: primero `calc3d-api`, verificar `/auth/me` del dueño y un GET con token nuevo en producción, después `calc3d-web`.
