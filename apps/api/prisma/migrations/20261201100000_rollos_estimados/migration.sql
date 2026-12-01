-- Fase 2 del conteo rápido (2026-12-01): el valor estimado de los rollos abiertos sin
-- pesar. Aditiva: los cierres anteriores quedan con los estimados en null (valen 0, como
-- estaban) y las fracciones nacen con los valores que decidió el dueño (50 % y 15 %).
ALTER TABLE "Settings" ADD COLUMN "filamentoEstimadoEnUso" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
ADD COLUMN "filamentoEstimadoPorAcabarse" DOUBLE PRECISION NOT NULL DEFAULT 0.15;

ALTER TABLE "StockCount" ADD COLUMN "inUseGramosEstimados" INTEGER,
ADD COLUMN "runningGramosEstimados" INTEGER;
