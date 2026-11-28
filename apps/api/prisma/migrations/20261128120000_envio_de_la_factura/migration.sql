-- ENVÍO / OTROS CARGOS de una factura de compra (2026-11-28, fase 3, tarea 6).
-- Aditiva y nullable: todo NULL = sin envío, que es lo que son todas las
-- facturas existentes. El USD (`extraCharges`) manda; moneda, tasa y monto en
-- esa moneda se congelan como en un abono.

-- AlterTable
ALTER TABLE "PurchaseInvoice" ADD COLUMN     "extraCharges" DECIMAL(12,4),
ADD COLUMN     "extraChargesCurrencyCode" TEXT,
ADD COLUMN     "extraChargesCurrencyLabel" TEXT,
ADD COLUMN     "extraChargesForeign" DECIMAL(14,4),
ADD COLUMN     "extraChargesRate" DECIMAL(18,6);
