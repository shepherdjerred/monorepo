import type {
  RenovateCandidateEnrichment,
  RenovateEnrichmentReason,
  RenovateEvidenceSource,
  RenovateHighlightCategory,
  RenovateLink,
  RenovateLinkKind,
} from "@shepherdjerred/ops-model/facets.ts";

import type { PillTone } from "#client/visuals/pill.ts";

export type EvidenceBucket =
  | "complete"
  | "verified-none"
  | "digest-only"
  | "partial"
  | "pending";

export type EntryClassification = EvidenceBucket | "unexplained";

export type EvidenceBadgeInfo = {
  readonly label: string;
  readonly tone: PillTone;
};

export const EVIDENCE_FILTER_OPTIONS: Readonly<Record<EvidenceBucket, string>> =
  {
    complete: "Notes found",
    "verified-none": "Verified no notes",
    "digest-only": "Digest-only",
    partial: "Partial",
    pending: "Pending / Needs attention",
  };

export const EVIDENCE_BUCKET_CHIP: Readonly<
  Record<EvidenceBucket, EvidenceBadgeInfo>
> = {
  complete: { label: "Complete", tone: "ok" },
  "digest-only": { label: "Digest-only", tone: "info" },
  "verified-none": { label: "No notes", tone: "neutral" },
  partial: { label: "Partial", tone: "warning" },
  pending: { label: "Pending", tone: "neutral" },
};

export const HIGHLIGHT_CATEGORY_LABELS: Readonly<
  Record<RenovateHighlightCategory, string>
> = {
  security: "Security",
  breaking: "Breaking",
  feature: "Feature",
  fix: "Fix",
  perf: "Perf",
  deprecation: "Deprecation",
  ops: "Ops",
};

const COMPLETE_SOURCE_LABELS: Readonly<
  Partial<Record<RenovateEvidenceSource, string>>
> = {
  "official-announcement": "Complete · Official post",
  "github-releases": "Complete · GitHub Releases",
  "changelog-file": "Complete · CHANGELOG.md",
  "github-tags": "Complete · GitHub Tags",
  "github-compare": "Complete · GitHub Compare",
  "registry-metadata": "Complete · Registry",
  "web-research": "Complete · Web research",
};

const FALLBACK_STATE_BADGES: Readonly<
  Record<RenovateCandidateEnrichment["state"], EvidenceBadgeInfo>
> = {
  complete: { label: "Summarized", tone: "ok" },
  partial: { label: "Partial release evidence", tone: "warning" },
  unavailable: { label: "Release evidence unavailable", tone: "neutral" },
  pending: { label: "Summary pending", tone: "neutral" },
};

const REASON_WHY: Readonly<Partial<Record<RenovateEnrichmentReason, string>>> =
  {
    "digest-only":
      "Same-version digest rebuild; upstream release notes are intentionally not reused.",
    "verified-no-notes":
      "Checked deterministic sources and web search; upstream publishes no release notes for this version.",
    "fetch-failed":
      "Upstream fetch failed transiently; scheduled for automatic retry on the next run.",
    "synthesis-failed":
      "Upstream notes were fetched, but LLM synthesis failed; showing deterministic fallback.",
    truncated:
      "Upstream release notes exceeded the evidence budget; showing highest-signal excerpts.",
    "research-deferred":
      "Deterministic sources had no notes; queued for bounded web research.",
    "no-github-releases":
      "Upstream repository publishes no GitHub Releases for this version.",
    "tag-format-unmatched":
      "Could not match the target version to an upstream Git tag.",
    "no-source-resolved":
      "Could not resolve an upstream source repository for this package.",
    "notes-empty":
      "Upstream release entry exists, but its body contains no notes.",
  };

const LINK_KIND_PRIORITY: Readonly<Record<RenovateLinkKind, number>> = {
  announcement: 0,
  migration: 1,
  release: 2,
  changelog: 3,
  compare: 4,
  registry: 5,
  repo: 6,
  docs: 7,
};

