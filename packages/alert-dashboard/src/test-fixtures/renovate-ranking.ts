import type { RenovateFacet } from "@shepherdjerred/ops-model/facets.ts";
import type {
  RankedRenovateUpdate,
  RenovateRankedQueue,
  RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";

const SCANNED_AT = "2026-11-26T11:00:00Z";
const JS_TARGET: RenovateTarget = {
  manager: "npm",
  datasource: "npm",
  packageName: "hono",
  filePath: "packages/golink/package.json",
  currentValue: "^4.12.18",
  targetValue: "^4.13.0",
  currentVersion: "4.12.18",
  targetVersion: "4.13.0",
  currentDigest: null,
  digest: null,
};
const READY: RankedRenovateUpdate["bake"] = {
  state: "ready",
  eligibleAt: "2026-11-25T14:00:00Z",
  reason: "The target release has passed the configured minimum age.",
};

function candidate(input: {
  name: string;
  target: Partial<RenovateTarget>;
  assessment: Partial<Omit<RankedRenovateUpdate, "id" | "name" | "targets">>;
}): RankedRenovateUpdate {
  return {
    id: input.name,
    name: input.name,
    ecosystem: "npm",
    targets: [{ ...JS_TARGET, packageName: input.name, ...input.target }],
    urgency: "medium",
    effort: "s",
    needed: true,
    rationale: "The tracked release updates a dependency in active use.",
    evidenceUrls: [],
    bake: READY,
    blockers: [],
    ...input.assessment,
  };
}

export const FIXTURE_RENOVATE_RANKING: RenovateRankedQueue = {
  snapshot: {
    scannedAt: SCANNED_AT,
    baseSha: "725a3c4fa49d58fd0b448d7b8b6726af37bfa610",
    coverage: "partial",
    warnings: ["Registry lookup failed for one Docker package."],
    renovateVersion: "44.263.6",
    lookupWarnings: ["Docker Hub rate limited a lookup for library/postgres."],
    exclusions: [
      {
        manager: "mise",
        datasource: "java-version",
        packageName: "java",
        filePath: ".mise.toml",
        reason: "The Corretto rule owns this pin.",
      },
    ],
    deprecations: [
      {
        current: "@opentelemetry/sdk-metrics@1.30.0",
        replacement: "@opentelemetry/sdk-metrics@2.x",
      },
    ],
    candidates: [
      candidate({
        name: "Prisma",
        target: {
          packageName: "@prisma/client",
          filePath: "packages/alert-dashboard/package.json",
          currentValue: "^7.10.1",
          targetValue: "^8.0.0",
          currentVersion: "7.10.1",
          targetVersion: "8.0.0",
        },
        assessment: { effort: "m" },
      }),
      candidate({
        name: "TypeScript ESLint",
        target: {
          packageName: "typescript-eslint",
          filePath: "packages/eslint-config/package.json",
          currentValue: "^8.72.2",
          targetValue: "^8.74.0",
          currentVersion: "8.72.2",
          targetVersion: "8.74.0",
        },
        assessment: { urgency: "low", effort: "m" },
      }),
      candidate({
        name: "Hono",
        target: JS_TARGET,
        assessment: {
          urgency: "high",
          effort: "xs",
          rationale:
            "The updated client fixes request handling in a shared API dependency.",
          evidenceUrls: ["https://github.com/honojs/hono/releases"],
        },
      }),
      candidate({
        name: "Vitest",
        target: {
          currentValue: "^5.0.5",
          targetValue: "^5.1.0",
          currentVersion: "5.0.5",
          targetVersion: "5.1.0",
          filePath: "packages/alert-dashboard/package.json",
        },
        assessment: {
          bake: {
            state: "waiting",
            eligibleAt: "2026-12-08T14:00:00Z",
            reason: "Waiting for the configured release age.",
          },
        },
      }),
      candidate({
        name: "PostHog SDK",
        target: {
          packageName: "posthog-node",
          filePath: "packages/streambot/package.json",
          currentValue: "^5.0.0",
          targetValue: "^6.0.5",
          currentVersion: "5.0.0",
          targetVersion: "6.0.5",
        },
        assessment: { urgency: "low" },
      }),
    ],
  },
  latestAttempt: {
    status: "failed",
    startedAt: "2026-11-28T11:15:00Z",
    finishedAt: "2026-11-28T11:20:00Z",
    reason: "The CLI lookup timed out.",
  },
  dispositions: {
    Prisma: {
      status: "blocked",
      reason: "Migration requires changes across several runtime clients.",
      revisedEffort: "l",
      updatedAt: SCANNED_AT,
    },
    "TypeScript ESLint": {
      status: "merged",
      reason: "The reviewed bundle is on main.",
      updatedAt: SCANNED_AT,
      prUrl: "https://github.com/shepherdjerred/monorepo/pull/5165",
    },
    "PostHog SDK": {
      status: "published",
      reason: "The JavaScript libraries bundle is awaiting review.",
      updatedAt: SCANNED_AT,
      prUrl: "https://github.com/shepherdjerred/monorepo/pull/5007",
    },
  },
};

export const FIXTURE_RENOVATE_ENRICHMENT: NonNullable<
  RenovateFacet["enrichmentByCandidate"]
> = {
  Hono: [
    {
      packageName: "hono",
      state: "complete",
      currentVersion: "4.12.18",
      targetVersion: "4.13.0",
      delta: {
        cacheKey: "npm:hono:4.12.18->4.13.0",
        generatedAt: SCANNED_AT,
        runningVersion: "4.12.15",
        pinnedVersion: "4.12.18",
        targetVersion: "4.13.0",
        effectiveFromVersion: "4.12.18",
        versionsBehindCount: 2,
        summary: "Updates streaming responses and request cancellation.",
        impactLevel: "medium",
        breakingChanges: [
          "Custom streaming adapters must pass an abort signal.",
        ],
        highlights: ["The streaming helper propagates disconnects."],
        repoRelevance: "Check golink’s request cancellation tests.",
        evidenceSource: "github-releases",
        compareUrl: "https://github.com/honojs/hono/compare/v4.12.18...v4.13.0",
        releaseUrls: ["https://github.com/honojs/hono/releases/tag/v4.13.0"],
      },
    },
  ],
  Prisma: [
    {
      packageName: "@prisma/client",
      state: "partial",
      currentVersion: "7.10.1",
      targetVersion: "8.0.0",
    },
    {
      packageName: "prisma",
      state: "unavailable",
      currentVersion: "7.10.1",
      targetVersion: "8.0.0",
    },
  ],
};
