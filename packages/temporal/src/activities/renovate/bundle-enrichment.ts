import type { RenovateRankingSnapshot } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { readLatestRenovateEnrichment } from "#activities/ops/renovate-delta/s3-cache.ts";
import type { StructuredLogger } from "#observability/logging.ts";
import type { BundleEnrichment } from "./bundle-choice.ts";

export async function readOptionalBundleEnrichment(
  snapshot: RenovateRankingSnapshot,
  log: StructuredLogger,
  read = readLatestRenovateEnrichment,
): Promise<BundleEnrichment> {
  try {
    return await read(snapshot);
  } catch {
    log("warning", "Release-note summaries are unavailable for this bundle");
    return {};
  }
}
