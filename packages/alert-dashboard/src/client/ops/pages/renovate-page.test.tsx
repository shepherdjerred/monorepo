import type {
  RenovateCandidateEnrichment,
  RenovateFacet,
} from "@shepherdjerred/ops-model/facets.ts";
import { describe, expect, it, vi } from "vitest";

import { renovateViewQuery } from "#client/ops/ops-api.ts";
import { systemClock } from "#shared/time";
import { volumeRenovateFacet } from "#test-fixtures/renovate-volume";

import {
  candidateEvidenceBucket,
  classifyEnrichmentEntry,
  evidenceBadge,
  evidenceWhy,
} from "./renovate-evidence.ts";

vi.mock("#client/theme.ts", () => ({
  useResolvedTheme: () => "light",
}));

const { renderSeededFacetRoute, requireFixtureFacet } =
  await import("./facet-page-test-helpers.tsx");
const { RenovatePage } = await import("./renovate-page.tsx");

function renderPage(
  url: string,
  data: RenovateFacet | null,
  {
    grouped = false,
    stale = false,
  }: { readonly grouped?: boolean | "loading"; readonly stale?: boolean } = {},
): string {
  return renderSeededFacetRoute({
    key: "renovate",
    url,
    data,
    stale,
    children: <RenovatePage />,
    seed: (queryClient) => {
      if (grouped === "loading") return;
      queryClient.setQueryData(renovateViewQuery().queryKey, { grouped });
    },
  });
}

