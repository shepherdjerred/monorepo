import type { UnscopedPrismaClient } from "#src/database/tenancy/unscoped.ts";
import type { ReportLakeStagingTable } from "#src/report-lake/staging.ts";

export type ReportLakeProgress = {
  phase: string;
  table?: ReportLakeStagingTable;
  files?: number;
  rows?: number;
  skipped?: number;
};

export type CompactionOptions = {
  prisma?: UnscopedPrismaClient;
  lakeDir?: string;
  onProgress?: (progress: ReportLakeProgress) => void;
  abortSignal?: AbortSignal;
};