export function evidenceBadge(
  entry: RenovateCandidateEnrichment,
): EvidenceBadgeInfo {
  const { state, delta } = entry;
  const reason = entry.reason ?? delta?.reason;

  if (state === "complete") {
    if (delta?.evidenceComplete === undefined) {
      return { label: "Summarized", tone: "neutral" };
    }
    if (!delta.evidenceComplete) return FALLBACK_STATE_BADGES.partial;
    const label = COMPLETE_SOURCE_LABELS[delta.evidenceSource];
    return { label: label ?? "Summarized", tone: "ok" };
  }
  if (reason === "fetch-failed") {
    return { label: "Fetch failed · retrying", tone: "warning" };
  }
  if (reason === "research-deferred") {
    return { label: "Research queued", tone: "neutral" };
  }
  if (state === "unavailable" && reason === "digest-only") {
    return { label: "Digest-only", tone: "info" };
  }
  if (state === "unavailable" && reason === "verified-no-notes") {
    return { label: "Verified: no notes", tone: "neutral" };
  }
  if (state === "partial" && reason === "truncated") {
    return { label: "Partial · truncated", tone: "warning" };
  }
  if (state === "partial" && reason === "synthesis-failed") {
    return { label: "Partial · summary fallback", tone: "warning" };
  }
  return FALLBACK_STATE_BADGES[state];
}

export function evidenceWhy(entry: RenovateCandidateEnrichment): string {
  const { state, delta } = entry;
  const reason = entry.reason ?? delta?.reason;

  if (reason !== undefined && reason !== "notes-found") {
    const byReason = REASON_WHY[reason];
    if (byReason !== undefined) return byReason;
  }
  if (state === "partial" && delta?.synthesisSucceeded === false) {
    return REASON_WHY["synthesis-failed"] ?? "Showing deterministic fallback.";
  }
  if (state === "complete") {
    if (delta?.evidenceComplete === undefined) {
      return "Showing a saved summary. Release-note coverage is unverified.";
    }
    if (!delta.evidenceComplete) {
      return "Summarized available upstream release notes; intermediate versions may be omitted.";
    }
    if (
      delta.evidenceSource === "github-compare" ||
      delta.evidenceSource === "github-tags"
    ) {
      return "Summarized upstream commits in the version range.";
    }
    return "Verified upstream release notes covering target version.";
  }
  if (state === "partial") {
    return "Partial upstream release evidence collected for this version range.";
  }
  if (state === "unavailable") {
    return "No upstream release notes were found for this update.";
  }
  return "Release-note enrichment has not completed yet.";
}

export function classifyEnrichmentEntry(
  entry: RenovateCandidateEnrichment,
): EntryClassification {
  const reason = entry.reason ?? entry.delta?.reason;
  if (entry.state === "complete") {
    return entry.delta?.evidenceComplete === true ? "complete" : "partial";
  }
  if (reason === "digest-only") return "digest-only";
  if (entry.state === "unavailable" && reason === "verified-no-notes") {
    return "verified-none";
  }
  if (entry.state === "partial") return "partial";
  if (
    entry.state === "pending" ||
    reason === "fetch-failed" ||
    reason === "research-deferred"
  ) {
    return "pending";
  }
  return "unexplained";
}

export function candidateEvidenceBucket(
  entries: readonly RenovateCandidateEnrichment[] | undefined,
): EvidenceBucket {
  if (entries === undefined || entries.length === 0) return "pending";
  const kinds = entries.map((entry) => classifyEnrichmentEntry(entry));
  if (kinds.every((kind) => kind === "complete")) return "complete";
  if (kinds.every((kind) => kind === "digest-only")) return "digest-only";
  if (kinds.every((kind) => kind === "verified-none")) return "verified-none";
  if (kinds.includes("partial")) return "partial";

  const hasComplete = kinds.includes("complete");
  const hasUnresolved = kinds.some(
    (kind) => kind === "pending" || kind === "unexplained",
  );
  if (hasComplete && hasUnresolved) return "partial";
  if (hasComplete) return "complete";
  if (hasUnresolved) return "pending";
  return "verified-none";
}

export function hasPrimaryAnnouncement(
  entries: readonly RenovateCandidateEnrichment[] | undefined,
): boolean {
  if (entries === undefined) return false;
  return entries.some(
    (entry) =>
      entry.delta?.bestLinks?.some(
        (link) => link.kind === "announcement" && link.primary === true,
      ) === true,
  );
}

export function hasBreakingChanges(
  entries: readonly RenovateCandidateEnrichment[] | undefined,
): boolean {
  if (entries === undefined) return false;
  return entries.some(
    (entry) => (entry.delta?.breakingChanges.length ?? 0) > 0,
  );
}

export function sortBestLinks(
  links: readonly RenovateLink[],
): readonly RenovateLink[] {
  return links.toSorted((left, right) => {
    const primaryDiff =
      Number(right.primary === true) - Number(left.primary === true);
    if (primaryDiff !== 0) return primaryDiff;
    return LINK_KIND_PRIORITY[left.kind] - LINK_KIND_PRIORITY[right.kind];
  });
}

export function isPrimaryLink(link: RenovateLink): boolean {
  return (
    link.primary === true ||
    link.kind === "announcement" ||
    link.kind === "migration"
  );
}
