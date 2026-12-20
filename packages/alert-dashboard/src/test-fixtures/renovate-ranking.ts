import type { RenovateFacet } from "@shepherdjerred/ops-model/facets.ts";
import type {
  RankedRenovateUpdate,
  RenovateRankedQueue,
  RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";

const SCANNED_AT = "2026-11-26T11:00:00Z";
const ANALYTICS_SDK = "Analytics SDK";
const ANALYTICS_SDK_PACKAGE = "analytics-node";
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
  latestReleaseAt: "2026-10-26T14:00:00Z",
  eligibleAt: "2026-11-25T14:00:00Z",
  reason: "The target release has passed the configured minimum age.",
};

function candidate(input: {
  name: string;
  target: Partial<RenovateTarget>;
  otherTargets?: readonly RenovateTarget[];
  assessment: Partial<Omit<RankedRenovateUpdate, "id" | "name" | "targets">>;
}): RankedRenovateUpdate {
  return {
    id: input.name,
    name: input.name,
    ecosystem: "npm",
    targets: [
      { ...JS_TARGET, packageName: input.name, ...input.target },
      ...(input.otherTargets ?? []),
    ],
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
        otherTargets: [
          {
            ...JS_TARGET,
            packageName: "prisma",
            filePath: "packages/alert-dashboard/package.json",
            currentValue: "^7.10.1",
            targetValue: "^8.0.0",
            currentVersion: "7.10.1",
            targetVersion: "8.0.0",
          },
        ],
        assessment: { effort: "m" },
      }),
      candidate({
        name: "TypeScript ESLint",
        target: {
          packageName: "typescript-eslint",
          filePath: "packages/eslint-config/package.json",
          currentValue: "^8.72.2",
          targetValue: "^8.72.2",
          currentVersion: "8.72.2",
          targetVersion: "8.72.2",
          currentDigest: "sha256:aaa111",
          digest: "sha256:bbb222",
          updateType: "digest",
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
        name: "Hono patch",
        target: {
          ...JS_TARGET,
          targetValue: "^4.12.19",
          targetVersion: "4.12.19",
        },
        assessment: {},
      }),
      candidate({
        name: "Hono major",
        target: { ...JS_TARGET, targetValue: "^5.0.0", targetVersion: "5.0.0" },
        assessment: {
          bake: {
            state: "waiting",
            eligibleAt: "2030-12-08T14:00:00Z",
            reason: "Waiting for the configured release age.",
          },
        },
      }),
      candidate({
        name: "Vitest",
        target: {
          currentValue: "^5.0.5",
          targetValue: "^5.0.9",
          currentVersion: "5.0.5",
          targetVersion: "5.0.9",
          filePath: "packages/alert-dashboard/package.json",
        },
        assessment: {},
      }),
      candidate({
        name: ANALYTICS_SDK,
        target: {
          packageName: ANALYTICS_SDK_PACKAGE,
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
    [ANALYTICS_SDK]: {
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
      reason: "notes-found",
      checkedAt: SCANNED_AT,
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
        headline:
          "Streaming disconnect propagation and stricter abort-signal contracts.",
        summary:
          "Updates streaming responses and request cancellation across edge and Bun runtimes.",
        impactLevel: "medium",
        breakingChanges: [
          "Custom streaming adapters must pass an abort signal.",
        ],
        migrationNotes: [
          "Pass request.signal into custom stream() callbacks before upgrading.",
        ],
        highlights: ["The streaming helper propagates disconnects."],
        categorizedHighlights: [
          {
            category: "breaking",
            text: "Custom streaming adapters must pass an abort signal.",
          },
          {
            category: "feature",
            text: "The streaming helper propagates client disconnects automatically.",
          },
          {
            category: "perf",
            text: "Reduces per-request header allocations on hot routes.",
          },
        ],
        repoRelevance: "Check golink’s request cancellation tests.",
        evidenceSource: "official-announcement",
        evidenceComplete: true,
        synthesisSucceeded: true,
        reason: "notes-found",
        compareUrl: "https://github.com/honojs/hono/compare/v4.12.18...v4.13.0",
        releaseUrls: ["https://github.com/honojs/hono/releases/tag/v4.13.0"],
        bestLinks: [
          {
            kind: "announcement",
            label: "Hono v4.13 release post",
            url: "https://hono.dev/blog/hono-v4-13",
            primary: true,
          },
          {
            kind: "release",
            label: "GitHub release v4.13.0",
            url: "https://github.com/honojs/hono/releases/tag/v4.13.0",
          },
          {
            kind: "compare",
            label: "Compare v4.12.18…v4.13.0",
            url: "https://github.com/honojs/hono/compare/v4.12.18...v4.13.0",
          },
          {
            kind: "registry",
            label: "npm package",
            url: "https://www.npmjs.com/package/hono/v/4.13.0",
          },
        ],
        attempts: [
          {
            source: "github-releases",
            url: "https://github.com/honojs/hono/releases/tag/v4.13.0",
            outcome: "hit",
            detail:
              "Found release notes covering v4.13.0 and linked official blog post.",
            checkedAt: SCANNED_AT,
          },
          {
            source: "official-announcement",
            url: "https://hono.dev/blog/hono-v4-13",
            outcome: "hit",
            detail: "Fetched official release announcement post.",
            checkedAt: SCANNED_AT,
          },
        ],
      },
    },
  ],
  Prisma: [
    {
      packageName: "@prisma/client",
      state: "partial",
      reason: "synthesis-failed",
      checkedAt: SCANNED_AT,
      currentVersion: "7.10.1",
      targetVersion: "8.0.0",
      delta: {
        cacheKey: "npm:@prisma/client:7.10.1->8.0.0",
        generatedAt: SCANNED_AT,
        runningVersion: null,
        pinnedVersion: "7.10.1",
        targetVersion: "8.0.0",
        effectiveFromVersion: "7.10.1",
        versionsBehindCount: 3,
        summary:
          "Deterministic excerpts extracted from GitHub Releases for Prisma 8.0.0.",
        impactLevel: "high",
        breakingChanges: [],
        highlights: ["Drops Node 18 and updates generated client entrypoints."],
        repoRelevance:
          "Review alert-dashboard and tracker Prisma client imports.",
        evidenceSource: "github-releases",
        evidenceComplete: true,
        synthesisSucceeded: false,
        reason: "synthesis-failed",
        compareUrl: "https://github.com/prisma/prisma/compare/7.10.1...8.0.0",
        releaseUrls: ["https://github.com/prisma/prisma/releases/tag/8.0.0"],
        bestLinks: [
          {
            kind: "release",
            label: "GitHub release 8.0.0",
            url: "https://github.com/prisma/prisma/releases/tag/8.0.0",
          },
          {
            kind: "compare",
            label: "Compare 7.10.1…8.0.0",
            url: "https://github.com/prisma/prisma/compare/7.10.1...8.0.0",
          },
        ],
        attempts: [
          {
            source: "github-releases",
            url: "https://github.com/prisma/prisma/releases/tag/8.0.0",
            outcome: "hit",
            detail: "Fetched 3 release bodies across 7.10.1 -> 8.0.0.",
            checkedAt: SCANNED_AT,
          },
          {
            source: "llm-synthesis",
            outcome: "error",
            detail:
              "Model returned invalid structured JSON; fell back to deterministic excerpts.",
            checkedAt: SCANNED_AT,
          },
        ],
      },
    },
    {
      packageName: "prisma",
      state: "unavailable",
      reason: "verified-no-notes",
      checkedAt: SCANNED_AT,
      currentVersion: "7.10.1",
      targetVersion: "8.0.0",
      delta: {
        cacheKey: "npm:prisma:7.10.1->8.0.0",
        generatedAt: SCANNED_AT,
        runningVersion: null,
        pinnedVersion: "7.10.1",
        targetVersion: "8.0.0",
        effectiveFromVersion: "7.10.1",
        versionsBehindCount: 3,
        summary: "",
        impactLevel: "none",
        breakingChanges: [],
        highlights: [],
        repoRelevance: "",
        evidenceSource: "none",
        evidenceComplete: true,
        synthesisSucceeded: false,
        reason: "verified-no-notes",
        releaseUrls: [],
        bestLinks: [
          {
            kind: "repo",
            label: "prisma/prisma repository",
            url: "https://github.com/prisma/prisma",
          },
        ],
        attempts: [
          {
            source: "github-releases",
            url: "https://github.com/prisma/prisma/releases",
            outcome: "miss",
            detail: "No standalone CLI release notes beyond @prisma/client.",
            checkedAt: SCANNED_AT,
          },
          {
            source: "web-research",
            outcome: "miss",
            detail: "Confirmed no separate upstream notes for the CLI wrapper.",
            checkedAt: SCANNED_AT,
          },
        ],
      },
    },
  ],
  "TypeScript ESLint": [
    {
      packageName: "typescript-eslint",
      state: "unavailable",
      reason: "digest-only",
      checkedAt: SCANNED_AT,
      currentVersion: "8.72.2",
      targetVersion: "8.72.2",
      currentDigest: "sha256:aaa111",
      targetDigest: "sha256:bbb222",
    },
  ],
  [ANALYTICS_SDK]: [
    {
      packageName: ANALYTICS_SDK_PACKAGE,
      state: "unavailable",
      reason: "verified-no-notes",
      checkedAt: SCANNED_AT,
      currentVersion: "5.0.0",
      targetVersion: "6.0.5",
      delta: {
        cacheKey: `npm:${ANALYTICS_SDK_PACKAGE}:5.0.0->6.0.5`,
        generatedAt: SCANNED_AT,
        runningVersion: null,
        pinnedVersion: "5.0.0",
        targetVersion: "6.0.5",
        effectiveFromVersion: "5.0.0",
        versionsBehindCount: 1,
        summary: "",
        impactLevel: "none",
        breakingChanges: [],
        highlights: [],
        repoRelevance: "",
        evidenceSource: "none",
        evidenceComplete: true,
        synthesisSucceeded: false,
        reason: "verified-no-notes",
        releaseUrls: [],
        attempts: [
          {
            source: "github-releases",
            outcome: "miss",
            detail: "No GitHub Release published for the target version.",
            checkedAt: SCANNED_AT,
          },
          {
            source: "web-research",
            outcome: "miss",
            detail: "No release blog post or changelog entry found.",
            checkedAt: SCANNED_AT,
          },
        ],
      },
    },
  ],
};
