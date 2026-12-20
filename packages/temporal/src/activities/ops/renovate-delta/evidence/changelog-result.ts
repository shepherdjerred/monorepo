import type {
  RenovateAttempt,
  RenovateEnrichmentReason,
  RenovateEvidenceSource,
  RenovateLink,
} from "@shepherdjerred/ops-model/facets.ts";
import {
  sameVersion,
  type GithubEvidenceSlice,
} from "#activities/ops/renovate-delta/github-release-evidence.ts";
import { isNoisyReleaseBody } from "#activities/ops/renovate-delta/official-notes-finder.ts";
import { sanitizeHttpsUrls } from "#activities/ops/renovate-delta/semver-utils.ts";
import type { ResolvedRenovateCandidate } from "#activities/ops/renovate-delta/version-resolver.ts";

export type ChangelogEvidence = {
  readonly evidenceSource: RenovateEvidenceSource;
  readonly text: string;
  readonly officialAnnouncementText?: string | undefined;
  readonly compareUrl: string | undefined;
  readonly releaseUrls: readonly string[];
  readonly intermediateReleaseCount: number | undefined;
  readonly complete?: boolean;
  readonly reason?: RenovateEnrichmentReason | undefined;
  readonly bestLinks?: readonly RenovateLink[] | undefined;
  readonly attempts?: readonly RenovateAttempt[] | undefined;
  readonly noisyEvidence?: boolean | undefined;
};

export function hasIntermediateReleases(
  candidate: ResolvedRenovateCandidate,
): boolean {
  return (candidate.intermediateVersions?.length ?? 0) > 0;
}

export function releaseNotesReason(
  complete: boolean,
  original: RenovateEnrichmentReason | undefined,
): RenovateEnrichmentReason {
  return complete && original !== "truncated"
    ? "notes-found"
    : (original ?? "notes-empty");
}

export function finalizeChangelogEvidence(input: {
  readonly candidate: ResolvedRenovateCandidate;
  readonly evidence: GithubEvidenceSlice | undefined;
  readonly homepageUrl: string | undefined;
  readonly officialAnnouncementText: string | undefined;
  readonly failureReason: RenovateEnrichmentReason;
  readonly bestLinks: RenovateLink[];
  readonly attempts: RenovateAttempt[];
}): ChangelogEvidence {
  const { candidate, evidence, officialAnnouncementText, bestLinks, attempts } =
    input;
  if (evidence === undefined) {
    return {
      evidenceSource: "none",
      text: "",
      compareUrl: undefined,
      releaseUrls: sanitizeHttpsUrls(
        [
          candidate.changelogUrl,
          candidate.sourceUrl,
          input.homepageUrl,
          ...bestLinks.map(({ url }) => url),
        ].filter((url) => url !== undefined),
      ),
      intermediateReleaseCount: undefined,
      complete: false,
      reason: input.failureReason,
      bestLinks,
      attempts,
      noisyEvidence: false,
    };
  }

  const coveredVersions = evidence.coveredVersions ?? [];
  const rangeCovered =
    evidence.verifiedCompareRange === true ||
    (candidate.intermediateVersions ?? []).every((version) =>
      coveredVersions.some((covered) => sameVersion(version, covered)),
    );
  const noisyEvidence =
    officialAnnouncementText === undefined &&
    (evidence.evidenceSource === "github-releases" ||
      evidence.evidenceSource === "github-compare" ||
      evidence.evidenceSource === "github-tags") &&
    isNoisyReleaseBody(evidence.text);

  return {
    ...evidence,
    ...(!rangeCovered && evidence.complete
      ? { complete: false, reason: "notes-empty" as const }
      : {}),
    ...(officialAnnouncementText === undefined
      ? {}
      : { officialAnnouncementText }),
    bestLinks,
    attempts,
    noisyEvidence,
  };
}