describe("Renovate dependency page with grouping off", () => {
  it("waits for the first successful scan without rendering a legacy snapshot table", () => {
    const empty = renderPage("/renovate", null);
    expect(empty).toContain("No dependency snapshot is stored yet.");

    const fixture = requireFixtureFacet("renovate");
    const beforeScan = renderPage("/renovate", {
      ...fixture,
      ranking: undefined,
      latestAttempt: fixture.ranking?.latestAttempt,
    });
    expect(beforeScan).toContain(
      "No successful dependency scan has been recorded yet.",
    );
    expect(beforeScan).toContain("Latest scan failed");
    expect(beforeScan).not.toContain("Previous dependency snapshot");
  });

  it("reports scan health, coverage summary, notes column, and evidence filter", () => {
    const html = renderPage("/renovate", requireFixtureFacet("renovate"));
    expect(html).toContain("<title>Renovate · Hub</title>");
    expect(html).toContain("Ranked dependency queue");
    expect(html).toContain("Latest scan failed");
    expect(html).toContain("The CLI lookup timed out.");
    expect(html).toContain("Last usable scan");
    expect(html).toContain("Partial lookup");
    expect(html).toContain(
      "Docker Hub rate limited a lookup for library/postgres.",
    );
    expect(html).toContain("Deprecated dependencies");
    expect(html).toContain("The Corretto rule owns this pin.");
    expect(html).toContain("PR #5165");
    expect(html).not.toContain("Pending approval");
    expect(html).not.toContain("Previous dependency snapshot");

    // Coverage summary in .eng-renovate-meta
    expect(html).toContain("Notes found (1)");
    expect(html).toContain("Verified no notes (2)");
    expect(html).toContain("Digest-only (1)");
    expect(html).toContain("Partial (1)");
    expect(html).toContain("Pending (1)");

    // Notes column header and chips
    expect(html).toContain(">Notes<");
    expect(html).toContain("Official post");
    expect(html).toContain("Breaking");
    expect(html).toContain("No notes");

    // Evidence filter and options
    expect(html).toContain("Evidence");
    expect(html).toContain("Pending / Needs attention");
  });

  it("shows one verified range while keeping newer and older targets in its details", () => {
    const fixture = requireFixtureFacet("renovate");
    const ranking = fixture.ranking;
    if (ranking === undefined) throw new Error("Missing ranking fixture");
    const manual = "This upgrade requires manual verification.";
    const data = {
      ...fixture,
      ranking: {
        ...ranking,
        snapshot: {
          ...ranking.snapshot,
          candidates: ranking.snapshot.candidates.map((candidate) =>
            candidate.id === "Hono"
              ? { ...candidate, blockers: [manual], manualBlockers: [manual] }
              : candidate,
          ),
        },
      },
    };
    const collapsed = renderPage("/renovate", data);
    expect(collapsed).toContain("6 tracked updates");
    expect(collapsed).toContain("4.12.18 → 4.13.0");
    expect(collapsed).toContain(">Manual<");
    expect(collapsed).not.toContain("4.12.18 → 5.0.0");
    expect(collapsed).not.toContain("4.12.18 → 4.12.19");

    const expanded = renderPage("/renovate?expand=Hono", data);
    expect(expanded).toContain("4.12.18 → 5.0.0");
    expect(expanded).toContain("4.12.18 → 4.12.19");
    expect(expanded.match(/Hono v4\.13 release post/gu)).toHaveLength(1);
  });

  it("renders editorial release-note evidence, hero links, callout, and provenance", () => {
    const html = renderPage(
      "/renovate?expand=Hono,Prisma,TypeScript%20ESLint,Vitest",
      requireFixtureFacet("renovate"),
    );
    // Hono polished card
    expect(html).toContain("4.12.18 → 4.13.0");
    expect(html).toContain("Deployed <code>4.12.15</code>");
    expect(html).toContain("Complete · Official post");
    expect(html).toContain('class="eng-delta-primary-link"');
    expect(html).toContain("Hono v4.13 release post");
    expect(html).toContain("GitHub release v4.13.0");
    expect(html).toContain("Compare v4.12.18…v4.13.0");
    expect(html).toContain("npm package");
    expect(html).toContain(
      "Streaming disconnect propagation and stricter abort-signal contracts.",
    );
    expect(html).toContain(
      "Custom streaming adapters must pass an abort signal.",
    );
    expect(html).toContain("Migration notes");
    expect(html).toContain(
      "Pass request.signal into custom stream() callbacks before upgrading.",
    );
    expect(html).toContain(
      'class="eng-delta-callout eng-delta-callout-breaking"',
    );
    expect(html).toContain('data-cat="feature"');
    expect(html).toContain('data-cat="perf"');
    expect(html).toContain("Check golink’s request cancellation tests.");
    expect(html).toContain("Monorepo impact");
    expect(html).toContain(
      "Verified upstream release notes covering target version.",
    );
    expect(html).toContain("Last checked");
    expect(html).toContain("Sources tried (2)");
    expect(html).toContain("official-announcement");

    // Prisma partial (synthesis-failed) + verified-no-notes
    expect(html).toContain("Partial · summary fallback");
    expect(html).toContain(
      "Upstream notes were fetched, but LLM synthesis failed; showing deterministic fallback.",
    );
    expect(html).toContain("Verified: no notes");
    expect(html).toContain(
      "Checked deterministic sources and web search; upstream publishes no release notes for this version.",
    );
    expect(html).toContain("prisma/prisma repository");

    // TypeScript ESLint digest-only
    expect(html).toContain("Digest-only");
    expect(html).toContain(
      "Same-version digest rebuild; upstream release notes are intentionally not reused.",
    );

    // Vitest pending
    expect(html).toContain("Summary pending");
    expect(html).not.toContain("No breaking changes");
  });

  it("stays backwards-compatible with legacy enrichment entries", () => {
    const fixture = requireFixtureFacet("renovate");
    const legacyEnrichment: NonNullable<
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
            generatedAt: "2026-11-26T11:00:00Z",
            runningVersion: "4.12.15",
            pinnedVersion: "4.12.18",
            targetVersion: "4.13.0",
            effectiveFromVersion: "4.12.18",
            versionsBehindCount: 2,
            summary: "Legacy summary text.",
            impactLevel: "low",
            breakingChanges: [],
            highlights: ["Legacy bullet highlight."],
            repoRelevance: "Check golink tests.",
            evidenceSource: "github-releases",
            compareUrl:
              "https://github.com/honojs/hono/compare/v4.12.18...v4.13.0",
            releaseUrls: [
              "https://github.com/honojs/hono/releases/tag/v4.13.0",
            ],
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

    const html = renderPage("/renovate?expand=Hono,Prisma,Vitest", {
      ...fixture,
      enrichmentByCandidate: legacyEnrichment,
    });
    expect(html).toContain("Summarized");
    expect(html).toContain(
      "Showing a saved summary. Release-note coverage is unverified.",
    );
    expect(html).not.toContain("Complete · GitHub Releases");
    expect(html).not.toContain("Verified upstream release notes");
    expect(html).toContain("Partial (2)");
    expect(html).toContain("Compare changes");
    expect(html).toContain("Release notes 1");
    expect(html).toContain("Legacy bullet highlight.");
    expect(html).toContain("Partial release evidence");
    expect(html).toContain("Release evidence unavailable");
    expect(html).toContain("Summary pending");
  });
});

