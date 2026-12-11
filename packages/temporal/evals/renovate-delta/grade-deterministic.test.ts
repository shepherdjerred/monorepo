import { readFile } from "node:fs/promises";
import type {
  RenovateCandidateEnrichment,
  RenovateVersionDelta,
} from "@shepherdjerred/ops-model/facets.ts";
import { describe, expect, test } from "vitest";
import {
  GoldenCorpusSchema,
  gradeEntryDeterministic,
  summarizeDeterministicGrades,
  type GoldenEvalCase,
} from "./grade-deterministic.ts";
import {
  formatRenderedDrawerCard,
  gradeEntryQuality,
  summarizeQualityGrades,
  type QualityJudgeScore,
} from "./grade-quality.ts";

const NOW = "2026-12-07T20:00:00.000Z";
const okUrlChecker = () => Promise.resolve(true);
const brokenUrlChecker = () => Promise.resolve(false);

function makePolishedDelta(
  overrides: Partial<RenovateVersionDelta> = {},
): RenovateVersionDelta {
  return {
    cacheKey: "abc123",
    generatedAt: NOW,
    runningVersion: null,
    pinnedVersion: "1.3.0",
    targetVersion: "1.3.2",
    effectiveFromVersion: "1.3.0",
    versionsBehindCount: 2,
    headline: "Bun 1.3.2 fixes Node crypto regressions and speeds up SQLite",
    summary:
      "Bun 1.3.2 resolves several Node.js compatibility regressions in crypto and http2 while improving bun:sqlite query throughput.",
    impactLevel: "low",
    breakingChanges: [],
    highlights: [
      "Fixes TLS handshake regression under node:https",
      "Improves bun:sqlite prepared statement caching",
    ],
    categorizedHighlights: [
      {
        category: "fix",
        text: "Fixes TLS handshake regression under node:https",
      },
      {
        category: "perf",
        text: "Improves bun:sqlite prepared statement caching",
      },
    ],
    repoRelevance: "Used as the workspace runtime across all packages.",
    evidenceSource: "official-announcement",
    evidenceComplete: true,
    synthesisSucceeded: true,
    reason: "notes-found",
    releaseUrls: ["https://github.com/oven-sh/bun/releases/tag/bun-v1.3.2"],
    bestLinks: [
      {
        kind: "announcement",
        label: "Bun v1.3.2 blog post",
        url: "https://bun.com/blog/bun-v1.3.2",
        primary: true,
      },
      {
        kind: "release",
        label: "GitHub Release bun-v1.3.2",
        url: "https://github.com/oven-sh/bun/releases/tag/bun-v1.3.2",
      },
    ],
    attempts: [
      {
        source: "official-announcement",
        url: "https://bun.com/blog/bun-v1.3.2",
        outcome: "hit",
        detail: "Fetched official Bun v1.3.2 announcement post",
        checkedAt: NOW,
      },
    ],
    ...overrides,
  };
}

function makePolishedEntry(
  overrides: Partial<RenovateCandidateEnrichment> = {},
  deltaOverrides: Partial<RenovateVersionDelta> = {},
): RenovateCandidateEnrichment {
  return {
    packageName: "bun",
    state: "complete",
    checkedAt: NOW,
    reason: "notes-found",
    currentVersion: "1.3.0",
    targetVersion: "1.3.2",
    delta: makePolishedDelta(deltaOverrides),
    ...overrides,
  };
}

describe("golden-corpus.json", () => {
  test("validates cleanly against GoldenCorpusSchema and covers all cohorts", async () => {
    const raw = await readFile(
      new URL("golden-corpus.json", import.meta.url),
      "utf8",
    );
    const parsed = GoldenCorpusSchema.parse(JSON.parse(raw));
    expect(parsed.length).toBe(25);
    expect(new Set(parsed.map((item) => item.id)).size).toBe(parsed.length);
    expect(new Set(parsed.map((item) => item.cohort))).toEqual(
      new Set([
        "official-blog",
        "tag-prefix-monorepo",
        "non-github-moved-registry",
        "edge",
      ]),
    );
    const official = parsed.filter((item) => item.cohort === "official-blog");
    expect(official.length).toBeGreaterThanOrEqual(8);
    for (const item of official) {
      expect(item.expectOfficialDomains?.length).toBeGreaterThan(0);
    }
    const digestCase = parsed.find((item) => item.expectDigestOnly === true);
    expect(digestCase).toBeDefined();
    expect(digestCase?.currentVersion).toBe(digestCase?.targetVersion);
    expect(digestCase?.currentDigest).not.toBe(digestCase?.targetDigest);
  });
});

