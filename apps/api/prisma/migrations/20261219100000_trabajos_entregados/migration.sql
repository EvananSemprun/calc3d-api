-- Trabajos entregados: la vitrina de lo que el negocio ya hizo (foto real, qué era,
-- para quién y la frase del cliente). Se carga en el panel y la tienda lo lee en vivo.
--
-- ADITIVA: una tabla nueva y nada más. No toca ninguna fila que ya exista ni necesita
-- backfill: el día uno la tabla está vacía y la tienda no dibuja la sección.
--
-- El producto es opcional y va con SET NULL: borrar un producto no borra el trabajo,
-- solo le quita el enlace.
CREATE TABLE "StoreTrabajo" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "titulo" TEXT NOT NULL,
    "paraQuien" TEXT,
    "frase" TEXT,
    "imageKey" TEXT NOT NULL,
    "productId" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoreTrabajo_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "StoreTrabajo_organizationId_idx" ON "StoreTrabajo"("organizationId");
CREATE INDEX "StoreTrabajo_organizationId_visible_idx" ON "StoreTrabajo"("organizationId", "visible");
CREATE INDEX "StoreTrabajo_productId_idx" ON "StoreTrabajo"("productId");

ALTER TABLE "StoreTrabajo" ADD CONSTRAINT "StoreTrabajo_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StoreTrabajo" ADD CONSTRAINT "StoreTrabajo_productId_fkey" FOREIGN KEY ("productId") REFERENCES "StoreProduct"("id") ON DELETE SET NULL ON UPDATE CASCADE;