describe("renovate evidence classification and badges", () => {
  it.each(["github-compare", "github-tags"] as const)(
    "describes %s evidence as a commit summary",
    (evidenceSource) => {
      const entry =
        requireFixtureFacet("renovate").enrichmentByCandidate?.["Hono"]?.[0];
      if (entry?.delta === undefined) throw new Error("Missing Hono fixture");

      expect(
        evidenceWhy({ ...entry, delta: { ...entry.delta, evidenceSource } }),
      ).toBe("Summarized upstream commits in the version range.");
    },
  );

  it("classifies entries and rolls up candidate buckets accurately", () => {
    const complete =
      requireFixtureFacet("renovate").enrichmentByCandidate?.["Hono"]?.[0];
    if (complete?.delta === undefined) throw new Error("Missing Hono fixture");
    const incomplete = {
      ...complete,
      delta: { ...complete.delta, evidenceComplete: false },
    };
    const digestOnly: RenovateCandidateEnrichment = {
      packageName: "postgres",
      state: "unavailable",
      reason: "digest-only",
    };
    const verifiedNone: RenovateCandidateEnrichment = {
      packageName: "tiny-pkg",
      state: "unavailable",
      reason: "verified-no-notes",
    };
    const fetchFailed: RenovateCandidateEnrichment = {
      packageName: "flaky",
      state: "unavailable",
      reason: "fetch-failed",
    };
    const deferred: RenovateCandidateEnrichment = {
      packageName: "queued",
      state: "unavailable",
      reason: "research-deferred",
    };
    const truncated: RenovateCandidateEnrichment = {
      packageName: "huge",
      state: "partial",
      reason: "truncated",
    };
    const unexplained: RenovateCandidateEnrichment = {
      packageName: "mystery",
      state: "unavailable",
    };

    expect(classifyEnrichmentEntry(complete)).toBe("complete");
    expect(classifyEnrichmentEntry(incomplete)).toBe("partial");
    expect(
      classifyEnrichmentEntry({ packageName: "hono", state: "complete" }),
    ).toBe("partial");
    expect(classifyEnrichmentEntry(digestOnly)).toBe("digest-only");
    expect(classifyEnrichmentEntry(verifiedNone)).toBe("verified-none");
    expect(classifyEnrichmentEntry(fetchFailed)).toBe("pending");
    expect(classifyEnrichmentEntry(deferred)).toBe("pending");
    expect(classifyEnrichmentEntry(truncated)).toBe("partial");
    expect(classifyEnrichmentEntry(unexplained)).toBe("unexplained");

    expect(candidateEvidenceBucket(undefined)).toBe("pending");
    expect(candidateEvidenceBucket([complete])).toBe("complete");
    expect(candidateEvidenceBucket([complete, verifiedNone])).toBe("complete");
    expect(candidateEvidenceBucket([digestOnly])).toBe("digest-only");
    expect(candidateEvidenceBucket([verifiedNone])).toBe("verified-none");
    expect(candidateEvidenceBucket([truncated, verifiedNone])).toBe("partial");
    expect(candidateEvidenceBucket([complete, fetchFailed])).toBe("partial");
    expect(candidateEvidenceBucket([fetchFailed])).toBe("pending");
    expect(candidateEvidenceBucket([unexplained])).toBe("pending");

    expect(evidenceBadge(truncated)).toEqual({
      label: "Partial · truncated",
      tone: "warning",
    });
    expect(evidenceBadge(fetchFailed)).toEqual({
      label: "Fetch failed · retrying",
      tone: "warning",
    });
    expect(evidenceBadge(deferred)).toEqual({
      label: "Research queued",
      tone: "neutral",
    });
    expect(evidenceWhy(fetchFailed)).toContain("scheduled for automatic retry");
  });
});

function renderGrouped(
  data: RenovateFacet | null,
  { url = "/renovate", stale = false } = {},
): string {
  return renderPage(url, data, { grouped: true, stale });
}

const volume = volumeRenovateFacet(
  requireFixtureFacet("renovate"),
  systemClock.now().epochMilliseconds,
);