describe("gradeEntryDeterministic — notes and links", () => {
  test("passes a polished official-post card across all 6 checks", async () => {
    const goldenCase: GoldenEvalCase = {
      id: "official-bun",
      cohort: "official-blog",
      packageName: "bun",
      lookupName: "oven-sh/bun",
      datasource: "github-releases",
      currentVersion: "1.3.0",
      targetVersion: "1.3.2",
      updateType: "patch",
      filePath: "package.json",
      expectOfficialDomains: ["bun.com", "bun.sh"],
    };
    const grade = await gradeEntryDeterministic(makePolishedEntry(), {
      goldenCase,
      checkUrl: okUrlChecker,
    });
    expect(grade.overallPass).toBe(true);
    expect(grade.failedChecks).toEqual([]);
    expect(grade.checks.officialNotesPreferred).toMatchObject({
      applicable: true,
      pass: true,
    });
  });

  test("fails legacy generic fallback text and boilerplate headline", async () => {
    const genericFallback = makePolishedEntry(
      { packageName: "hono" },
      {
        headline: "Updates hono from 4.7.4 to 4.7.8 (patch)",
        summary:
          "Updates hono from 4.7.4 to 4.7.8 (patch). Upstream release notes or a commit comparison are unavailable for this range.",
      },
    );
    const g1 = await gradeEntryDeterministic(genericFallback, {
      checkUrl: okUrlChecker,
    });
    expect(g1.checks.hasUsefulNotes.pass).toBe(false);

    const collectedFallback = makePolishedEntry(
      { packageName: "hono" },
      {
        headline: "Hono 4.7.8 release summary",
        summary:
          "Collected github-releases notes across the version jump from 4.7.4 to 4.7.8.",
      },
    );
    const g2 = await gradeEntryDeterministic(collectedFallback, {
      checkUrl: okUrlChecker,
    });
    expect(g2.checks.hasUsefulNotes.pass).toBe(false);
  });

  test("fails raw GitHub PR-dump noise and Full Changelog lines", async () => {
    const prDump = makePolishedEntry(
      { packageName: "hono" },
      {
        headline: "Hono 4.7.8 router updates",
        summary:
          "Includes router fixes and header parsing updates for edge runtimes in 4.7.8.",
        categorizedHighlights: [
          {
            category: "fix",
            text: "fix(router): handle trailing slash by @yusukebe in https://github.com/honojs/hono/pull/4012",
          },
        ],
      },
    );
    const g1 = await gradeEntryDeterministic(prDump, {
      checkUrl: okUrlChecker,
    });
    expect(g1.checks.hasUsefulNotes.pass).toBe(false);
    expect(g1.checks.hasUsefulNotes.detail).toContain("PR-dump noise");

    const fullChangelog = makePolishedEntry(
      { packageName: "hono" },
      {
        headline: "Hono 4.7.8 router updates",
        summary:
          "Includes router fixes and header parsing updates.\nFull Changelog: https://github.com/honojs/hono/compare/v4.7.4...v4.7.8",
      },
    );
    const g2 = await gradeEntryDeterministic(fullChangelog, {
      checkUrl: okUrlChecker,
    });
    expect(g2.checks.hasUsefulNotes.pass).toBe(false);
  });

  test("fails generic 'Release notes 1', bare URL labels, and HTTP 404 links", async () => {
    const genericLabel = makePolishedEntry(
      { packageName: "hono" },
      {
        bestLinks: [
          {
            kind: "release",
            label: "Release notes 1",
            url: "https://github.com/honojs/hono/releases/tag/v4.7.8",
          },
        ],
      },
    );
    const g1 = await gradeEntryDeterministic(genericLabel, {
      checkUrl: okUrlChecker,
    });
    expect(g1.checks.linksVerified.pass).toBe(false);

    const bareUrlLabel = makePolishedEntry(
      { packageName: "hono" },
      {
        bestLinks: [
          {
            kind: "release",
            label: "https://github.com/honojs/hono/releases/tag/v4.7.8",
            url: "https://github.com/honojs/hono/releases/tag/v4.7.8",
          },
        ],
      },
    );
    const g2 = await gradeEntryDeterministic(bareUrlLabel, {
      checkUrl: okUrlChecker,
    });
    expect(g2.checks.linksVerified.pass).toBe(false);

    const brokenLink = makePolishedEntry(
      { packageName: "hono" },
      {
        bestLinks: [
          {
            kind: "release",
            label: "GitHub Release v4.7.8",
            url: "https://github.com/honojs/hono/releases/tag/v4.7.8",
          },
        ],
      },
    );
    const g3 = await gradeEntryDeterministic(brokenLink, {
      checkUrl: brokenUrlChecker,
    });
    expect(g3.checks.linksVerified.pass).toBe(false);
    expect(g3.checks.linksVerified.detail).toContain("Non-200");
  });
});

