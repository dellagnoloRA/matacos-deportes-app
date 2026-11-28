-- phase: expand / reconcile drift introducido con db push.
-- Reconcilia en el historial de migraciones las tablas y columnas que ya existen
-- en prisma/schema.prisma: InstallmentPlan, LegalConsentLog, RevocationRequest,
-- Sale (shippingBranchCode, shippingBranchName), StoreSetting (cadeteriaCost,
-- facebookHandle, defaults de whatsappNumber y contactPhone) y User (avatarUrl, googleId).

-- AlterTable: Sale
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "shippingBranchCode" TEXT;
ALTER TABLE "Sale" ADD COLUMN IF NOT EXISTS "shippingBranchName" TEXT;

-- AlterTable: StoreSetting
ALTER TABLE "StoreSetting" ADD COLUMN IF NOT EXISTS "cadeteriaCost" DECIMAL(12,2) NOT NULL DEFAULT 2500;
ALTER TABLE "StoreSetting" ADD COLUMN IF NOT EXISTS "facebookHandle" TEXT DEFAULT 'matacosdeportes';
ALTER TABLE "StoreSetting" ALTER COLUMN "whatsappNumber" SET DEFAULT '5493704287158';
ALTER TABLE "StoreSetting" ALTER COLUMN "contactPhone" SET DEFAULT '+54 9 370 428-7158';

-- AlterTable: User
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "avatarUrl" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "googleId" TEXT;

-- CreateTable: InstallmentPlan
CREATE TABLE IF NOT EXISTS "InstallmentPlan" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "cardGroup" TEXT NOT NULL DEFAULT 'BANCARIZADAS',
    "cardBrands" TEXT[] DEFAULT ARRAY['VISA', 'MASTERCARD', 'CABAL']::TEXT[],
    "installments" INTEGER NOT NULL DEFAULT 3,
    "isPlanZ" BOOLEAN NOT NULL DEFAULT false,
    "interestRate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "minAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "order" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InstallmentPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable: LegalConsentLog
CREATE TABLE IF NOT EXISTS "LegalConsentLog" (
    "id" TEXT NOT NULL,
    "formType" TEXT NOT NULL,
    "acceptedTerms" BOOLEAN NOT NULL DEFAULT true,
    "termsVersion" TEXT NOT NULL,
    "acceptedPrivacy" BOOLEAN NOT NULL DEFAULT true,
    "privacyVersion" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "dni" TEXT,
    "name" TEXT,
    "customerId" TEXT,
    "saleId" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalConsentLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable: RevocationRequest
CREATE TABLE IF NOT EXISTS "RevocationRequest" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "saleId" TEXT,
    "orderCode" TEXT NOT NULL,
    "customerEmail" TEXT NOT NULL,
    "customerPhone" TEXT,
    "reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDIENTE_REVISION',
    "rejectionReason" TEXT,
    "rejectionProof" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RevocationRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (idempotentes)
CREATE INDEX IF NOT EXISTS "InstallmentPlan_active_order_idx" ON "InstallmentPlan"("active", "order");
CREATE INDEX IF NOT EXISTS "InstallmentPlan_cardGroup_idx" ON "InstallmentPlan"("cardGroup");

CREATE INDEX IF NOT EXISTS "LegalConsentLog_email_idx" ON "LegalConsentLog"("email");
CREATE INDEX IF NOT EXISTS "LegalConsentLog_createdAt_idx" ON "LegalConsentLog"("createdAt");
CREATE INDEX IF NOT EXISTS "LegalConsentLog_formType_idx" ON "LegalConsentLog"("formType");

CREATE UNIQUE INDEX IF NOT EXISTS "RevocationRequest_code_key" ON "RevocationRequest"("code");
CREATE INDEX IF NOT EXISTS "RevocationRequest_orderCode_idx" ON "RevocationRequest"("orderCode");
CREATE INDEX IF NOT EXISTS "RevocationRequest_customerEmail_idx" ON "RevocationRequest"("customerEmail");

CREATE UNIQUE INDEX IF NOT EXISTS "User_googleId_key" ON "User"("googleId");

-- AddForeignKey (idempotente)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'RevocationRequest_saleId_fkey'
    ) THEN
        ALTER TABLE "RevocationRequest"
        ADD CONSTRAINT "RevocationRequest_saleId_fkey"
        FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;
