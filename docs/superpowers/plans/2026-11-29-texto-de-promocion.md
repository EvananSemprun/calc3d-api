# Texto de promoción por producto — plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** cada ficha de la tienda guarda un texto de promoción con datos que se
rellenan solos; se copia desde la tarjeta de Tienda con aviso «Texto copiado».

**Architecture:** columna nullable en `StoreProduct`; función pura en `shared`
que rellena y otra que avisa; el panel las usa en la ficha y en la tarjeta.

**Tech Stack:** Zod + decimal.js (shared, Jest); NestJS + Prisma (API, Jest);
React + Vitest (panel).

**Spec:** `calc3d-api/docs/superpowers/specs/2026-11-29-texto-de-promocion-design.md`

## Global Constraints
- Español con **tuteo** (guardián de voseo en los dos repos).
- `shared` solo se edita en `calc3d-api/packages/shared`; en `calc3d-web`, `pnpm sync:shared` + `pnpm test:shared`. `SHARED_VERSION` y `package.json` de shared: **0.107.0 → 0.108.0**.
- `promoText` es PRIVADO: nunca en `store-public`.
- Tests primero; mutaciones que compilen; restaurar con `cp` + `diff -q`, nunca `git checkout --`. Commit por tarea en `main`, con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Sin push, sin `--no-verify`, sin tocar `.env`.

## Review Focus
1. `promoText` filtrado a la tienda pública → test en Task 2.
2. Tramo viejo por `discountPct` en `{tramos}` → test en Task 1.
3. El portapapeles falla (sin permiso) → `notify.error`, test en Task 3.
4. Tocar «Copiar texto» no navega a la ficha → test en Task 3.

---

### Task 1: shared — contrato y funciones

**Files:** `packages/shared/src/schemas/store.ts` (`StoreProductFields` ~:170: `promoText: z.string().max(2000).nullable().optional()`); create `packages/shared/src/calc/texto-promo.ts` (+ export en `src/index.ts`); test `packages/shared/src/calc/texto-promo.spec.ts`; versión 0.108.0.

**Interfaces (Produces):**
- `interface ProductoParaPromo { name: string; slug: string; priceUsd: number; visible: boolean; priceTiers: StorePriceTier[]; minQty?: number }`
- `const DATOS_DE_PROMO = ['nombre', 'precio', 'tramos', 'enlace'] as const`
- `rellenarTextoPromo(texto: string, p: ProductoParaPromo, urlTienda: string): string`
- `avisosDeTextoPromo(texto: string, p: ProductoParaPromo): string[]` — textos en español: dato desconocido (lo nombra), `{enlace}` con la ficha en borrador, `{tramos}` sin tramos.

- [ ] **Step 1: tests que fallan** (ficha de ejemplo: «Llaveros personalizados», slug `llaveros-personalizados`, 2.5, tramos `[{minQty:5,unitPriceUsd:2.1},{minQty:10,unitPriceUsd:1.9}]`, url `https://bananolab-3d.com`):
  - `"🔑 {nombre} a {precio} · al mayor: {tramos} · {enlace}"` → `"🔑 Llaveros personalizados a $2,50 · al mayor: 5 u: $2,10 · 10 u: $1,90 · https://bananolab-3d.com/producto/llaveros-personalizados"`;
  - tramos desordenados salen ordenados; tramo viejo `{minQty:10, discountPct:0.2}` → `10 u: $2,00`;
  - sin tramos → `{tramos}` vacío; `{precios}` queda tal cual; el mismo dato repetido se rellena las dos veces; la url con `/` final no duplica la barra;
  - avisos: `{precios}` → aviso que nombra `{precios}`; `{enlace}` con `visible:false` → aviso; `{tramos}` sin tramos → aviso; texto limpio → `[]`;
  - schema: `promoText` de 2001 caracteres se rechaza; `null` se acepta.
- [ ] **Step 2:** FAIL. **Step 3:** implementar (reusar `precioConTramos` para los tramos; formato `$` + coma decimal con 2 decimales). **Step 4:** `pnpm test:shared` PASS + build. **Step 5:** mutación: `{tramos}` sin ordenar → ROJO.
- [ ] **Step 6: Commit** `feat(shared): texto de promoción con datos que se rellenan solos`.