describe("gradeEntryDeterministic — accountability, official cohort & summary", () => {
  test("passes honest digest-only and verified-no-notes entries", async () => {
    const digestEntry: RenovateCandidateEnrichment = {
      packageName: "lscr.io/linuxserver/bazarr",
      state: "unavailable",
      checkedAt: NOW,
      reason: "digest-only",
      currentVersion: "1.5.1",
      targetVersion: "1.5.1",
      currentDigest: "sha256:1111",
      targetDigest: "sha256:2222",
      delta: makePolishedDelta({
        pinnedVersion: "1.5.1",
        targetVersion: "1.5.1",
        effectiveFromVersion: "1.5.1",
        versionsBehindCount: 0,
        headline: "Container base-image rebuild for bazarr 1.5.1",
        summary:
          "Same-version Docker digest update for linuxserver/bazarr 1.5.1; upstream application release notes are intentionally not reused.",
        highlights: [],
        categorizedHighlights: [],
        evidenceSource: "none",
        evidenceComplete: true,
        synthesisSucceeded: false,
        reason: "digest-only",
        bestLinks: [
          {
            kind: "repo",
            label: "linuxserver/docker-bazarr repository",
            url: "https://github.com/linuxserver/docker-bazarr",
          },
        ],
        attempts: [
          {
            source: "digest-check",
            outcome: "skipped",
            detail: "Same-version Docker digest rebuild",
            checkedAt: NOW,
          },
        ],
      }),
    };
    const digestGrade = await gradeEntryDeterministic(digestEntry, {
      checkUrl: okUrlChecker,
    });
    expect(digestGrade.overallPass).toBe(true);

    const noNotesEntry: RenovateCandidateEnrichment = {
      packageName: "@tsconfig/node22",
      state: "unavailable",
      checkedAt: NOW,
      reason: "verified-no-notes",
      currentVersion: "22.0.0",
      targetVersion: "22.0.2",
      delta: makePolishedDelta({
        pinnedVersion: "22.0.0",
        targetVersion: "22.0.2",
        effectiveFromVersion: "22.0.0",
        headline: "No upstream release notes published for @tsconfig/node22",
        summary:
          "Checked npm registry, tsconfig/bases GitHub Releases, CHANGELOG.md, and web search; upstream publishes no release notes for 22.0.2.",
        highlights: [],
        categorizedHighlights: [],
        evidenceSource: "none",
        evidenceComplete: true,
        synthesisSucceeded: false,
        reason: "verified-no-notes",
        bestLinks: [
          {
            kind: "repo",
            label: "tsconfig/bases repository",
            url: "https://github.com/tsconfig/bases",
          },
        ],
      }),
    };
    const noNotesGrade = await gradeEntryDeterministic(noNotesEntry, {
      checkUrl: okUrlChecker,
    });
    expect(noNotesGrade.overallPass).toBe(true);
  });

  test("fails unexplained partial, unexplained unavailable, wrong official domain, and bad provenance", async () => {
    const partial = makePolishedEntry(
      { packageName: "hono", state: "partial", reason: "synthesis-failed" },
      { synthesisSucceeded: false, reason: "synthesis-failed" },
    );
    const partialGrade = await gradeEntryDeterministic(partial, {
      checkUrl: okUrlChecker,
    });
    expect(partialGrade.checks.accounted.pass).toBe(false);
    expect(partialGrade.checks.targetVersionGrounded.pass).toBe(false);

    const unavail = makePolishedEntry(
      {
        packageName: "hono",
        state: "unavailable",
        reason: "no-github-releases",
      },
      { reason: "no-github-releases" },
    );
    const unavailGrade = await gradeEntryDeterministic(unavail, {
      checkUrl: okUrlChecker,
    });
    expect(unavailGrade.checks.accounted.pass).toBe(false);

    const wrongDomain = makePolishedEntry(
      { packageName: "bun" },
      {
        bestLinks: [
          {
            kind: "announcement",
            label: "GitHub Release bun-v1.3.2",
            url: "https://github.com/oven-sh/bun/releases/tag/bun-v1.3.2",
            primary: true,
          },
        ],
      },
    );
    const officialGrade = await gradeEntryDeterministic(wrongDomain, {
      checkUrl: okUrlChecker,
    });
    expect(officialGrade.checks.officialNotesPreferred).toMatchObject({
      applicable: true,
      pass: false,
    });

    const badDelta = makePolishedDelta({
      targetVersion: "1.3.1",
      evidenceComplete: false,
      synthesisSucceeded: false,
      attempts: [],
    });
    delete badDelta.reason;
    const badProv = await gradeEntryDeterministic(
      {
        packageName: "hono",
        state: "complete",
        currentVersion: "1.3.0",
        targetVersion: "1.3.2",
        delta: badDelta,
      },
      { checkUrl: okUrlChecker },
    );
    expect(badProv.checks.targetVersionGrounded.pass).toBe(false);
    expect(badProv.checks.honestProvenance.pass).toBe(false);
  });

  test("summarizes grades with accurate counts, rates, and official cohort denominator", async () => {
    const g1 = await gradeEntryDeterministic(makePolishedEntry(), {
      checkUrl: okUrlChecker,
    });
    const g2 = await gradeEntryDeterministic(
      makePolishedEntry({ packageName: "hono" }),
      { checkUrl: okUrlChecker },
    );
    const g3 = await gradeEntryDeterministic(
      makePolishedEntry(
        { packageName: "oxlint", state: "partial", reason: "truncated" },
        { evidenceComplete: false, reason: "truncated" },
      ),
      { checkUrl: okUrlChecker },
    );
    const summary = summarizeDeterministicGrades([g1, g2, g3]);
    expect(summary.total).toBe(3);
    expect(summary.overallPassed).toBe(2);
    expect(summary.overallPassRatePct).toBe(66.7);
    expect(summary.checks.officialNotesPreferred).toEqual({
      passed: 1,
      total: 1,
      passRatePct: 100,
    });
    expect(summary.byState).toEqual({ complete: 2, partial: 1 });
    expect(summary.byReason).toEqual({ "notes-found": 2, truncated: 1 });
    expect(summary.failingItems.map((item) => item.packageName)).toEqual([
      "oxlint",
    ]);
  });
});

