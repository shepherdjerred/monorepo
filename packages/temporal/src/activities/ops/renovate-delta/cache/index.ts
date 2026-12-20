import {
  RenovateCandidateEnrichmentSchema,
  type RenovateCandidateEnrichment,
} from "@shepherdjerred/ops-model/facets.ts";
import {
  renovateTargetFromVersion,
  renovateTargetSourceKey,
  renovateTargetToVersion,
  type RenovateRankingSnapshot,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod";

const LAG_CARRYOVER_MAX_AGE_MS = 48 * 60 * 60 * 1000;
export const CachedEnrichmentSchema = z.object({
  key: z.string(),
  checkedAt: z.iso.datetime(),
  noisyEvidence: z.literal(true).optional(),
  summary: RenovateCandidateEnrichmentSchema,
});
export type CachedEnrichment = z.infer<typeof CachedEnrichmentSchema>;
export const RenovateDeltaIndexSchema = z.object({
  baseSha: z.string().regex(/^[a-f0-9]{40}$/u),
  scannedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  byCandidate: z.record(z.string(), z.array(CachedEnrichmentSchema)),
});
export type RenovateDeltaIndex = z.infer<typeof RenovateDeltaIndexSchema>;

export function summaryWithCheckedAt(
  entry: CachedEnrichment,
): RenovateCandidateEnrichment {
  return entry.summary.checkedAt === undefined
    ? { ...entry.summary, checkedAt: entry.checkedAt }
    : entry.summary;
}

function carryoverKey(input: {
  readonly packageName: string;
  readonly sourceKey?: string | undefined;
  readonly currentVersion?: string | null | undefined;
  readonly targetVersion?: string | null | undefined;
  readonly currentDigest?: string | null | undefined;
  readonly targetDigest?: string | null | undefined;
}): string {
  return JSON.stringify([
    input.packageName,
    input.currentVersion ?? null,
    input.targetVersion ?? null,
    input.currentDigest ?? null,
    input.targetDigest ?? null,
    input.sourceKey,
  ]);
}

function indexPriorByRange(
  index: RenovateDeltaIndex,
): Map<string, CachedEnrichment> {
  const byRange = new Map<string, CachedEnrichment>();
  for (const [id, entries] of Object.entries(index.byCandidate)) {
    for (const entry of entries) {
      if (entry.summary.state === "pending") continue;
      const key = carryoverKey({
        ...entry.summary,
        currentVersion:
          entry.summary.currentVersion ??
          entry.summary.delta?.effectiveFromVersion,
        targetVersion:
          entry.summary.targetVersion ?? entry.summary.delta?.targetVersion,
        sourceKey: entry.summary.sourceKey ?? id,
      });
      const existing = byRange.get(key);
      if (existing === undefined || entry.checkedAt > existing.checkedAt) {
        byRange.set(key, entry);
      }
    }
  }
  return byRange;
}

function matchCandidateCarryover(
  candidate: RenovateRankingSnapshot["candidates"][number],
  byRange: ReadonlyMap<string, CachedEnrichment>,
): RenovateCandidateEnrichment[] {
  const seen = new Set<string>();
  const matched: RenovateCandidateEnrichment[] = [];
  for (const target of candidate.targets) {
    const endpoint = {
      packageName: target.packageName,
      currentVersion: renovateTargetFromVersion(target),
      targetVersion: renovateTargetToVersion(target),
      currentDigest: target.currentDigest,
      targetDigest: target.digest,
    };
    const key = carryoverKey({
      ...endpoint,
      sourceKey: renovateTargetSourceKey(target),
    });
    if (seen.has(key)) continue;
    seen.add(key);
    const entry =
      byRange.get(key) ??
      (target.registryUrl === undefined
        ? byRange.get(carryoverKey({ ...endpoint, sourceKey: candidate.id }))
        : undefined);
    if (entry !== undefined) matched.push(summaryWithCheckedAt(entry));
  }
  return matched;
}

export function carryOverEnrichment(
  snapshot: RenovateRankingSnapshot,
  index: RenovateDeltaIndex,
): Record<string, RenovateCandidateEnrichment[]> {
  const indexAgeMs =
    Date.parse(snapshot.scannedAt) - Date.parse(index.updatedAt);
  if (indexAgeMs > LAG_CARRYOVER_MAX_AGE_MS) return {};
  const byRange = indexPriorByRange(index);
  const summaries: Record<string, RenovateCandidateEnrichment[]> = {};
  for (const candidate of snapshot.candidates) {
    const matched = matchCandidateCarryover(candidate, byRange);
    if (matched.length > 0) summaries[candidate.id] = matched;
  }
  return summaries;
}

export function carryCompletedItems(
  index: RenovateDeltaIndex,
  current: RenovateDeltaIndex | undefined,
): RenovateDeltaIndex {
  if (
    current?.scannedAt !== index.scannedAt ||
    current.baseSha !== index.baseSha
  ) {
    return index;
  }
  const byCandidate: Record<string, CachedEnrichment[]> = {};
  for (const [id, entries] of Object.entries(index.byCandidate)) {
    const existing = new Map(
      current.byCandidate[id]?.map((item) => [item.key, item]),
    );
    byCandidate[id] = entries.map((entry) => {
      const previous = existing.get(entry.key);
      return previous === undefined ||
        previous.summary.state === "pending" ||
        (entry.summary.state !== "pending" &&
          previous.checkedAt <= entry.checkedAt)
        ? entry
        : previous;
    });
  }
  return { ...index, byCandidate };
}