function withScan(
  edit: Partial<NonNullable<RenovateFacet["ranking"]>["snapshot"]>,
): RenovateFacet {
  const { ranking } = volume;
  if (ranking === undefined) throw new Error("Missing ranking");
  return {
    ...volume,
    ranking: { ...ranking, snapshot: { ...ranking.snapshot, ...edit } },
  };
}

describe("Grouped Renovate queue", () => {
  const fixture = requireFixtureFacet("renovate");

  it("lists the first groups of a full-size scan, closed", () => {
    const html = renderGrouped(volume);
    expect(html).toContain("Grouped Renovate update queue");
    expect(html).toContain("Forum security announcement");
    expect(html).toContain("Read only");
    expect(html).toContain("Expand all");
    expect(html.match(/Expand details for /gu)).toHaveLength(25);
    expect(html).not.toContain("Included items");
    // What the old view showed around its table is still here.
    expect(html).toContain("Last usable scan");
    expect(html).toContain("Excluded and deprecated dependencies");
    expect(html).toContain("Backlog &amp; velocity");
  });

  it("opens the group and update a link names, past the row and item caps", () => {
    const last = renderGrouped(volume, { url: "/renovate?expand=library-269" });
    expect(last).toContain("library-269 assessment");
    const sixth = renderGrouped(volume, {
      url: "/renovate?expand=%40telemetry%2Fweb",
    });
    expect(sixth).toContain("@telemetry/web assessment");
    expect(sixth).toContain("Show fewer");
  });

  it("shows neither view until the flag's answer arrives", () => {
    const html = renderPage("/renovate", volume, { grouped: "loading" });
    expect(html).toContain("Loading dependency updates…");
    expect(html).not.toContain("Grouped Renovate update queue");
    expect(html).not.toContain("Ranked dependency queue");
  });

  it("counts a group in every tab that holds one of its updates", () => {
    const names = new Set([
      "schema-kit",
      "session-store",
      "waited-out",
      "@forms/core",
      "@forms/node",
      "@stories/react",
    ]);
    const candidates = volume.ranking?.snapshot.candidates ?? [];
    const html = renderGrouped(
      withScan({
        candidates: candidates.filter(({ name }) => names.has(name)),
      }),
    );
    const counts = [
      ...html.matchAll(/(All|Action|Ready|Baking)<span[^>]*>(\d+)</gu),
    ].map(([, label, count]) => `${label ?? ""} ${count ?? ""}`);
    // `@forms/*` has a closed PR (Action) and an open one (Ready).
    expect(counts).toEqual(["All 5", "Action 2", "Ready 2", "Baking 2"]);
    expect(html).toContain("can appear in more than one tab");
  });

  it("marks a vulnerability fix that is still baking, without a command", () => {
    const html = renderGrouped(volume, {
      url: "/renovate?expand=session-store",
    });
    const row = /<tr[^>]*data-key[^>]*>.*?<\/tr>/u.exec(html)?.[0] ?? "";
    expect(row).toContain("session-store");
    expect(row).toContain("Vulnerability fix");
    expect(row).toContain("Baking");
    expect(row).toMatch(/\b(?:9|10)d left/u);
    expect(html).not.toContain("tracker issue create");
    // The lone update's assessment does not repeat the summary.
    expect(html.match(/GHSA-aaaa-bbbb-cccc/gu)).toHaveLength(1);
    expect(html).toContain("No verified upgrade yet");
  });

  it("links open and closed pull requests by what became of them", () => {
    const html = renderGrouped(volume, {
      url: "/renovate?expand=%40forms%2Fcore",
    });
    for (const number of ["5170", "5171", "5160"]) {
      expect(html).toContain(
        `href="https://github.com/shepherdjerred/monorepo/pull/${number}"`,
      );
    }
    expect(html).toContain("PR #5160 closed");
    expect(html).toContain("PR #5170 open");
    expect(html).toContain("+2 open");
    expect(html).not.toContain("toolkit pr health 5160");
    expect(html).not.toContain("Open PR");
  });

  it("credits a bundle, not each package in it, with an advisory fix", () => {
    const candidates = volume.ranking?.snapshot.candidates ?? [];
    const html = renderGrouped(
      withScan({
        candidates: candidates.map((update) =>
          update.name === "json tools"
            ? {
                ...update,
                rationale: "Fixes known advisories GO-2026-4321. Routine.",
              }
            : update,
        ),
      }),
      { url: "/renovate?expand=json%20tools" },
    );
    expect(
      html
        .match(/<li>[^<]*fixes GO-2026-4321<\/li>/gu)
        ?.map((note) => note.replaceAll(/<\/?li>/gu, "")),
    ).toEqual(["The bundle of 3 packages with json-core fixes GO-2026-4321"]);
    const [, assessment = ""] = html.split(
      'aria-label="json-binding assessment"',
    );
    expect(assessment).toContain("Assessed as a bundle of 3 packages");
    expect(assessment).not.toContain("Vulnerability fix");
  });

  it("marks a ready update whose newer version has the fix", () => {
    const candidates = volume.ranking?.snapshot.candidates ?? [];
    const html = renderGrouped(
      withScan({
        candidates: candidates
          .filter(
            ({ name }) => name === "app-router v9" || name === "schema-kit",
          )
          .map((update) => ({
            ...update,
            rationale:
              update.name === "schema-kit"
                ? update.rationale
                : "Fixes known advisories GO-2026-4321.",
            targets: update.targets.map((target) => ({
              ...target,
              packageName: "schema-kit",
              currentVersion: "4.1.0",
              currentValue: "4.1.0",
              sourceUrl: "https://github.com/example/schema-kit",
            })),
          })),
      }),
      { url: "/renovate?expand=schema-kit" },
    );
    const row = /<tr[^>]*data-key[^>]*>.*?<\/tr>/u.exec(html)?.[0] ?? "";
    expect(row).toContain("Ready");
    expect(row).toContain("Vulnerability fix in 9.0.0");
    expect(html).toContain("<li>schema-kit at 9.0.0 fixes GO-2026-4321</li>");
  });

  it("still says Manual beside the status of a pull request", () => {
    const { ranking } = volume;
    const update = ranking?.snapshot.candidates.find(
      ({ name }) => name === "@telemetry/core",
    );
    if (ranking === undefined || update === undefined) {
      throw new Error("Missing update");
    }
    const data = {
      ...volume,
      ranking: {
        snapshot: { ...ranking.snapshot, candidates: [update] },
        dispositions: {
          [update.id]: {
            status: "published" as const,
            reason: "Renovate opened a pull request.",
            prUrl: "https://github.com/shepherdjerred/monorepo/pull/5180",
            updatedAt: ranking.snapshot.scannedAt,
          },
        },
      },
    };
    const html = renderGrouped(data, {
      url: "/renovate?expand=%40telemetry%2Fcore",
    });
    expect(html).toContain("PR #5180 open");
    expect(html).toContain(">Manual<");
  });

  it("says updates are unknown, not absent, when there is no usable data", () => {
    const missing = renderGrouped(null);
    const unscanned = renderGrouped({
      ...fixture,
      ranking: undefined,
      latestAttempt: fixture.ranking?.latestAttempt,
    });
    expect(missing).toContain("Pending updates are unknown.");
    expect(missing).toContain("Retry");
    expect(unscanned).toContain("Latest scan failed");
    expect(unscanned).toContain("Pending updates are unknown");
    for (const html of [missing, unscanned]) {
      expect(html).toContain('data-kind="error"');
      expect(html).not.toContain("No dependency updates");
    }
  });

  it("says when a scan found nothing, and when it could not check everything", () => {
    const none = renderGrouped(withScan({ candidates: [] }));
    expect(none).toContain("No dependency updates.");
    expect(none).toContain('data-kind="empty"');
    expect(none).not.toContain("unknown");
    expect(
      renderGrouped(withScan({ candidates: [], coverage: "partial" })),
    ).toContain("could not look up every dependency");
  });

  it("marks an old scan and an old snapshot as stale", () => {
    const fresh = renderGrouped(volume);
    expect(fresh).not.toContain("Stale scan");
    expect(fresh).not.toContain("has not received new dependency data");
    expect(
      renderGrouped(withScan({ scannedAt: "2026-01-01T00:00:00Z" })),
    ).toContain("Stale scan. Renovate opens no new pull requests");
    expect(renderGrouped(volume, { stale: true })).toContain(
      "Hub has not received new dependency data recently",
    );
  });
});
