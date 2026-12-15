import type {
  RenovateAttempt,
  RenovateLink,
} from "@shepherdjerred/ops-model/facets.ts";
import { describe, expect, test } from "vitest";
import {
  buildDeterministicDeltaFallback,
  synthesizeRenovateVersionDelta,
} from "./llm-synthesizer.ts";
import type { ResolvedRenovateCandidate } from "./version-resolver.ts";

function makeCandidate(
  overrides: Partial<ResolvedRenovateCandidate> = {},
): ResolvedRenovateCandidate {
  return {
    packageName: "helm/chartmuseum",
    targetVersion: "0.16.0",
    runningVersion: "0.13.0",
    pinnedVersion: "0.14.0",
    effectiveFromVersion: "0.13.0",
    consumers: ["packages/homelab", "version-catalog"],
    ecosystem: "docker",
    updateType: "minor",
    cacheKey: "chartmuseum-0.13.0-0.16.0",
    ...overrides,
  };
}

const FIXED_NOW = new Date("2026-12-07T20:00:00.000Z");

describe("llm-synthesizer LLM outputs", () => {
  test("parses rich reader-first JSON, mirrors categorizedHighlights into empty highlights, and persists metadata", async () => {
    let capturedPrompt = "";
    const bestLinks: RenovateLink[] = [
      {
        kind: "announcement",
        label: "ChartMuseum 0.16 Announcement",
        url: "https://chartmuseum.com/blog/v0-16",
        primary: true,
      },
    ];
    const attempts: RenovateAttempt[] = [
      {
        source: "web-research",
        url: "https://chartmuseum.com/blog/v0-16",
        outcome: "hit",
        detail: "Verified official announcement",
        checkedAt: FIXED_NOW.toISOString(),
      },
    ];

    const delta = await synthesizeRenovateVersionDelta({
      candidate: makeCandidate(),
      evidence: {
        evidenceSource: "official-announcement",
        text: "* feat: OIDC token caching by @alice in https://github.com/helm/chartmuseum/pull/42",
        officialAnnouncementText:
          "ChartMuseum 0.16 adds OIDC token caching and removes the legacy v1 storage flag.",
        compareUrl:
          "https://github.com/helm/chartmuseum/compare/v0.13.0...v0.16.0",
        releaseUrls: [
          "https://github.com/helm/chartmuseum/releases/tag/v0.16.0",
        ],
        intermediateReleaseCount: 3,
        complete: true,
        bestLinks,
        attempts,
      },
      now: FIXED_NOW,
      generateLlmText: async (prompt) => {
        capturedPrompt = prompt;
        return JSON.stringify({
          headline: "OIDC token caching added; legacy v1 storage flag removed",
          summary:
            "Introduces OIDC token caching to reduce auth latency and removes the deprecated v1 storage flag endpoint.",
          impactLevel: "breaking",
          breakingChanges: ["Removed legacy v1 storage flag endpoint."],
          migrationNotes: [
            "Remove --storage-v1-compat flags from Helm values before upgrading.",
          ],
          categorizedHighlights: [
            {
              category: "security",
              text: "Caches OIDC tokens to cut external identity provider round-trips.",
            },
            {
              category: "breaking",
              text: "Drops the deprecated v1 storage compatibility endpoint.",
            },
          ],
          highlights: [],
          repoRelevance:
            "Used in packages/homelab; audit ChartMuseum Helm values for removed v1 storage flags before rolling 0.13.0 to 0.16.0.",
        });
      },
    });

    expect(capturedPrompt).toContain("officialAnnouncementText");
    expect(capturedPrompt).toContain("NEVER echo raw");
    expect(delta.headline).toBe(
      "OIDC token caching added; legacy v1 storage flag removed",
    );
    expect(delta.categorizedHighlights).toHaveLength(2);
    expect(delta.highlights).toEqual([
      "Caches OIDC tokens to cut external identity provider round-trips.",
      "Drops the deprecated v1 storage compatibility endpoint.",
    ]);
    expect(delta.migrationNotes).toEqual([
      "Remove --storage-v1-compat flags from Helm values before upgrading.",
    ]);
    expect(delta.evidenceComplete).toBe(true);
    expect(delta.synthesisSucceeded).toBe(true);
    expect(delta.reason).toBe("notes-found");
    expect(delta.bestLinks).toEqual(bestLinks);
    expect(delta.attempts).toEqual(attempts);
  });

  test("remains backwards-compatible with legacy JSON mocks lacking headline, categorizedHighlights, and migrationNotes", async () => {
    const delta = await synthesizeRenovateVersionDelta({
      candidate: makeCandidate(),
      evidence: {
        evidenceSource: "github-releases",
        text: "### v0.16.0\n- Added ETag headers for chart index.",
        compareUrl: undefined,
        releaseUrls: [
          "https://github.com/helm/chartmuseum/releases/tag/v0.16.0",
        ],
        intermediateReleaseCount: 1,
        complete: true,
      },
      now: FIXED_NOW,
      generateLlmText: async () =>
        JSON.stringify({
          summary: "Adds HTTP ETag caching for the chart index endpoint.",
          impactLevel: "low",
          breakingChanges: [],
          highlights: ["Adds ETag headers to chart index responses."],
          repoRelevance: "Consumed by packages/homelab; safe rollout.",
        }),
    });

    expect(delta.synthesisSucceeded).toBe(true);
    expect(delta.evidenceComplete).toBe(true);
    expect(delta.reason).toBe("notes-found");
    expect(delta.headline).toBeUndefined();
    expect(delta.categorizedHighlights).toBeUndefined();
    expect(delta.migrationNotes).toBeUndefined();
    expect(delta.highlights).toEqual([
      "Adds ETag headers to chart index responses.",
    ]);
  });

  test("clamps oversized LLM strings and arrays while still rejecting invalid enum values", async () => {
    const oversized = await synthesizeRenovateVersionDelta({
      candidate: makeCandidate({
        packageName: "kueue",
        targetVersion: "0.21.1",
      }),
      evidence: {
        evidenceSource: "github-releases",
        text: "### v0.21.1\n- Added multi-cluster queue fairness controls.",
        compareUrl: undefined,
        releaseUrls: [
          "https://github.com/kubernetes-sigs/kueue/releases/tag/v0.21.1",
        ],
        intermediateReleaseCount: 4,
        complete: true,
      },
      now: FIXED_NOW,
      generateLlmText: async () =>
        JSON.stringify({
          headline: "H".repeat(210),
          summary: "S".repeat(950),
          impactLevel: "high",
          breakingChanges: Array.from(
            { length: 10 },
            (_, idx) => `${String(idx)}:${"B".repeat(320)}`,
          ),
          migrationNotes: Array.from(
            { length: 8 },
            (_, idx) => `${String(idx)}:${"M".repeat(320)}`,
          ),
          categorizedHighlights: Array.from({ length: 12 }, (_, idx) => ({
            category: "feature",
            text: `${String(idx)}:${"C".repeat(320)}`,
          })),
          highlights: [
            "",
            ...Array.from(
              { length: 12 },
              (_, idx) => `${String(idx)}:${"L".repeat(320)}`,
            ),
          ],
          repoRelevance: "R".repeat(700),
        }),
    });

    expect(oversized.synthesisSucceeded).toBe(true);
    expect(oversized.reason).toBe("notes-found");
    expect(oversized.headline?.length).toBeLessThanOrEqual(160);
    expect(oversized.summary.length).toBeLessThanOrEqual(800);
    expect(oversized.repoRelevance.length).toBeLessThanOrEqual(600);
    expect(oversized.breakingChanges).toHaveLength(8);
    expect(oversized.migrationNotes).toHaveLength(6);
    expect(oversized.categorizedHighlights).toHaveLength(10);
    expect(oversized.highlights).toHaveLength(10);
    expect(oversized.highlights[0]?.length).toBeLessThanOrEqual(300);

    const invalidEnum = await synthesizeRenovateVersionDelta({
      candidate: makeCandidate(),
      evidence: {
        evidenceSource: "github-releases",
        text: "### v0.16.0\n- Added ETag headers.",
        compareUrl: undefined,
        releaseUrls: [],
        intermediateReleaseCount: 1,
        complete: true,
      },
      now: FIXED_NOW,
      generateLlmText: async () =>
        JSON.stringify({
          summary: "Valid summary.",
          impactLevel: "catastrophic",
          breakingChanges: [],
          repoRelevance: "Consumed by packages/homelab.",
        }),
    });

    expect(invalidEnum.synthesisSucceeded).toBe(false);
    expect(invalidEnum.reason).toBe("synthesis-failed");
  });
});

