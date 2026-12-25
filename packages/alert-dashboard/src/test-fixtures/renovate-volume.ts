import { Temporal } from "@js-temporal/polyfill";
import type {
  RenovateCandidateEnrichment,
  RenovateFacet,
} from "@shepherdjerred/ops-model/facets.ts";
import type {
  RankedRenovateUpdate,
  RenovateDisposition,
  RenovateRankingSnapshot,
  RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";

import { FIXTURE_RENOVATE_ENRICHMENT } from "./renovate-enrichment.ts";
import { CASE_SEEDS, type Seed } from "./renovate-volume-cases.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const BAKE_DAYS = 30;
const VOLUME_CANDIDATES = 313;
export const LONG_UPDATE_NAME = `example/${"very-long-monorepo-release-artifact-name-".repeat(5)}end`;

function instantText(epochMs: number): string {
  return Temporal.Instant.fromEpochMilliseconds(epochMs).toString();
}

function bakeOf(
  releasedDaysAgo: number | null,
  now: number,
): RankedRenovateUpdate["bake"] {
  if (releasedDaysAgo === null) {
    return {
      state: "unknown",
      eligibleAt: null,
      reason: "The registry gives no release date for this target.",
    };
  }
  const released = now - releasedDaysAgo * DAY_MS;
  const waiting = releasedDaysAgo < BAKE_DAYS;
  return {
    state: waiting ? "waiting" : "ready",
    latestReleaseAt: instantText(released),
    eligibleAt: instantText(released + BAKE_DAYS * DAY_MS),
    reason: waiting
      ? "The target release has not reached the configured minimum age."
      : "The target release has passed the configured minimum age.",
  };
}

function targetsOf(seed: Seed): RenovateTarget[] {
  const { packages = [seed.name], files = 1 } = seed;
  const [from, to] = [seed.from ?? "1.4.2", seed.to ?? "1.5.0"];
  return packages.flatMap((packageName) =>
    Array.from({ length: files }, (_, index) => ({
      manager: seed.ecosystem === "docker" ? "dockerfile" : "npm",
      datasource: seed.ecosystem ?? "npm",
      packageName,
      filePath: `packages/service-${String(index + 1).padStart(3, "0")}/package.json`,
      currentValue: from,
      targetValue: to,
      currentVersion: from,
      targetVersion: to,
      currentDigest: null,
      digest: null,
      updateType: seed.type ?? "minor",
      sourceUrl: `https://github.com/${seed.source ?? `example/${packageName.replaceAll(/[@/]/gu, "-")}`}`,
    })),
  );
}

function toCandidate(seed: Seed, now: number): RankedRenovateUpdate {
  const blockers = [...(seed.blockers ?? [])];
  return {
    id: seed.name,
    name: seed.name,
    ecosystem: seed.ecosystem ?? "npm",
    targets: targetsOf(seed),
    urgency: seed.urgency ?? "medium",
    effort: seed.effort ?? "m",
    needed: true,
    rationale:
      seed.rationale ??
      "The tracked release updates a dependency in active use.",
    evidenceUrls: [],
    bake: bakeOf(
      seed.releasedDaysAgo === undefined ? 12 : seed.releasedDaysAgo,
      now,
    ),
    blockers,
    ...(seed.manual === true ? { manualBlockers: blockers } : {}),
  };
}

const MANUAL = "Upgrade this by hand and check the migration guide.";
const FAMILY_SEEDS: readonly Seed[] = [
  ...CASE_SEEDS,
  ...["core", "metrics", "traces", "logs", "node", "proto", "web"].map(
    (name): Seed => ({
      name: `@telemetry/${name}`,
      source: "example/telemetry-js",
      from: "1.30.0",
      to: "2.4.0",
      type: "major",
      releasedDaysAgo: 44,
      effort: "l",
      manual: true,
      blockers: [MANUAL],
      breaking: "Exporters must be registered before the provider starts.",
    }),
  ),
  ...["react", "vue", "svelte", "docs"].map((name): Seed => ({
    name: `@stories/${name}`,
    source: "example/stories",
    releasedDaysAgo: 21,
  })),
  {
    name: "routing monorepo",
    packages: ["app-router", "app-router-dom", "@app-router/node"],
    source: "example/app-router",
    from: "8.1.0",
    to: "8.2.0",
    releasedDaysAgo: 34,
    effort: "s",
  },
  {
    name: "app-router v9",
    packages: ["app-router"],
    source: "example/app-router",
    from: "8.1.0",
    to: "9.0.0",
    type: "major",
    releasedDaysAgo: 3,
    effort: "l",
  },
  {
    name: "schema-kit",
    from: "4.1.0",
    to: "4.2.0",
    files: 137,
    releasedDaysAgo: 41,
    effort: "xs",
    urgency: "low",
  },
  { name: LONG_UPDATE_NAME, ecosystem: "github-releases", effort: "unknown" },
  {
    name: "undated-image",
    ecosystem: "docker",
    releasedDaysAgo: null,
    effort: "unknown",
  },
];

/** One bulletin of a security feed, which names a post and not a version. */
function bulletin(index: number): RankedRenovateUpdate {
  const id = String(4100 + index);
  const url = `https://forum.example.com/threads/security-fix.${id}/`;
  return {
    id: `forum-security-${id}`,
    name: "Forum security announcement",
    ecosystem: "manual security review",
    targets: [
      {
        manager: "custom.regex",
        datasource: "custom.forum-security",
        packageName: "forum-security",
        filePath: "packages/homelab/src/versions.ts",
        currentValue: "2.3.13",
        targetValue: `Security fix bulletin ${id}`,
        currentVersion: "2.3.13",
        targetVersion: null,
        currentDigest: null,
        digest: null,
        sourceUrl: url,
      },
    ],
    urgency: "high",
    effort: "unknown",
    needed: true,
    rationale: "A security bulletin needs a manual review.",
    evidenceUrls: [url],
    bake: {
      state: "unknown",
      eligibleAt: null,
      reason: "A bulletin has no release to wait for.",
    },
    blockers: ["Check whether the installed version is affected."],
    manualBlockers: ["Check whether the installed version is affected."],
  };
}

const ECOSYSTEMS = ["npm", "docker", "crate", "helm", "github-releases"];

/** Names and dates for the many unrelated updates that fill the queue. */
function fillerSeed(index: number): Seed {
  const name = `library-${String(index).padStart(3, "0")}`;
  const ecosystem = ECOSYSTEMS[index % ECOSYSTEMS.length] ?? "npm";
  const base: Seed = {
    name,
    ecosystem,
    files: 1 + (index % 3),
    // Every third pair shares a repository, as published packages often do.
    ...(index % 6 < 2
      ? { source: `example/shared-${String(Math.floor(index / 6))}` }
      : {}),
    to: `1.${String(5 + (Math.floor(index / 2) % 9))}.0`,
  };
  if (index % 29 === 4) {
    return {
      ...base,
      blockers: ["Waiting for a linked update."],
      releasedDaysAgo: 1 + (index % 28),
    };
  }
  return index % 11 === 0
    ? { ...base, releasedDaysAgo: 31 + (index % 40) }
    : { ...base, releasedDaysAgo: 1 + (index % 28) };
}

/** Release notes for one update, on the shape of the Hono fixture's. */
function breakingNotes(
  seed: Seed,
  change: string,
): RenovateCandidateEnrichment {
  const [notes] = FIXTURE_RENOVATE_ENRICHMENT["Hono"] ?? [];
  if (notes?.delta === undefined) throw new Error("Missing Hono evidence");
  const { from = "", to = "" } = seed;
  return {
    ...notes,
    packageName: seed.name,
    currentVersion: from,
    targetVersion: to,
    delta: {
      ...notes.delta,
      cacheKey: `npm:${seed.name}:${from}->${to}`,
      runningVersion: from,
      pinnedVersion: from,
      targetVersion: to,
      effectiveFromVersion: from,
      headline: "The SDK setup changes in this major version.",
      summary: "Exporters and providers are now set up in a fixed order.",
      breakingChanges: [change],
      migrationNotes: [],
      highlights: [],
      categorizedHighlights: [],
      repoRelevance: "Every service sets up its exporters.",
      compareUrl: undefined,
      releaseUrls: [],
      bestLinks: [],
    },
  };
}

function disposition(
  status: "published" | "closed",
  pull: number,
  updatedAt: string,
): RenovateDisposition {
  return {
    status,
    reason:
      status === "published"
        ? "Renovate opened a pull request."
        : "The pull request was closed without merging.",
    prUrl: `https://github.com/shepherdjerred/monorepo/pull/${String(pull)}`,
    updatedAt,
  };
}

/**
 * A scan of about the size the live one has (313 updates, over 700 targets),
 * with invented names. `now` anchors its dates.
 */
export function volumeRenovateFacet(
  base: RenovateFacet,
  now: number,
): RenovateFacet {
  const bulletins = Array.from({ length: 10 }, (_, index) => bulletin(index));
  const fillers = VOLUME_CANDIDATES - bulletins.length - FAMILY_SEEDS.length;
  const seeds = [
    ...FAMILY_SEEDS,
    ...Array.from({ length: fillers }, (_, index) => fillerSeed(index)),
  ];
  const scannedAt = instantText(now - 60 * 60 * 1000);
  const snapshot: RenovateRankingSnapshot = {
    scannedAt,
    baseSha: "725a3c4fa49d58fd0b448d7b8b6726af37bfa610",
    coverage: "complete",
    warnings: [],
    candidates: [...bulletins, ...seeds.map((seed) => toCandidate(seed, now))],
  };
  return {
    ...base,
    latestAttempt: undefined,
    ranking: {
      snapshot,
      dispositions: {
        "library-002": disposition("published", 5165, scannedAt),
        ...Object.fromEntries(
          seeds.flatMap(({ name, pull }) =>
            pull === undefined ? [] : [[name, disposition(...pull, scannedAt)]],
          ),
        ),
      },
    },
    enrichmentByCandidate: Object.fromEntries(
      seeds.flatMap((seed) =>
        seed.breaking === undefined
          ? []
          : [[seed.name, [breakingNotes(seed, seed.breaking)]]],
      ),
    ),
  };
}
