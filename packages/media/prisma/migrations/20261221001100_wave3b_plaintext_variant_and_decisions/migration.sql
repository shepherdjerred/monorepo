-- AlterTable
ALTER TABLE "MediaRequest" ADD COLUMN "variant" TEXT;

-- AlterTable
ALTER TABLE "MediaIntent"
  ADD COLUMN "variant" TEXT,
  ADD COLUMN "plexEditionLabel" TEXT,
  ADD COLUMN "upgradeLocked" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "LibraryAsset"
  ADD COLUMN "variant" TEXT,
  ADD COLUMN "plexEditionLabel" TEXT,
  ADD COLUMN "upgradeLocked" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "AcquisitionAttempt" ADD COLUMN "variant" TEXT;

-- CreateTable
CREATE TABLE "CatalogVariantSuggestion" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "tmdbId" INTEGER NOT NULL,
    "suggestions" JSONB NOT NULL,
    "scannedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CatalogVariantSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VariantDecisionCache" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "tmdbId" INTEGER NOT NULL,
    "normalizedVariant" TEXT NOT NULL,
    "candidateKey" TEXT NOT NULL,
    "matched" BOOLEAN NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "model" TEXT NOT NULL,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VariantDecisionCache_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CatalogVariantSuggestion_kind_tmdbId_key" ON "CatalogVariantSuggestion"("kind", "tmdbId");

-- CreateIndex
CREATE UNIQUE INDEX "VariantDecisionCache_kind_tmdbId_normalizedVariant_candidat_key" ON "VariantDecisionCache"("kind", "tmdbId", "normalizedVariant", "candidateKey");
