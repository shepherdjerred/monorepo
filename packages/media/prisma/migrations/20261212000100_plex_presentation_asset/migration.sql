CREATE TABLE "PlexPresentationAsset" (
    "serverMachineId" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "ratingKey" TEXT NOT NULL,
    "guid" TEXT NOT NULL,
    "original" BYTEA NOT NULL,
    "originalHash" TEXT NOT NULL,
    "appliedHash" TEXT,
    "pendingHash" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PlexPresentationAsset_pkey" PRIMARY KEY ("serverMachineId", "sectionId", "ratingKey"),
    CONSTRAINT "presentation_original_size" CHECK (octet_length("original") BETWEEN 1 AND 8388608),
    CONSTRAINT "presentation_original_identity" CHECK (encode(sha256("original"), 'hex') = "originalHash"),
    CONSTRAINT "presentation_applied_hash" CHECK ("appliedHash" ~ '^[a-f0-9]{64}$'),
    CONSTRAINT "presentation_pending_hash" CHECK ("pendingHash" ~ '^[a-f0-9]{64}$')
);
