-- phase: expand
-- Agrega las tablas locales del catálogo territorial oficial Georef 2.1 (RF-19, S15/S16):
-- GeorefProvince y GeorefLocality, con IDs oficiales como clave primaria y FK RESTRICT.

-- CreateTable
CREATE TABLE "GeorefProvince" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "isoId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "syncedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GeorefProvince_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GeorefLocality" (
    "id" TEXT NOT NULL,
    "provinceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "departmentId" TEXT,
    "departmentName" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "syncedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GeorefLocality_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GeorefProvince_active_name_idx" ON "GeorefProvince"("active", "name");

-- CreateIndex
CREATE INDEX "GeorefLocality_provinceId_idx" ON "GeorefLocality"("provinceId");

-- CreateIndex
CREATE INDEX "GeorefLocality_provinceId_active_name_idx" ON "GeorefLocality"("provinceId", "active", "name");

-- AddForeignKey
ALTER TABLE "GeorefLocality" ADD CONSTRAINT "GeorefLocality_provinceId_fkey" FOREIGN KEY ("provinceId") REFERENCES "GeorefProvince"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