describe("llm-synthesizer deterministic fallbacks and reason states", () => {
  test("produces crisp digest-only fallback without invoking LLM", async () => {
    let llmCalled = false;
    const delta = await synthesizeRenovateVersionDelta({
      candidate: makeCandidate({
        packageName: "ghcr.io/siderolabs/installer",
        targetVersion: "1.11.5",
        runningVersion: "1.11.5",
        pinnedVersion: "1.11.5",
        effectiveFromVersion: "1.11.5",
        updateType: "digest",
      }),
      evidence: {
        evidenceSource: "none",
        text: "",
        compareUrl: undefined,
        releaseUrls: [],
        intermediateReleaseCount: 0,
        complete: true,
        reason: "digest-only",
      },
      now: FIXED_NOW,
      generateLlmText: async () => {
        llmCalled = true;
        return "{}";
      },
    });

    expect(llmCalled).toBe(false);
    expect(delta.reason).toBe("digest-only");
    expect(delta.headline).toBe(
      "Digest pin update on tag 1.11.5 (no version change)",
    );
    expect(delta.summary).toContain("Refreshes the container image digest");
    expect(delta.summary).toContain("keeping tag 1.11.5 unchanged");
    expect(delta.evidenceComplete).toBe(true);
    expect(delta.synthesisSucceeded).toBe(false);
  });

  test("produces crisp verified-no-notes fallback with bestLinks preserved", async () => {
    const bestLinks: RenovateLink[] = [
      {
        kind: "registry",
        label: "Docker Hub Tags",
        url: "https://hub.docker.com/r/acme/widget/tags",
      },
    ];
    const delta = await synthesizeRenovateVersionDelta({
      candidate: makeCandidate({
        packageName: "acme/widget",
        targetVersion: "2.4.0",
      }),
      evidence: {
        evidenceSource: "none",
        text: "",
        compareUrl: undefined,
        releaseUrls: [],
        intermediateReleaseCount: undefined,
        complete: true,
        reason: "verified-no-notes",
        bestLinks,
      },
      now: FIXED_NOW,
    });

    expect(delta.reason).toBe("verified-no-notes");
    expect(delta.headline).toBe(
      "No upstream release notes published for 2.4.0",
    );
    expect(delta.summary).toContain("no published release notes were found");
    expect(delta.summary).toContain("Docker Hub Tags");
    expect(delta.bestLinks).toEqual(bestLinks);
  });

  test("records fetch-failed reason and automatic retry summary", async () => {
    const delta = await synthesizeRenovateVersionDelta({
      candidate: makeCandidate(),
      evidence: {
        evidenceSource: "none",
        text: "",
        compareUrl: undefined,
        releaseUrls: [],
        intermediateReleaseCount: undefined,
        complete: false,
        reason: "fetch-failed",
      },
      now: FIXED_NOW,
    });

    expect(delta.reason).toBe("fetch-failed");
    expect(delta.summary).toContain("failed transiently");
    expect(delta.summary).toContain("automatic retry");
    expect(delta.evidenceComplete).toBe(false);
  });

  test("records synthesis-failed with evidenceComplete=true and synthesisSucceeded=false when LLM fails", async () => {
    const delta = await synthesizeRenovateVersionDelta({
      candidate: makeCandidate(),
      evidence: {
        evidenceSource: "github-releases",
        text: "### v0.16.0\n- Added OIDC token caching for S3 backends",
        compareUrl: undefined,
        releaseUrls: [
          "https://github.com/helm/chartmuseum/releases/tag/v0.16.0",
        ],
        intermediateReleaseCount: 1,
        complete: true,
      },
      now: FIXED_NOW,
      generateLlmText: async () => {
        throw new Error("upstream rate limited");
      },
    });

    expect(delta.reason).toBe("synthesis-failed");
    expect(delta.evidenceComplete).toBe(true);
    expect(delta.synthesisSucceeded).toBe(false);
    expect(delta.highlights).toContain(
      "Added OIDC token caching for S3 backends",
    );
  });

  test("strips PR-dump noise in deterministic fallback", () => {
    const output = buildDeterministicDeltaFallback(makeCandidate(), {
      evidenceSource: "github-releases",
      text: [
        "## What's Changed",
        "* feat: enable zstd compression for chart archives by @alice in https://github.com/helm/chartmuseum/pull/412",
        "* fix: avoid leaking file descriptors during S3 uploads by @bob in #415",
        "a1b2c3d4e5 fix: retry transient 503 responses from storage backend (#418)",
        "## New Contributors",
        "* @carol made their first contribution in https://github.com/helm/chartmuseum/pull/419",
        "**Full Changelog**: https://github.com/helm/chartmuseum/compare/v0.15.0...v0.16.0",
      ].join("\n"),
      compareUrl: undefined,
      releaseUrls: [],
      intermediateReleaseCount: 1,
    });

    expect(output.highlights).toEqual([
      "feat: enable zstd compression for chart archives",
      "fix: avoid leaking file descriptors during S3 uploads",
      "fix: retry transient 503 responses from storage backend",
    ]);
    for (const highlight of output.highlights) {
      expect(highlight).not.toContain("by @");
      expect(highlight).not.toContain("Full Changelog");
      expect(highlight).not.toContain("first contribution");
      expect(highlight).not.toContain("a1b2c3d4e5");
    }
  });
});
