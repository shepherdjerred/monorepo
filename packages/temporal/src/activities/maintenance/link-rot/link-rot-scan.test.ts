import { describe, expect, test } from "vitest";
import { reportSubject } from "#shared/reports/report-presentation.ts";
import { ReportEnvelopeV1Schema } from "#shared/reports/report.ts";
import { buildLinkRotExcerpt, parseLycheeReport } from "./link-rot-scan.ts";
import {
  buildLinkRotFailureReport,
  buildLinkRotReport,
  countCriticalReportFindings,
  type LinkRotScanResult,
} from "#shared/reports/link-rot-scan-report.ts";

// Mirrors real `lychee --format json` output (verified against lychee
// v0.24.2): counters plus per-source maps; `status.code` only present for
// HTTP-status failures, network errors carry text only.
const LYCHEE_FIXTURE = JSON.stringify({
  total: 120,
  unique: 118,
  successful: 115,
  unknown: 0,
  unsupported: 0,
  timeouts: 1,
  redirects: 0,
  remaps: 0,
  excludes: 2,
  errors: 2,
  cached: 0,
  success_map: {},
  error_map: {
    "packages/docs/wiki/src/content/docs/reference/homelab.md": [
      {
        url: "https://github.com/shepherdjerred/definitely-missing",
        status: { text: "Rejected status code: 404 Not Found", code: 404 },
        span: { line: 12, column: 1 },
        duration: { secs: 0, nanos: 5 },
      },
    ],
    "packages/docs/wiki/src/content/docs/index.md": [
      {
        url: "https://gone.example-registry.dev/pkg",
        status: {
          text: "Network error: Connection failed.",
          details: "Connection failed",
        },
        span: { line: 3, column: 1 },
        duration: { secs: 2, nanos: 0 },
      },
      {
        url: "error:",
        status: {
          text: "Error building URL for \"/docs/overview/\": Cannot resolve root-relative link '/docs/overview/'",
          details:
            "Cannot resolve root-relative link '/docs/overview/': To resolve root-relative links in local files, provide a root dir",
        },
        span: { line: 8, column: 1 },
      },
    ],
  },
  timeout_map: {
    "packages/monarch/README.md": [
      {
        url: "https://slow.example-vendor.dev/docs",
        status: { text: "Timeout" },
        span: { line: 40, column: 9 },
        duration: { secs: 20, nanos: 0 },
      },
    ],
  },
  suggestion_map: {},
  redirect_map: {},
  excluded_map: {},
  duration: { secs: 90, nanos: 0 },
  detailed_stats: false,
});

describe("parseLycheeReport", () => {
  test("flattens error_map and timeout_map into typed links", () => {
    const parsed = parseLycheeReport(LYCHEE_FIXTURE);
    expect(parsed.totalLinks).toBe(120);
    expect(parsed.successfulLinks).toBe(115);
    expect(parsed.excludedLinks).toBe(2);
    expect(parsed.ignoredRootRelativeLinks).toBe(1);
    expect(parsed.deadLinks).toEqual([
      {
        url: "https://github.com/shepherdjerred/definitely-missing",
        source: "packages/docs/wiki/src/content/docs/reference/homelab.md",
        status: "Rejected status code: 404 Not Found",
        statusCode: 404,
        line: 12,
      },
      {
        url: "https://gone.example-registry.dev/pkg",
        source: "packages/docs/wiki/src/content/docs/index.md",
        status: "Network error: Connection failed.",
        line: 3,
      },
    ]);
    expect(parsed.timedOutLinks).toEqual([
      {
        url: "https://slow.example-vendor.dev/docs",
        source: "packages/monarch/README.md",
        status: "Timeout",
        line: 40,
      },
    ]);
  });

  test("a clean scan parses to empty link lists", () => {
    const parsed = parseLycheeReport(
      JSON.stringify({
        total: 10,
        successful: 10,
        errors: 0,
        timeouts: 0,
        excludes: 0,
        error_map: {},
        timeout_map: {},
      }),
    );
    expect(parsed.deadLinks).toEqual([]);
    expect(parsed.ignoredRootRelativeLinks).toBe(0);
    expect(parsed.timedOutLinks).toEqual([]);
  });

  test("keeps root-relative diagnostics from unchecked sources actionable", () => {
    const source =
      "packages/dotfiles/dot_agents/skills/apple-hig-helper/markdown/action-sheets.md";
    const status =
      "Error building URL for \"/design/human-interface-guidelines/action-sheets\": Cannot resolve root-relative link '/design/human-interface-guidelines/action-sheets'";
    const parsed = parseLycheeReport(
      JSON.stringify({
        total: 1,
        successful: 0,
        errors: 1,
        timeouts: 0,
        excludes: 0,
        error_map: {
          [source]: [
            {
              url: "error:",
              status: { text: status },
            },
          ],
        },
        timeout_map: {},
      }),
    );

    expect(parsed.ignoredRootRelativeLinks).toBe(0);
    expect(parsed.deadLinks).toEqual([
      {
        url: "error:",
        source,
        status,
      },
    ]);
  });

  test.each([
    {
      site: "Storm",
      source: "packages/ts-mc-docs/src/content/docs/survival/transparency.md",
      rootRelativeLink: "/world_downloads/",
      missingUrl: "https://docs.ts-mc.net/missing/",
    },
    {
      site: "Glitter Boys",
      source:
        "packages/glitter-boys/src/content/docs/docs/crossplay/windows.md",
      rootRelativeLink: "/docs/crossplay/play-together/",
      missingUrl: "https://glitter-boys.com/missing/",
    },
  ])(
    "delegates $site root-relative links to its checked build but keeps HTTP failures",
    ({ source, rootRelativeLink, missingUrl }) => {
      const parsed = parseLycheeReport(
        JSON.stringify({
          total: 2,
          successful: 0,
          errors: 2,
          timeouts: 0,
          excludes: 0,
          error_map: {
            [source]: [
              {
                url: "error:",
                status: {
                  text: `Cannot resolve root-relative link '${rootRelativeLink}'`,
                },
              },
              {
                url: missingUrl,
                status: { text: "404 Not Found", code: 404 },
              },
            ],
          },
          timeout_map: {},
        }),
      );
      expect(parsed.ignoredRootRelativeLinks).toBe(1);
      expect(parsed.deadLinks).toHaveLength(1);
      expect(parsed.deadLinks[0]?.statusCode).toBe(404);
    },
  );

  test("rejects non-JSON output instead of returning empty", () => {
    expect(() => parseLycheeReport("lychee panicked")).toThrow();
  });

  test("rejects a report missing the error map", () => {
    expect(() =>
      parseLycheeReport(JSON.stringify({ total: 1, successful: 1 })),
    ).toThrow();
  });
});

