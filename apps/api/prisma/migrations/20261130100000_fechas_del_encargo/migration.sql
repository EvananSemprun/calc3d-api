-- Cuándo quedó listo y cuándo se entregó un encargo (2026-11-30). Aditiva y nullable,
-- sin backfill: los encargos viejos quedan en null porque no hay de dónde sacarlo.
ALTER TABLE "Order" ADD COLUMN "readyAt" TIMESTAMP(3),
ADD COLUMN "deliveredAt" TIMESTAMP(3);