### Task 2: API — columna y privacidad

**Files:** `apps/api/prisma/schema.prisma` (`StoreProduct.promoText String?` con comentario) + migración `20261129100000_texto_de_promocion` (aditiva); `apps/api/src/store/store.service.ts` (crear/actualizar guardan `promoText`; si el servicio arma campos a mano, agregarlo); test en `store.service.spec.ts` y `store-public/store-public.service.spec.ts`.

- [ ] **Step 1: tests que fallan:** crear y actualizar una ficha con `promoText` lo guardan y `GET /store/products/:id` lo devuelve; el listado y la ficha públicos (`store-public.service`) **no** traen `promoText` aunque la fila lo tenga (`expect(Object.keys(...)).not.toContain('promoText')`).
- [ ] **Step 2:** FAIL. **Step 3:** schema + migración (`prisma migrate dev --create-only` no interactivo, o SQL a mano `ALTER TABLE "StoreProduct" ADD COLUMN "promoText" TEXT;`) + `pnpm prisma:generate` + servicio. **Step 4:** `pnpm test`, `pnpm -r build`; aplicar la migración en la base LOCAL (`pnpm prisma:migrate` o `prisma migrate deploy`). **Step 5:** mutación: agregar `promoText` a la proyección pública → ROJO.
- [ ] **Step 6: Commit** `feat(tienda): texto de promoción privado en la ficha`.

### Task 3: Panel — ficha y tarjeta

**Files:** `calc3d-web`: `pnpm sync:shared`; `apps/web/src/features/store/api.ts` (`StoreProduct.promoText?: string | null`); create `apps/web/src/lib/tienda.ts` (`URL_DE_LA_TIENDA = import.meta.env.VITE_STORE_URL ?? 'https://bananolab-3d.com'`); create `apps/web/src/features/store/TextoPromo.tsx` (sección de la ficha) y `apps/web/src/features/store/copiar-texto-promo.ts` (`copiarTextoPromo(producto): Promise<void>` con `navigator.clipboard.writeText` + `notify.success('Texto copiado')` / `notify.error('No se pudo copiar el texto')`); modify `pages/StoreProductDetail.tsx` (form `promoText`, sección nueva bajo «Descripción») y `pages/Store.tsx` (`StoreCard`: botón «Copiar texto» hermano del `Link`, `aria-label="Copiar el texto de promoción de {nombre}"`, solo si hay texto, siempre visible en móvil); tests `pages/Store.copiar-promo.spec.tsx` y `pages/StoreProductDetail.promo.spec.tsx`.

- [ ] **Step 1: tests que fallan:**
  - tarjeta con texto → botón; al tocarlo, `navigator.clipboard.writeText` recibe el texto rellenado (con precio y enlace) y sale «Texto copiado»; no navega (la ruta sigue en `/store`); tarjeta sin texto → sin botón; `writeText` rechaza → «No se pudo copiar el texto».
  - ficha: escribir el texto con `{nombre}` y `{precio}` → la vista previa muestra los valores; el `PATCH` lleva `promoText`; el botón «{precio}» inserta el dato; `{precios}` → aviso ámbar; editar la vista previa no cambia el `promoText` enviado; «Copiar» de la vista previa copia lo editado.
- [ ] **Step 2:** FAIL. **Step 3:** implementar (`Field`, `Textarea`, `Button` del panel; avisos en ámbar, píldora si hay oro cerca). **Step 4:** vitest completo + `tsc --noEmit` + eslint de lo tocado. **Step 5:** mutación: el botón dentro del `Link` (o sin `preventDefault`/`stopPropagation`) → ROJO el test de «no navega».
- [ ] **Step 6: Commit** `feat(tienda): copiar el texto de promoción desde la tarjeta`.

### Task 4: Verificación y publicación
- [ ] Navegador contra la base LOCAL (API 3001 + `web-alterno` 5183 con CORS por Playwright): los 5 casos del spec, a 390 y 1280; borrar el texto de prueba al terminar.
- [ ] `CLAUDE.md` de los dos repos: sección corta.
- [ ] Con OK del dueño: `pg_dump` de producción, push API, `/api/health` con el commit nuevo, verificar la columna, push panel, verificar por contenido («Texto copiado»).
