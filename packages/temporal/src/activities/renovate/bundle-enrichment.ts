import type { RenovateRankingSnapshot } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { readLatestRenovateEnrichment } from "#activities/ops/renovate-delta/s3-cache.ts";
import type { StructuredLogger } from "#observability/logging.ts";
import type { BundleEnrichment } from "./bundle-choice.ts";
import type { RenovateBundleInput } from "./bundle.ts";

// The Temporal Service defaults to a 2 MiB blob limit. The JSON budget leaves
// headroom for payload metadata and encoding. Optional notes use a smaller share.
const MAX_PROPOSAL_INPUT_BYTES = 2 * 1024 * 1024 - 64 * 1024;
const MAX_PROPOSAL_ENRICHMENT_BYTES = 128 * 1024;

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

function fitProposalEnrichment(
  candidates: RenovateBundleInput["candidates"],
  enrichment: BundleEnrichment,
  remainingBytes: number,
): BundleEnrichment {
  const selected = new Map<string, BundleEnrichment[string]>();
  for (const { id } of candidates) {
    const summaries = Object.hasOwn(enrichment, id)
      ? enrichment[id]
      : undefined;
    if (summaries === undefined || summaries.length === 0) continue;
    // The empty map's braces are already counted in the required payload.
    const bytes =
      Buffer.byteLength(JSON.stringify({ [id]: summaries })) -
      (selected.size === 0 ? 2 : 1);
    if (bytes > remainingBytes) continue;
    selected.set(id, summaries);
    remainingBytes -= bytes;
  }
  return Object.fromEntries(selected);
}

export async function boundedProposalInput(
  input: Omit<RenovateBundleInput, "enrichmentByCandidate">,
  readEnrichment: () => Promise<BundleEnrichment>,
): Promise<RenovateBundleInput> {
  const required = { ...input, enrichmentByCandidate: {} };
  const requiredBytes = Buffer.byteLength(JSON.stringify(required));
  if (requiredBytes > MAX_PROPOSAL_INPUT_BYTES) {
    throw new Error(
      `Renovate proposal candidate input is ${String(requiredBytes)} bytes and exceeds the ${String(MAX_PROPOSAL_INPUT_BYTES)}-byte Temporal payload budget.`,
    );
  }
  if (input.candidates.length === 0) return required;
  return {
    ...required,
    enrichmentByCandidate: fitProposalEnrichment(
      input.candidates,
      await readEnrichment(),
      Math.min(
        MAX_PROPOSAL_ENRICHMENT_BYTES,
        MAX_PROPOSAL_INPUT_BYTES - requiredBytes,
      ),
    ),
  };
}
