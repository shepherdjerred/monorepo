-- AlterTable
ALTER TABLE "worker_vitals"
  ADD COLUMN "load_avg_1m" DOUBLE PRECISION,
  ADD COLUMN "iowait_pct" DOUBLE PRECISION,
  ADD COLUMN "disk_used_pct" DOUBLE PRECISION,
  ADD COLUMN "disk_free_gb" DOUBLE PRECISION,
  ADD COLUMN "inode_used_pct" DOUBLE PRECISION,
  ADD COLUMN "process_count" INTEGER;
