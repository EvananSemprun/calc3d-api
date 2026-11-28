-- DESCUENTO POR LÍNEA en las facturas de compra (2026-11-28, fase 3, tarea 5).
-- Aditiva y nullable: los tres en NULL = sin descuento, que es lo que son todas
-- las líneas existentes. `unitPrice` sigue siendo el NETO, así que nada de lo
-- que ya existe cambia de significado.

-- CreateEnum
CREATE TYPE "PurchaseLineDiscountType" AS ENUM ('AMOUNT', 'PERCENT');

-- AlterTable
ALTER TABLE "PurchaseInvoiceLine" ADD COLUMN     "discountType" "PurchaseLineDiscountType",
ADD COLUMN     "discountValue" DECIMAL(12,4),
ADD COLUMN     "listPrice" DECIMAL(12,4);