function scanResult(
  parsed: ReturnType<typeof parseLycheeReport>,
): LinkRotScanResult {
  return {
    observedAt: "2026-08-23T12:00:00.000Z",
    repoSha: "d9ea9584e0123456789abcdef0123456789abcde",
    command: "lychee --config lychee.toml --format json --no-progress .",
    exitCode: parsed.deadLinks.length === 0 ? 0 : 2,
    ...parsed,
    excerpt: buildLinkRotExcerpt(parsed),
  };
}

describe("buildLinkRotReport", () => {
  test("a clean scan is a clear, complete report with zero findings", () => {
    const report = buildLinkRotReport(
      "2026-08-23T11:55:00.000Z",
      scanResult({
        totalLinks: 10,
        successfulLinks: 10,
        excludedLinks: 0,
        ignoredRootRelativeLinks: 0,
        deadLinks: [],
        timedOutLinks: [],
      }),
    );
    expect(report.verdict).toBe("clear");
    expect(report.execution).toBe("complete");
    expect(report.findings).toEqual([]);
    expect(report.actions).toEqual([]);
    expect(countCriticalReportFindings(report)).toBe(0);
  });

  test("dead links become warning findings; timeouts become info findings", () => {
    const report = buildLinkRotReport(
      "2026-08-23T11:55:00.000Z",
      scanResult(parseLycheeReport(LYCHEE_FIXTURE)),
    );
    expect(report.verdict).toBe("attention");
    expect(report.findings.map((finding) => finding.severity)).toEqual([
      "warning",
      "warning",
      "info",
    ]);
    expect(report.findings[0]?.section).toBe("Dead links");
    expect(report.findings[0]?.summary).toContain(
      "https://github.com/shepherdjerred/definitely-missing",
    );
    expect(report.findings[0]?.detail).toContain(
      "packages/docs/wiki/src/content/docs/reference/homelab.md:12",
    );
    expect(report.checks[0]?.summary).toContain(
      "1 site-root-relative link was delegated",
    );
    expect(report.findings[2]?.section).toBe("Timed-out links");
    expect(report.findings[2]?.detail).toContain(
      "Retry the link or investigate its reachability",
    );
    expect(report.findings[2]?.detail).not.toContain("Fix the link");
    for (const finding of report.findings) {
      expect(finding.evidenceReceiptIds).toEqual(["lychee-scan"]);
    }
    // Dead links are warnings by policy — the symmetric Alertmanager path
    // publishes a resolve, never a page, for this report.
    expect(countCriticalReportFindings(report)).toBe(0);
    expect(report.headline).toContain("2 dead and 1 timed-out");
    expect(report.actions).toEqual([
      "Fix or replace each confirmed dead link, or record a justified exclusion in .lycheeignore.",
      "Retry timed-out links or investigate their reachability before treating them as dead or adding an exclusion.",
    ]);
  });

  test("a timeout-only result recommends retrying rather than excluding", () => {
    const report = buildLinkRotReport(
      "2026-08-23T11:55:00.000Z",
      scanResult({
        totalLinks: 1,
        successfulLinks: 0,
        excludedLinks: 0,
        ignoredRootRelativeLinks: 0,
        deadLinks: [],
        timedOutLinks: [
          {
            url: "https://example.com/slow",
            source: "README.md",
            status: "Timeout",
          },
        ],
      }),
    );

    expect(report.actions).toEqual([
      "Retry timed-out links or investigate their reachability before treating them as dead or adding an exclusion.",
    ]);
  });
});

