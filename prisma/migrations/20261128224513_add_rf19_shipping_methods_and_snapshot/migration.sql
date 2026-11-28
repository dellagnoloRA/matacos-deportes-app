-- phase: expand
-- Agrega los modelos ShippingMethod y ShippingZoneEntry (RF-19 S1-S4, S9, S17, S20),
-- las columnas opcionales de snapshot de envío en Sale (S8, S13), los índices únicos
-- parciales para zonas por método y el permiso RBAC ecommerce.envios_configurar (S12).

-- CreateEnum
CREATE TYPE "ShippingMethodType" AS ENUM ('DOMICILIO', 'RETIRO');

-- CreateEnum
CREATE TYPE "ShippingZoneMode" AS ENUM ('TODO_EL_PAIS', 'PROVINCIA_LOCALIDAD');

-- CreateEnum
CREATE TYPE "ShippingZoneEntryKind" AS ENUM ('PROVINCIA', 'LOCALIDAD', 'EXCLUSION_LOCALIDAD');

-- AlterTable: columnas opcionales de snapshot en Sale (sin alterar pedidos existentes)
ALTER TABLE "Sale" ADD COLUMN     "shippingFreeApplied" BOOLEAN,
ADD COLUMN     "shippingLocalityId" TEXT,
ADD COLUMN     "shippingLocalityName" TEXT,
ADD COLUMN     "shippingMethodId" TEXT,
ADD COLUMN     "shippingMethodName" TEXT,
ADD COLUMN     "shippingMethodType" "ShippingMethodType",
ADD COLUMN     "shippingProvinceId" TEXT,
ADD COLUMN     "shippingProvinceName" TEXT,
ADD COLUMN     "shippingZoneMatched" TEXT;

-- CreateTable
CREATE TABLE "ShippingMethod" (
    "id" TEXT NOT NULL,
    "systemKey" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "type" "ShippingMethodType" NOT NULL,
    "price" DECIMAL(12,2) NOT NULL,
    "estimatedDaysMin" INTEGER NOT NULL,
    "estimatedDaysMax" INTEGER NOT NULL,
    "minOrderAmount" DECIMAL(12,2),
    "maxOrderAmount" DECIMAL(12,2),
    "freeShippingFromAmount" DECIMAL(12,2),
    "trackingUrlTemplate" TEXT,
    "zoneMode" "ShippingZoneMode" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShippingMethod_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ShippingMethod_price_non_negative_check" CHECK ("price" >= 0),
    CONSTRAINT "ShippingMethod_estimated_days_check" CHECK ("estimatedDaysMin" >= 0 AND "estimatedDaysMax" >= "estimatedDaysMin"),
    CONSTRAINT "ShippingMethod_order_amount_range_check" CHECK (
        ("minOrderAmount" IS NULL OR "minOrderAmount" >= 0)
        AND ("maxOrderAmount" IS NULL OR "maxOrderAmount" >= 0)
        AND ("minOrderAmount" IS NULL OR "maxOrderAmount" IS NULL OR "minOrderAmount" <= "maxOrderAmount")
    ),
    CONSTRAINT "ShippingMethod_free_shipping_positive_check" CHECK ("freeShippingFromAmount" IS NULL OR "freeShippingFromAmount" > 0)
);

