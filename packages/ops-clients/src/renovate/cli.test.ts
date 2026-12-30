import { describe, expect, test } from "vitest";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { cli } from "./cli.ts";

const SAMPLE_ENVELOPE = {
  key: "renovate" as const,
  generatedAt: "2026-12-30T19:00:00.000Z",
  receivedAt: "2026-12-30T19:00:05.000Z",
  stale: false,
  data: {
    issueNumber: 42,
    issueUrl: "https://github.com/shepherdjerred/monorepo/issues/42",
    truncated: false,
    lookupWarnings: ["registry timeout for foo"],
    deprecations: [
      {
        current: "old-pkg",
        replacement: "new-pkg",
      },
    ],
    counts: {
      "awaiting-approval": 2,
      "pending-checks": 1,
      "rate-limited": 1,
      "awaiting-schedule": 1,
      errored: 1,
      "edited-blocked": 1,
      ignored: 0,
    },
    openPrCount: 2,
    prConcurrentLimit: 3,
    merged7dCount: 5,
    merged30dCount: 18,
    medianMergeHours: 4.5,
    llmEnrichedCount: 1,
    llmBreakingCount: 1,
    ecosystemCounts: { npm: 4, docker: 2 },
    updateTypeCounts: { major: 1, minor: 3, patch: 2 },
    items: [
      {
        id: "item-1",
        branch: "renovate/typescript-6.x",
        title: "chore(deps): update dependency typescript to v6.1.0",
        packageName: "typescript",
        ecosystem: "npm",
        updateType: "minor",
        state: "pending-checks",
        checked: false,
        prNumber: 7801,
        prUrl: "https://github.com/shepherdjerred/monorepo/pull/7801",
        checks: "passing",
        exactHeadApproved: true,
        mergeable: "MERGEABLE",
        pinnedVersion: "6.0.3",
        targetVersion: "6.1.0",
        consumers: ["packages/toolkit", "packages/ops-clients"],
        delta: {
          cacheKey: "ts-6.1.0",
          generatedAt: "2026-12-30T18:50:00.000Z",
          runningVersion: "6.0.3",
          pinnedVersion: "6.0.3",
          targetVersion: "6.1.0",
          effectiveFromVersion: "6.0.3",
          versionsBehindCount: 1,
          headline: "Faster type checking and isolated declarations polish",
          summary: "Minor release with type inference improvements.",
          impactLevel: "low",
          breakingChanges: [],
          migrationNotes: ["Re-run turbo typecheck after bumping."],
          highlights: ["Faster incremental builds"],
          repoRelevance: "Used across all TypeScript workspaces.",
          evidenceSource: "github-releases",
          compareUrl:
            "https://github.com/microsoft/TypeScript/compare/v6.0.3...v6.1.0",
          releaseUrls: [],
        },
      },
      {
        id: "item-2",
        branch: "renovate/major-zod-5.x",
        title: "chore(deps): update dependency zod to v5",
        packageName: "zod",
        ecosystem: "npm",
        updateType: "major",
        state: "awaiting-approval",
        checked: false,
        pinnedVersion: "4.4.3",
        targetVersion: "5.0.0",
        consumers: ["packages/ops-model"],
        delta: {
          cacheKey: "zod-5.0.0",
          generatedAt: "2026-12-30T18:55:00.000Z",
          runningVersion: "4.4.3",
          pinnedVersion: "4.4.3",
          targetVersion: "5.0.0",
          effectiveFromVersion: "4.4.3",
          versionsBehindCount: 2,
          summary: "Major version with schema API removals.",
          impactLevel: "breaking",
          breakingChanges: ["Removed legacy .merge() helper"],
          highlights: ["Smaller bundle"],
          repoRelevance: "Core validation library.",
          evidenceSource: "github-releases",
          releaseUrls: [],
        },
      },
      {
        id: "item-3",
        branch: "renovate/caddy-2.x",
        title: "chore(deps): update caddy docker tag to v2.12.0",
        packageName: "caddy",
        ecosystem: "docker",
        updateType: "minor",
        state: "rate-limited",
        checked: false,
        pinnedVersion: "2.11.4",
        targetVersion: "2.12.0",
        consumers: [],
      },
      {
        id: "item-4",
        branch: "renovate/postgres-17.x",
        title: "chore(deps): update postgres docker tag to v17.4",
        packageName: "postgres",
        ecosystem: "docker",
        updateType: "patch",
        state: "errored",
        checked: false,
        prNumber: 7802,
        checks: "failing",
        pinnedVersion: "17.3",
        targetVersion: "17.4",
        consumers: [],
      },
      {
        id: "item-5",
        branch: "renovate/hono-4.x",
        title: "chore(deps): update dependency hono to v4.8.0",
        packageName: "hono",
        ecosystem: "npm",
        updateType: "minor",
        state: "edited-blocked",
        checked: false,
        consumers: [],
      },
    ],
    recentMerged: [],
  },
};

function mockFetch(
  payload: unknown = SAMPLE_ENVELOPE,
  status = 200,
): { fetch: Fetch; urls: string[] } {
  const urls: string[] = [];
  const fetchImpl: Fetch = (input) => {
    urls.push(typeof input === "string" ? input : input.toString());
    return Promise.resolve(Response.json(payload, { status }));
  };
  return { fetch: fetchImpl, urls };
}

async function runCli(
  subcommand: string | undefined,
  args: string[],
  payload: unknown = SAMPLE_ENVELOPE,
  status = 200,
): Promise<{ lines: string[]; urls: string[] }> {
  const lines: string[] = [];
  const mock = mockFetch(payload, status);
  await cli(subcommand, args, {
    fetch: mock.fetch,
    write: (line) => {
      lines.push(line);
    },
  });
  return { lines, urls: mock.urls };
}