describe("grade-quality", () => {
  test("renders drawer card faithfully and enforces mean and critical floor gates", async () => {
    const entry = makePolishedEntry();
    const card = formatRenderedDrawerCard(entry);
    expect(card).toContain("# bun");
    expect(card).toContain("Status badge: Complete · Official post");
    expect(card).toContain(
      "[PRIMARY] [announcement] Bun v1.3.2 blog post (https://bun.com/blog/bun-v1.3.2)",
    );
    expect(card).toContain("[Fix] Fixes TLS handshake regression");

    const goodScore: QualityJudgeScore = {
      readability: 5,
      usefulness: 4,
      grounding: 5,
      linkQuality: 5,
      defects: [],
      verdict: "pass",
    };
    const badFloorScore: QualityJudgeScore = {
      readability: 5,
      usefulness: 2,
      grounding: 5,
      linkQuality: 5,
      defects: ["Summary lacks actionable upgrade impact"],
      verdict: "fail",
    };
    const g1 = await gradeEntryQuality(entry, {
      judgeFn: () => Promise.resolve(goodScore),
    });
    const g2 = await gradeEntryQuality(
      makePolishedEntry({ packageName: "hono" }),
      { judgeFn: () => Promise.resolve(badFloorScore) },
    );
    expect(g1.failedCriticalFloor).toBe(false);
    expect(g2.failedCriticalFloor).toBe(true);
    expect(summarizeQualityGrades([g1]).passesGate).toBe(true);
    const combined = summarizeQualityGrades([g1, g2]);
    expect(combined.passesGate).toBe(false);
    expect(combined.criticalFloorFailures).toBe(1);
    expect(combined.lowestItems[0]?.packageName).toBe("hono");
  });
});
