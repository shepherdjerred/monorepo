import type { GitHubReleaseNote } from "@shepherdjerred/ops-clients/github.ts";
import {
  compareRankedRenovateUpdates,
  type RankedRenovateUpdate,
  type RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";

import {
  compareSemver,
  isVersionInDeltaWindow,
  parseSemver,
} from "#activities/ops/renovate-delta/semver-utils.ts";
import { filterReleasesForComponent } from "#activities/ops/renovate-delta/tag-matching.ts";
import { manualOnlyReason } from "./manual-only.ts";
import type { AdvisoryImpact } from "./ranking-advisories.ts";
import { publicEvidenceUrl } from "./ranking-diagnostics.ts";
import { candidateId, targetKey, type LookupTarget } from "./ranking-report.ts";

export type ReleaseSourceStatus =
  | "ok"
  | "digest-only"
  | "no-github-source"
  | "fetch-failed"
  | "empty-notes";

export type ReleaseEvidence = {
  readonly breaking: boolean;
  readonly urls: string[];
  readonly complete: boolean;
  readonly sourceStatus?: ReleaseSourceStatus;
};

type AssessmentEvidence = {
  readonly advisories: ReadonlyMap<LookupTarget, AdvisoryImpact>;
  readonly releases: ReadonlyMap<LookupTarget, ReleaseEvidence>;
};

export function githubReleaseSource(
  entry: LookupTarget,
): { owner: string; name: string } | null {
  for (const href of entry.evidenceUrls) {
    const url = new URL(href);
    const [, owner, name] = url.pathname.split("/");
    if (
      owner !== undefined &&
      name !== undefined &&
      url.hostname === "github.com" &&
      /^[\w.-]+$/u.test(owner) &&
      /^[\w.-]+$/u.test(name)
    ) {
      return { owner, name: name.replace(/\.git$/u, "") };
    }
  }
  return null;
}

export function extractReleaseEvidence(
  entry: LookupTarget,
  releases: readonly GitHubReleaseNote[],
  complete: boolean,
): ReleaseEvidence {
  const version = entry.target.targetVersion;
  if (version === null) {
    return {
      breaking: false,
      urls: [],
      complete,
      sourceStatus: "no-github-source",
    };
  }
  const allowPrerelease = parseSemver(version)?.prerelease !== undefined;
  const scoped = filterReleasesForComponent(releases, {
    packageName: entry.target.packageName,
    lookupName: entry.lookupName,
  });
  const matching = scoped.filter(
    (release) =>
      (allowPrerelease || !release.prerelease) &&
      isVersionInDeltaWindow({
        candidateTag: release.tagName,
        effectiveFromVersion: entry.target.currentVersion,
        targetVersion: version,
      }),
  );
  const withNotes = matching.filter((release) => release.body.trim() !== "");
  const emptyBodies = withNotes.length < matching.length;
  const lowerCovered =
    entry.target.currentVersion === null ||
    complete ||
    scoped.some(
      (release) =>
        (compareSemver(release.tagName, entry.target.currentVersion ?? "") ??
          Infinity) <= 0,
    );
  const effectiveComplete = !emptyBodies && lowerCovered && complete;
  return {
    complete: effectiveComplete,
    sourceStatus: emptyBodies ? "empty-notes" : "ok",
    breaking: withNotes.some((release) =>
      /^\s*(?:#+\s*|[-*]\s*)?breaking\b|\bbreaking\s+changes?\b/imu.test(
        release.body,
      ),
    ),
    urls: (withNotes.length > 0 ? withNotes : matching)
      .slice(0, 4)
      .flatMap((release) => {
        const url = publicEvidenceUrl(release.url);
        return url === undefined ? [] : [url];
      }),
  };
}

const LIVE_CLUSTER_UPGRADE_PACKAGES = new Set([
  "siderolabs/talos",
  "siderolabs/kubelet",
  "siderolabs/installer-liskov",
  "siderolabs/installer-torvalds",
  "ghcr.io/siderolabs/installer",
  "kubernetes/kubernetes",
]);

function platformProof(entry: LookupTarget): string | null {
  const { lookupName, target } = entry;
  if (
    LIVE_CLUSTER_UPGRADE_PACKAGES.has(lookupName) ||
    LIVE_CLUSTER_UPGRADE_PACKAGES.has(target.packageName)
  ) {
    return "Talos and Kubernetes require the coordinated live cluster upgrade procedure.";
  }
  if (
    lookupName.startsWith("shepherdjerred/") &&
    lookupName.endsWith("/prod")
  ) {
    return "First-party production promotion requires the owning release procedure.";
  }
  if (lookupName === "gpui-kit" || lookupName.startsWith("gpui-pre")) {
    return "Scout Desktop GPUI needs a separate PR and the required Windows interaction check.";
  }
  if (
    lookupName === "Microsoft.WindowsAppSDK" ||
    lookupName === "Microsoft.Windows.SDK.BuildTools"
  ) {
    return "The Windows App SDK requires a native Windows build and packaging check.";
  }
  return target.filePath.startsWith(".github/workflows/")
    ? "GitHub workflow changes require a publisher with workflow permissions."
    : null;
}

function combinedBake(
  entries: readonly LookupTarget[],
): RankedRenovateUpdate["bake"] {
  const unknown = entries.find((entry) => entry.bake.state === "unknown");
  if (unknown !== undefined) return unknown.bake;
  let eligibleAt: string | null = null;
  let latestReleaseAt: string | undefined;
  for (const { bake } of entries) {
    if (bake.eligibleAt === null || bake.latestReleaseAt === undefined) {
      return {
        state: "unknown",
        eligibleAt: null,
        reason: "An exact release timestamp is missing from the group.",
      };
    }
    if (eligibleAt === null || bake.eligibleAt > eligibleAt)
      eligibleAt = bake.eligibleAt;
    if (latestReleaseAt === undefined || bake.latestReleaseAt > latestReleaseAt)
      latestReleaseAt = bake.latestReleaseAt;
  }
  return entries.some((entry) => entry.bake.state === "waiting")
    ? {
        state: "waiting",
        eligibleAt,
        latestReleaseAt,
        reason: "At least one member is still within its release-age wait.",
      }
    : {
        state: "ready",
        eligibleAt,
        latestReleaseAt,
        reason: "All members passed the applicable release-age rules.",
      };
}

function estimateEffort(input: {
  paths: number;
  packages: number;
  breaking: boolean;
  releaseNotesBreaking: boolean;
  releaseNotesPartial: boolean;
  blockers: readonly string[];
}): RankedRenovateUpdate["effort"] {
  if (input.blockers.length > 0) return "unknown";
  const missingBreakingEvidence =
    input.releaseNotesBreaking || input.releaseNotesPartial;
  if (missingBreakingEvidence || input.breaking) {
    if (missingBreakingEvidence && input.paths > 20) return "xl";
    return input.paths > 6 || input.packages > 3 ? "l" : "m";
  }
  if (input.paths > 8 || input.packages > 4) return "m";
  return input.paths > 1 ? "s" : "xs";
}

function groupTargetsConflict(targets: readonly RenovateTarget[]): boolean {
  const slots = new Map<string, string>();
  for (const target of targets) {
    const slot = JSON.stringify([
      target.filePath,
      target.packageName,
      target.currentValue,
      target.currentDigest,
    ]);
    const desired = JSON.stringify([
      target.targetValue,
      target.targetVersion,
      target.digest,
    ]);
    const previous = slots.get(slot);
    if (previous !== undefined && previous !== desired) return true;
    slots.set(slot, desired);
  }
  return false;
}

function advisoryBlocker(impact: AdvisoryImpact | undefined): string | null {
  switch (impact?.state) {
    case "missing-version":
      return "Advisory assessment needs exact installed and target versions.";
    case "unavailable":
      return "Advisory lookup did not complete for this target.";
    case "assessed":
    case undefined:
      return null;
  }
}

function releaseCoverageRationale(
  releaseNotes: readonly ReleaseEvidence[],
  releaseNotesPartial: boolean,
): string {
  if (releaseNotes.some((item) => item.sourceStatus === "fetch-failed")) {
    return "Upstream release-note fetch failed.";
  }
  if (releaseNotes.some((item) => item.sourceStatus === "no-github-source")) {
    return "No GitHub release source configured; check enrichment evidence.";
  }
  if (releaseNotes.some((item) => item.sourceStatus === "empty-notes")) {
    return "Upstream GitHub releases had empty bodies; check enrichment evidence.";
  }
  return releaseNotesPartial
    ? "Upstream release-note coverage is incomplete."
    : "";
}

function changeSummary(input: {
  readonly breaking: boolean;
  readonly releaseNotesBreaking: boolean;
  readonly releaseNotesPartial: boolean;
  readonly allDigestOnly: boolean;
}): string {
  if (input.releaseNotesBreaking)
    return "Upstream release notes identify breaking changes.";
  if (input.breaking) return "The version jump may require source migration.";
  if (input.allDigestOnly) return "Digest-only update for a pinned tag.";
  return input.releaseNotesPartial
    ? ""
    : "Routine maintenance for a declared dependency.";
}

function classifyGroup(input: {
  branch: string;
  entries: LookupTarget[];
  evidence: AssessmentEvidence;
}): RankedRenovateUpdate {
  const { branch, entries, evidence } = input;
  const uniqueTargets = new Map(
    entries.map(({ target }) => [targetKey(target), target]),
  );
  const targets = [...uniqueTargets.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, target]) => target);
  const packages = [
    ...new Set(targets.map((target) => target.packageName)),
  ].sort();
  const paths = new Set(targets.map((target) => target.filePath));
  const fixed = new Set(
    entries.flatMap((entry) => evidence.advisories.get(entry)?.fixed ?? []),
  );
  const added = new Set(
    entries.flatMap((entry) => evidence.advisories.get(entry)?.added ?? []),
  );
  const releaseNotes = entries.flatMap((entry) => {
    const impact = evidence.releases.get(entry);
    return impact === undefined ? [] : [impact];
  });
  const manualBlockers = [
    ...new Set(
      entries.flatMap((entry) =>
        [manualOnlyReason(entry.target) ?? null, platformProof(entry)].filter(
          (message) => message !== null,
        ),
      ),
    ),
  ];
  const blockers = [
    ...new Set([
      ...manualBlockers,
      ...entries.flatMap((entry) =>
        [entry.blocker, advisoryBlocker(evidence.advisories.get(entry))].filter(
          (message) => message !== null,
        ),
      ),
      ...(groupTargetsConflict(targets)
        ? [
            "Renovate returned conflicting exact targets for a declaration in this group.",
          ]
        : []),
      ...(added.size === 0
        ? []
        : [
            `The target introduces an advisory absent from the installed version (${[...added].slice(0, 4).join(", ")}).`,
          ]),
    ]),
  ];
  const breaking = entries.some(
    (entry) => entry.breaking || entry.updateType === "major",
  );
  const releaseNotesBreaking = releaseNotes.some((release) => release.breaking);
  const releaseNotesPartial = releaseNotes.some((release) => !release.complete);
  const effort = estimateEffort({
    paths: paths.size,
    packages: packages.length,
    breaking,
    releaseNotesBreaking,
    releaseNotesPartial,
    blockers,
  });
  const devOnly = entries.every((entry) => entry.devOnly);
  const urgency: RankedRenovateUpdate["urgency"] =
    fixed.size > 0 ? "high" : devOnly ? "low" : "medium";
  const allDigestOnly =
    releaseNotes.length > 0 &&
    releaseNotes.every((release) => release.sourceStatus === "digest-only");
  const rationale = [
    fixed.size === 0
      ? ""
      : `Fixes known advisories ${[...fixed].slice(0, 4).join(", ")}.`,
    changeSummary({
      breaking,
      releaseNotesBreaking,
      releaseNotesPartial,
      allDigestOnly,
    }),
    releaseCoverageRationale(releaseNotes, releaseNotesPartial),
    `Renovate found ${String(paths.size)} affected declaration ${paths.size === 1 ? "file" : "files"}.`,
  ]
    .filter(Boolean)
    .join(" ");
  const ecosystems = new Set(
    targets.map((target) => target.datasource ?? target.manager),
  );
  return {
    id: candidateId(branch, targets),
    name: packages.join(", "),
    ecosystem:
      ecosystems.size === 1
        ? (ecosystems.values().next().value ?? "unknown")
        : "mixed",
    targets,
    urgency,
    effort,
    needed: true,
    rationale,
    evidenceUrls: [
      ...new Set([
        ...[...fixed, ...added].map(
          (id) => `https://osv.dev/vulnerability/${encodeURIComponent(id)}`,
        ),
        ...releaseNotes.flatMap((release) => release.urls),
        ...entries.flatMap((entry) => entry.evidenceUrls),
      ]),
    ].slice(0, 12),
    bake: combinedBake(entries),
    blockers,
    ...(manualBlockers.length === 0 ? {} : { manualBlockers }),
  };
}

export function rankLookupTargets(
  targets: readonly LookupTarget[],
  evidence: AssessmentEvidence,
): RankedRenovateUpdate[] {
  const groups = new Map<string, LookupTarget[]>();
  for (const target of targets) {
    const group = groups.get(target.branch) ?? [];
    group.push(target);
    groups.set(target.branch, group);
  }
  return [...groups]
    .map(([branch, entries]) =>
      classifyGroup({
        branch,
        entries: entries.sort((left, right) =>
          targetKey(left.target).localeCompare(targetKey(right.target)),
        ),
        evidence,
      }),
    )
    .sort(compareRankedRenovateUpdates);
}
