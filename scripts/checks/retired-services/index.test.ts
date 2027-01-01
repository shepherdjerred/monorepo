import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { retiredServicesInternal } from "./index.ts";

const {
  checkRetiredServices,
  evaluateRetiredServices,
  formatReport,
  parseAllowlist,
  RETIRED_SERVICE_RULES,
  runCli,
} = retiredServicesInternal;

type AllowlistGroup = Parameters<
  typeof evaluateRetiredServices
>[0]["allowlist"][number];

function makeAllowlist(
  overrides: Partial<AllowlistGroup> & Pick<AllowlistGroup, "rule">,
): AllowlistGroup {
  return {
    category: "g41-live-contract",
    reason: "G41 live contract retained during cutover.",
    removalCondition: "Remove after cutover completes.",
    ...overrides,
  };
}

describe("evaluateRetiredServices", () => {
  test.each([
    [
      "bugsink.sjer.red",
      "bugsink",
      "const url = 'https://bugsink.sjer.red/1';",
      "packages/errors",
    ],
    [
      "BUGSINK_DSN",
      "bugsink",
      "const dsn = process.env.BUGSINK_DSN;",
      "ERRORS_DSN",
    ],
    [
      "collectOpsBugsink",
      "bugsink",
      "export async function collectOpsBugsink() {}",
      "Bugsink",
    ],
    [
      "linear.app",
      "linear",
      "const url = 'https://linear.app/shepherd/issue/SJ-1';",
      "packages/tracker",
    ],
    [
      "LINEAR_API_KEY",
      "linear",
      "const token = process.env.LINEAR_API_KEY;",
      "packages/tracker",
    ],
    [
      "@linear/sdk",
      "linear",
      "import { LinearClient } from '@linear/sdk';",
      "packages/tracker",
    ],
    [
      "posthog",
      "posthog",
      "import posthog from 'posthog-js';",
      "packages/analytics",
    ],
    [
      "j.sjer.red",
      "posthog",
      "const host = 'https://j.sjer.red/e/';",
      "packages/analytics",
    ],
    [
      "pagerduty",
      "pagerduty",
      "const endpoint = 'https://events.pagerduty.com/v2/enqueue';",
      "packages/incidents",
    ],
    [
      "sentry.io",
      "sentry",
      "const dsn = 'https://abc@o1.ingest.sentry.io/123';",
      "packages/errors",
    ],
    [
      "SENTRY_DSN",
      "sentry",
      "const dsn = process.env.SENTRY_DSN;",
      "ERRORS_DSN",
    ],
    [
      "chartmuseum",
      "chartmuseum",
      "const target = 'chartmuseum';",
      "packages/charts",
    ],
    [
      "monarch-exports",
      "monarch",
      "const source = 's3://monarch-exports/latest.json';",
      "packages/finance",
    ],
  ])(
    "fails on new unallowlisted %s reference with actionable guidance",
    (_label, expectedRule, text, expectedHint) => {
      const report = evaluateRetiredServices({
        files: [{ path: "packages/new-service/src/index.ts", text }],
        allowlist: [],
      });
      expect(report.ok).toBe(false);
      expect(report.violations).toHaveLength(1);
      expect(report.violations[0]?.rule).toBe(expectedRule);
      expect(report.violations[0]?.path).toBe(
        "packages/new-service/src/index.ts",
      );
      expect(report.violations[0]?.message).toContain(expectedHint);
      expect(report.violations[0]?.message).toContain(
        "config/retired-services.json",
      );
    },
  );

  test("does not flag active @sentry/* client SDK imports or clean first-party services", () => {
    const report = evaluateRetiredServices({
      files: [
        {
          path: "packages/tracker/src/errors.ts",
          text: [
            'import * as Sentry from "@sentry/node";',
            'const dsn = process.env.ERRORS_DSN ?? "https://logging.sjer.red/1";',
            'const analytics = "https://t.sjer.red/t.js";',
          ].join("\n"),
        },
      ],
      allowlist: [],
    });
    expect(report.ok).toBe(true);
    expect(report.violations).toHaveLength(0);
    expect(report.staleAllowlist).toHaveLength(0);
  });

  test("passes when G41 live-contract paths and patterns are explicitly allowlisted", () => {
    const report = evaluateRetiredServices({
      files: [
        {
          path: "packages/temporal/src/activities/ops/bugsink.ts",
          text: "export function collectOpsBugsink() { return 'bugsink.sjer.red'; }",
        },
        {
          path: "packages/delivery/prisma/migrations/20261022000000_model_v2/migration.sql",
          text: "CHECK (target IN ('chartmuseum', 'oci'))",
        },
      ],
      allowlist: [
        makeAllowlist({
          rule: "bugsink",
          paths: ["packages/temporal/src/activities/ops/bugsink.ts"],
        }),
        makeAllowlist({
          rule: "chartmuseum",
          patterns: ["packages/delivery/prisma/migrations/**"],
        }),
      ],
    });
    expect(report.ok).toBe(true);
    expect(report.allowlistedCount).toBe(2);
    expect(report.violations).toHaveLength(0);
    expect(report.staleAllowlist).toHaveLength(0);
  });
});