describe("buildLinkRotReport with remediation", () => {
  test("marks verdict changed and downgrades findings to info/observing when PR resolves all dead links", () => {
    const result = scanResult({
      totalLinks: 20,
      successfulLinks: 19,
      excludedLinks: 0,
      ignoredRootRelativeLinks: 0,
      deadLinks: [
        {
          url: "https://example.org/old",
          source: "README.md",
          status: "404 Not Found",
          statusCode: 404,
          line: 10,
        },
      ],
      timedOutLinks: [],
    });
    const report = buildLinkRotReport("2026-08-23T11:55:00.000Z", result, {
      outcome: "pr-created",
      prUrl: "https://github.com/shepherdjerred/monorepo/pull/501",
      branchName: "chore/link-rot-12345678",
      commitSha: "abcdef123456",
      autoMergeEnabled: true,
      changedFiles: ["README.md"],
      resolvedCount: 1,
      unresolvedCount: 0,
      summary: "lychee verified 1/1 dead links resolved (0 remaining).",
    });
    const envelope = ReportEnvelopeV1Schema.parse({
      ...report,
      schemaVersion: 1,
      reportRunId: "link-rot-scan:run-1",
      completedAt: "2026-08-23T12:05:00.000Z",
      provenance: {
        ...report.provenance,
        workflowId: "wf-1",
        runId: "run-1",
      },
    });
    expect(envelope.verdict).toBe("changed");
    expect(reportSubject(envelope)).toBe("Link check: Dead-link fix PR opened");
    expect(envelope.findings[0]).toMatchObject({
      severity: "info",
      state: "observing",
    });
    expect(envelope.evidence).toContainEqual(
      expect.objectContaining({
        id: "link-rot-remediation",
        url: "https://github.com/shepherdjerred/monorepo/pull/501",
      }),
    );
  });

  test("keeps verdict attention when remediation PR leaves unresolved dead links", () => {
    const report = buildLinkRotReport(
      "2026-08-23T11:55:00.000Z",
      scanResult(parseLycheeReport(LYCHEE_FIXTURE)),
      {
        outcome: "pr-created",
        prUrl: "https://github.com/shepherdjerred/monorepo/pull/502",
        branchName: "chore/link-rot-87654321",
        commitSha: "fedcba654321",
        autoMergeEnabled: false,
        changedFiles: [
          "packages/docs/wiki/src/content/docs/reference/homelab.md",
        ],
        resolvedCount: 1,
        unresolvedCount: 1,
        summary: "lychee verified 1/2 dead links resolved (1 remaining).",
      },
    );
    expect(report.verdict).toBe("attention");
    expect(report.findings.map((finding) => finding.severity)).toEqual([
      "info",
      "warning",
      "info",
    ]);

    // Multi-link single file where only the SECOND link was repaired: must downgrade ONLY link B
    const sameFileScan = scanResult({
      totalLinks: 5,
      successfulLinks: 3,
      excludedLinks: 0,
      ignoredRootRelativeLinks: 0,
      deadLinks: [
        {
          url: "https://example.org/broken-first",
          source: "docs/guide.md",
          status: "404 Not Found",
          statusCode: 404,
          line: 4,
        },
        {
          url: "https://example.org/repaired-second",
          source: "docs/guide.md",
          status: "404 Not Found",
          statusCode: 404,
          line: 18,
        },
      ],
      timedOutLinks: [],
    });
    const sameFileReport = buildLinkRotReport(
      "2026-08-23T11:55:00.000Z",
      sameFileScan,
      {
        outcome: "pr-created",
        prUrl: "https://github.com/shepherdjerred/monorepo/pull/503",
        branchName: "chore/link-rot-11223344",
        commitSha: "11223344",
        autoMergeEnabled: false,
        changedFiles: ["docs/guide.md"],
        resolvedCount: 1,
        unresolvedCount: 1,
        summary: "lychee verified 1/2 dead links resolved (1 remaining).",
        resolvedLinkKeys: [
          "docs/guide.md\u{0}https://example.org/repaired-second",
        ],
      },
    );
    expect(sameFileReport.findings[0]?.severity).toBe("warning");
    expect(sameFileReport.findings[1]).toMatchObject({
      severity: "info",
      state: "observing",
    });
  });
});

describe("buildLinkRotFailureReport", () => {
  test("a failed scan reports failed execution with the error excerpt", () => {
    const report = buildLinkRotFailureReport(
      "2026-08-23T11:55:00.000Z",
      "2026-08-23T12:00:00.000Z",
      new Error("lychee exited 1: invalid config"),
    );
    expect(report.execution).toBe("failed");
    expect(report.verdict).toBe("inconclusive");
    expect(report.checks[0]?.status).toBe("failed");
    expect(report.evidence[0]?.excerpt).toContain("invalid config");
  });
});
