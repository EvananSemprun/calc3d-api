-- AlterTable
ALTER TABLE "StockCount" ADD COLUMN     "inUseCarretePeso" INTEGER,
ADD COLUMN     "inUseCarreteTipoId" TEXT,
ADD COLUMN     "inUseGramos" INTEGER,
ADD COLUMN     "inUsePesoBalanza" INTEGER,
ADD COLUMN     "runningCarretePeso" INTEGER,
ADD COLUMN     "runningCarreteTipoId" TEXT,
ADD COLUMN     "runningGramos" INTEGER,
ADD COLUMN     "runningPesoBalanza" INTEGER;

-- CreateTable
CREATE TABLE "TipoDeCarrete" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "gramos" INTEGER NOT NULL,

    CONSTRAINT "TipoDeCarrete_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TipoDeCarrete_organizationId_nombre_key" ON "TipoDeCarrete"("organizationId", "nombre");

-- AddForeignKey
ALTER TABLE "StockCount" ADD CONSTRAINT "StockCount_inUseCarreteTipoId_fkey" FOREIGN KEY ("inUseCarreteTipoId") REFERENCES "TipoDeCarrete"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockCount" ADD CONSTRAINT "StockCount_runningCarreteTipoId_fkey" FOREIGN KEY ("runningCarreteTipoId") REFERENCES "TipoDeCarrete"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TipoDeCarrete" ADD CONSTRAINT "TipoDeCarrete_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