describe("retired-services allowlist and formatting", () => {
  test("flags stale exact paths and stale patterns so the allowlist only shrinks", () => {
    const report = evaluateRetiredServices({
      files: [
        {
          path: "packages/temporal/src/activities/ops/bugsink.ts",
          text: "export function collectOpsErrors() {}",
        },
      ],
      allowlist: [
        makeAllowlist({
          rule: "bugsink",
          paths: ["packages/temporal/src/activities/ops/bugsink.ts"],
        }),
        makeAllowlist({
          rule: "linear",
          patterns: ["packages/removed-package/**"],
        }),
      ],
    });
    expect(report.ok).toBe(false);
    expect(report.violations).toHaveLength(0);
    expect(report.staleAllowlist).toEqual([
      "stale allowlist pattern: linear -> packages/removed-package/** (matched 0 files; remove from config/retired-services.json)",
      "stale allowlist entry: bugsink -> packages/temporal/src/activities/ops/bugsink.ts (no longer matches; remove from config/retired-services.json)",
    ]);
  });

  test("rejects duplicate allowlist paths within the same rule", () => {
    const report = evaluateRetiredServices({
      files: [
        {
          path: "packages/foo/src/a.ts",
          text: "const host = 'https://bugsink.sjer.red';",
        },
      ],
      allowlist: [
        makeAllowlist({ rule: "bugsink", paths: ["packages/foo/src/a.ts"] }),
        makeAllowlist({ rule: "bugsink", paths: ["packages/foo/src/a.ts"] }),
      ],
    });
    expect(report.ok).toBe(false);
    expect(report.invalidAllowlist).toEqual([
      "Duplicate allowlist entry for bugsink: packages/foo/src/a.ts",
    ]);
  });

  test("ignores self-excluded guard files", () => {
    const report = evaluateRetiredServices({
      files: [
        {
          path: "config/retired-services.json",
          text: "linear.app posthog pagerduty sentry.io bugsink.sjer.red chartmuseum",
        },
        {
          path: "scripts/checks/retired-services/index.ts",
          text: "LINEAR_API_KEY BUGSINK_DSN CHARTMUSEUM_URL",
        },
      ],
      allowlist: [],
    });
    expect(report.ok).toBe(true);
    expect(report.violations).toHaveLength(0);
  });

  test("parseAllowlist rejects invalid schema entries", () => {
    expect(() =>
      parseAllowlist({
        version: 1,
        allow: [
          {
            rule: "linear",
            category: "g41-live-contract",
            reason: "missing paths and patterns",
            removalCondition: "never",
          },
        ],
      }),
    ).toThrow();
    expect(RETIRED_SERVICE_RULES).toHaveLength(7);
  });

  test("formatReport renders PASS and FAIL summaries clearly", () => {
    const passText = formatReport({
      ok: true,
      scannedFiles: 1,
      allowlistedCount: 1,
      violations: [],
      staleAllowlist: [],
      invalidAllowlist: [],
    });
    expect(passText).toContain("PASS");

    const failText = formatReport({
      ok: false,
      scannedFiles: 1,
      allowlistedCount: 0,
      violations: [
        {
          rule: "linear",
          path: "packages/a/index.ts",
          markers: ["linear.app"],
          message:
            "packages/a/index.ts: retired Linear reference (linear.app).",
        },
      ],
      staleAllowlist: ["stale allowlist entry: posthog -> packages/b/index.ts"],
      invalidAllowlist: ["Duplicate allowlist entry for bugsink: a.ts"],
    });
    expect(failText).toContain("FAIL");
    expect(failText).toContain("retired Linear reference");
    expect(failText).toContain("stale allowlist entry");
    expect(failText).toContain("Duplicate allowlist entry");
  });
});

