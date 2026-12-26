-- Campos de personalización por producto, y si el cliente puede agregar una foto.
--
-- ADITIVA: dos columnas con valor por defecto. Ninguna ficha cambia: sin campos la tienda
-- sigue mostrando el cuadro único, y la foto nace encendida, que es como estaba.
ALTER TABLE "StoreProduct" ADD COLUMN "customFields" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "StoreProduct" ADD COLUMN "customPhoto" BOOLEAN NOT NULL DEFAULT true;