-- CreateTable
CREATE TABLE "ShippingZoneEntry" (
    "id" TEXT NOT NULL,
    "shippingMethodId" TEXT NOT NULL,
    "kind" "ShippingZoneEntryKind" NOT NULL,
    "provinceId" TEXT NOT NULL,
    "localityId" TEXT,
    "parentEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShippingZoneEntry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ShippingZoneEntry_kind_fields_check" CHECK (
        ("kind" = 'PROVINCIA' AND "localityId" IS NULL AND "parentEntryId" IS NULL)
        OR ("kind" = 'LOCALIDAD' AND "localityId" IS NOT NULL AND "parentEntryId" IS NULL)
        OR ("kind" = 'EXCLUSION_LOCALIDAD' AND "localityId" IS NOT NULL AND "parentEntryId" IS NOT NULL)
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "ShippingMethod_systemKey_key" ON "ShippingMethod"("systemKey");

-- CreateIndex
CREATE INDEX "ShippingMethod_active_displayOrder_idx" ON "ShippingMethod"("active", "displayOrder");

-- CreateIndex
CREATE INDEX "ShippingZoneEntry_shippingMethodId_idx" ON "ShippingZoneEntry"("shippingMethodId");

-- CreateIndex
CREATE INDEX "ShippingZoneEntry_provinceId_idx" ON "ShippingZoneEntry"("provinceId");

-- CreateIndex
CREATE INDEX "ShippingZoneEntry_localityId_idx" ON "ShippingZoneEntry"("localityId");

-- CreateIndex
CREATE INDEX "ShippingZoneEntry_parentEntryId_idx" ON "ShippingZoneEntry"("parentEntryId");

-- CreateIndex: unicidad de exclusiones dentro de una entrada PROVINCIA
CREATE UNIQUE INDEX "ShippingZoneEntry_parentEntryId_localityId_key" ON "ShippingZoneEntry"("parentEntryId", "localityId");

-- CreateIndex: índices únicos parciales para evitar zonas repetidas en un mismo método
CREATE UNIQUE INDEX "ShippingZoneEntry_shippingMethodId_provinceId_provincia_key"
    ON "ShippingZoneEntry"("shippingMethodId", "provinceId")
    WHERE "kind" = 'PROVINCIA';

CREATE UNIQUE INDEX "ShippingZoneEntry_shippingMethodId_localityId_localidad_key"
    ON "ShippingZoneEntry"("shippingMethodId", "localityId")
    WHERE "kind" = 'LOCALIDAD';

-- CreateIndex
CREATE INDEX "Sale_shippingMethodId_idx" ON "Sale"("shippingMethodId");

-- AddForeignKey
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_shippingMethodId_fkey" FOREIGN KEY ("shippingMethodId") REFERENCES "ShippingMethod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_shippingProvinceId_fkey" FOREIGN KEY ("shippingProvinceId") REFERENCES "GeorefProvince"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_shippingLocalityId_fkey" FOREIGN KEY ("shippingLocalityId") REFERENCES "GeorefLocality"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingZoneEntry" ADD CONSTRAINT "ShippingZoneEntry_shippingMethodId_fkey" FOREIGN KEY ("shippingMethodId") REFERENCES "ShippingMethod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingZoneEntry" ADD CONSTRAINT "ShippingZoneEntry_provinceId_fkey" FOREIGN KEY ("provinceId") REFERENCES "GeorefProvince"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingZoneEntry" ADD CONSTRAINT "ShippingZoneEntry_localityId_fkey" FOREIGN KEY ("localityId") REFERENCES "GeorefLocality"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShippingZoneEntry" ADD CONSTRAINT "ShippingZoneEntry_parentEntryId_fkey" FOREIGN KEY ("parentEntryId") REFERENCES "ShippingZoneEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Semilla idempotente del permiso RBAC ecommerce.envios_configurar y asignación al perfil Administrador (S12)
INSERT INTO "Permission" ("id", "code", "module", "description")
VALUES (
    gen_random_uuid()::text,
    'ecommerce.envios_configurar',
    'ECOMMERCE',
    'Configurar métodos, tarifas y zonas de envío de la tienda online'
)
ON CONFLICT ("code") DO UPDATE SET
    "module" = EXCLUDED."module",
    "description" = EXCLUDED."description";

INSERT INTO "ProfilePermission" ("profileId", "permissionId")
SELECT prof."id", perm."id"
FROM "Profile" prof
CROSS JOIN "Permission" perm
WHERE perm."code" = 'ecommerce.envios_configurar'
  AND prof."name" = 'Administrador'
ON CONFLICT ("profileId", "permissionId") DO NOTHING;