describe("checkRetiredServices git integration", () => {
  test("scans a git repository, enforces allowlist, and flags stale entries", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "retired-services-test-"));
    try {
      const git = (args: string[]) => {
        const res = Bun.spawnSync(["git", ...args], {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
        if (res.exitCode !== 0) {
          throw new Error(
            `git ${args.join(" ")} failed: ${res.stderr.toString()}`,
          );
        }
      };

      git(["init"]);
      git(["config", "user.email", "test@example.com"]);
      git(["config", "user.name", "Test"]);

      await writeFile(
        path.join(dir, "allowed.ts"),
        "export const dsn = process.env.BUGSINK_DSN;\n",
      );
      await writeFile(
        path.join(dir, "clean.ts"),
        "export const dsn = process.env.ERRORS_DSN;\n",
      );
      const allowlistPath = path.join(dir, "retired-services.json");
      await writeFile(
        allowlistPath,
        JSON.stringify({
          version: 1,
          allow: [
            makeAllowlist({
              rule: "bugsink",
              paths: ["allowed.ts"],
            }),
          ],
        }),
      );
      git(["add", "allowed.ts", "clean.ts"]);

      const passing = await checkRetiredServices({ root: dir, allowlistPath });
      expect(passing.ok).toBe(true);
      expect(passing.allowlistedCount).toBe(1);

      // Adding an unallowlisted retired service reference must fail.
      await writeFile(
        path.join(dir, "clean.ts"),
        "export const url = 'https://linear.app/shepherd';\n",
      );
      const failing = await checkRetiredServices({ root: dir, allowlistPath });
      expect(failing.ok).toBe(false);
      expect(failing.violations.map((v) => v.rule)).toEqual(["linear"]);

      // Filtering by a single rule isolates only that rule.
      const scoped = await checkRetiredServices({
        root: dir,
        allowlistPath,
        ruleIds: ["bugsink"],
      });
      expect(scoped.ok).toBe(true);

      // Removing the legacy reference from an allowlisted file flags it as stale.
      await writeFile(
        path.join(dir, "allowed.ts"),
        "export const dsn = process.env.ERRORS_DSN;\n",
      );
      const stale = await checkRetiredServices({
        root: dir,
        allowlistPath,
        ruleIds: ["bugsink"],
      });
      expect(stale.ok).toBe(false);
      expect(stale.staleAllowlist).toHaveLength(1);

      // CLI helper handles --json, --rule, exit codes, and invalid --rule.
      const lines: string[] = [];
      const failExit = await runCli(["--json"], {
        root: dir,
        allowlistPath,
        log: (line) => lines.push(line),
      });
      expect(failExit).toBe(1);
      expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ ok: false });

      const scopedLines: string[] = [];
      const passExit = await runCli(["--rule", "pagerduty"], {
        root: dir,
        allowlistPath,
        log: (line) => scopedLines.push(line),
      });
      expect(passExit).toBe(0);
      expect(scopedLines[0]).toContain("PASS");

      await expect(
        runCli(["--rule", "nonexistent"], { root: dir, allowlistPath }),
      ).rejects.toThrow('Unknown --rule "nonexistent"');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("sorts violations deterministically when multiple files match one rule", () => {
    const report = evaluateRetiredServices({
      files: [
        { path: "packages/z/index.ts", text: "const x = 'chartmuseum';" },
        { path: "packages/a/index.ts", text: "const x = 'chartmuseum';" },
      ],
      allowlist: [],
    });
    expect(report.ok).toBe(false);
    expect(report.violations.map((v) => v.path)).toEqual([
      "packages/a/index.ts",
      "packages/z/index.ts",
    ]);
  });
});
