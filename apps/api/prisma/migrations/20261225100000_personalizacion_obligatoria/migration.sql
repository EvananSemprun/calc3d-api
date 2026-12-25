-- Personalización obligatoria por producto, y el ejemplo que se lee dentro del cuadro.
--
-- ADITIVA: dos columnas nuevas y nada más. Todas las fichas quedan como están: la
-- casilla nace apagada y el texto vacío. Marcar un producto es un dato que carga el
-- dueño desde el panel, no esta migración.
ALTER TABLE "StoreProduct" ADD COLUMN "customRequired" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "StoreProduct" ADD COLUMN "customHint" TEXT;
