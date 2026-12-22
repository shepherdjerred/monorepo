-- AlterTable
ALTER TABLE "agents" ADD COLUMN "initiator" TEXT NOT NULL DEFAULT 'human';

-- CreateTable
CREATE TABLE "worker_vitals" (
    "machine_id" TEXT NOT NULL,
    "hostname" TEXT,
    "platform" TEXT,
    "cpu_util_pct" DOUBLE PRECISION NOT NULL,
    "cpu_cores" INTEGER NOT NULL,
    "memory_used_pct" DOUBLE PRECISION NOT NULL,
    "free_memory_mb" INTEGER NOT NULL,
    "on_battery" BOOLEAN,
    "observed_at" TIMESTAMPTZ(6) NOT NULL,
    "last_dispatched_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "worker_vitals_pkey" PRIMARY KEY ("machine_id")
);

-- CreateIndex
CREATE INDEX "agents_initiator_status_idx" ON "agents"("initiator", "status");
