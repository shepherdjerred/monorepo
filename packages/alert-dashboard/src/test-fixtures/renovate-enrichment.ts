import type { RenovateFacet } from "@shepherdjerred/ops-model/facets.ts";
import {
  ANALYTICS_SDK,
  ANALYTICS_SDK_PACKAGE,
  SCANNED_AT,
} from "./renovate-ranking.ts";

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