describe("toolkit renovate cli", () => {
  test("prints usage for help flags and missing subcommand", async () => {
    for (const sub of [undefined, "", "--help", "-h", "help"]) {
      const { lines, urls } = await runCli(sub, []);
      expect(urls).toEqual([]);
      expect(lines.join("\n")).toContain("toolkit renovate status");
      expect(lines.join("\n")).toContain("toolkit renovate list");
      expect(lines.join("\n")).toContain("toolkit renovate show");
    }
    const subHelp = await runCli("status", ["--help"]);
    expect(subHelp.urls).toEqual([]);
    expect(subHelp.lines.join("\n")).toContain("OPS_DASHBOARD_URL");
  });

  test("status prints summary counts, freshness, and warnings", async () => {
    const { lines, urls } = await runCli("status", [
      "--url",
      "https://hub.example.test",
    ]);
    expect(urls).toEqual([
      "https://hub.example.test/api/v1/ops/facets/renovate",
    ]);
    const out = lines.join("\n");
    expect(out).toContain("Renovate Status (5 tracked items)");
    expect(out).toContain("Open PRs: 2 / 3 concurrent limit");
    expect(out).toContain("awaiting-approval=2");
    expect(out).toContain("pending-checks=1");
    expect(out).toContain("rate-limited=1");
    expect(out).toContain("awaiting-schedule=1");
    expect(out).toContain("errored=1  rebase-needed=1");
    expect(out).toContain("stale=false");
    expect(out).toContain("deprecations=1");
    expect(out).toContain("lookupWarnings=1");
  });

  test("status supports --json and handles null facet data", async () => {
    const jsonRes = await runCli("status", ["--json"]);
    const parsed: unknown = JSON.parse(jsonRes.lines.join("\n"));
    expect(parsed).toMatchObject({ key: "renovate", stale: false });

    const unavailable = await runCli("status", [], {
      key: "renovate",
      generatedAt: null,
      receivedAt: null,
      stale: true,
      data: null,
    });
    expect(unavailable.lines.join("\n")).toContain(
      "Renovate Status: unavailable",
    );
    expect(unavailable.lines.join("\n")).toContain("stale=true");
  });

  test("list filters by --state aliases and supports --json", async () => {
    const all = await runCli("list", []);
    expect(all.lines).toHaveLength(5);

    const open = await runCli("list", ["--state", "open"]);
    expect(open.lines).toHaveLength(2);
    expect(open.lines[0]).toContain("#7801");
    expect(open.lines[1]).toContain("#7802");

    const pending = await runCli("list", ["--state", "pending"]);
    expect(pending.lines).toHaveLength(2);
    expect(pending.lines.join("\n")).toContain("typescript");
    expect(pending.lines.join("\n")).toContain("zod");

    const rateLimited = await runCli("list", ["--state", "rate-limited"]);
    expect(rateLimited.lines).toHaveLength(1);
    expect(rateLimited.lines[0]).toContain("caddy");

    const errored = await runCli("list", ["--state", "error"]);
    expect(errored.lines).toHaveLength(2);
    expect(errored.lines.join("\n")).toContain("postgres");
    expect(errored.lines.join("\n")).toContain("hono");

    const empty = await runCli("list", ["--state", "ignored"]);
    expect(empty.lines).toEqual(["No Renovate items matched."]);

    const jsonRes = await runCli("list", ["--state", "rate-limited", "--json"]);
    const parsed: unknown = JSON.parse(jsonRes.lines.join("\n"));
    expect(parsed).toHaveLength(1);
  });

  test("show resolves by PR number, branch name, short branch, and renders delta", async () => {
    const byPr = await runCli("show", ["#7801"]);
    const out = byPr.lines.join("\n");
    expect(out).toContain(
      "chore(deps): update dependency typescript to v6.1.0 (PR #7801)",
    );
    expect(out).toContain("Branch: renovate/typescript-6.x");
    expect(out).toContain("pinned=6.0.3  target=6.1.0");
    expect(out).toContain(
      "checks=passing  mergeable=MERGEABLE  exactHeadApproved=true",
    );
    expect(out).toContain("Consumers: packages/toolkit, packages/ops-clients");
    expect(out).toContain("Headline: Faster type checking");

    const byNumericPr = await runCli("show", ["7801", "--json"]);
    expect(JSON.parse(byNumericPr.lines.join("\n"))).toMatchObject({
      branch: "renovate/typescript-6.x",
      prNumber: 7801,
    });

    const byShortBranch = await runCli("show", ["major-zod-5.x"]);
    expect(byShortBranch.lines.join("\n")).toContain("Breaking Changes:");
    expect(byShortBranch.lines.join("\n")).toContain(
      "Removed legacy .merge() helper",
    );
  });

  test("rejects invalid subcommands, flags, missing items, and HTTP errors", async () => {
    await expect(runCli("bogus", [])).rejects.toThrow(
      "Unknown renovate subcommand: bogus",
    );
    await expect(runCli("list", ["--state", "bogus"])).rejects.toThrow(
      'Invalid --state "bogus"',
    );
    await expect(runCli("show", [])).rejects.toThrow(
      "Usage: toolkit renovate show",
    );
    await expect(runCli("show", ["does-not-exist"])).rejects.toThrow(
      'Renovate item not found: "does-not-exist".',
    );
    await expect(runCli("status", [], { error: "down" }, 503)).rejects.toThrow(
      "hub-renovate: HTTP 503",
    );
  });
});
