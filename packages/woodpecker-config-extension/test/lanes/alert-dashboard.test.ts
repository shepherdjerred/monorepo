import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { alertDashboardSteps } from "#src/pipeline/lanes/alert-dashboard.ts";
import { groupSmallChecks } from "#src/pipeline/group-small-checks.ts";
import { TEST_IMAGES, testPipelineSteps } from "#test-identity";

const SKIP_MESSAGE =
  "alert-dashboard schema uses PostgreSQL; skipping legacy SQLite lane (covered by verify-extended)";

type RunResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly calls: readonly string[];
  readonly databaseUrls: readonly string[];
};

async function readLines(file: string): Promise<string[]> {
  const bunFile = Bun.file(file);
  if (!(await bunFile.exists())) return [];
  const text = await bunFile.text();
  return text === "" ? [] : text.trimEnd().split("\n");
}

async function runAlertDashboardBody(
  schema: string,
  options: { readonly vitestExitCode?: number } = {},
): Promise<RunResult> {
  const step = alertDashboardSteps(TEST_IMAGES)[0];
  const bodyCommand = step?.commands[2];
  if (bodyCommand === undefined) {
    throw new Error("Missing alert-dashboard-sqlite body command");
  }

  const root = await mkdtemp(path.join(tmpdir(), "alert-dashboard-lane-"));
  const callsLog = path.join(root, "bun-calls.log");
  const dbUrlLog = path.join(root, "database-urls.log");
  const vitestExitCode = options.vitestExitCode ?? 0;

  try {
    await mkdir(path.join(root, "packages/alert-dashboard/prisma"), {
      recursive: true,
    });
    await writeFile(
      path.join(root, "packages/alert-dashboard/prisma/schema.prisma"),
      schema,
    );
    await mkdir(path.join(root, ".ci-reports/junit/stale"), {
      recursive: true,
    });
    await writeFile(
      path.join(root, ".ci-reports/junit/stale/old.xml"),
      "<testsuite/>",
    );

    // Replace `bun` with a shell function that unwraps `run-with-diagnostics.ts`
    // and records subsequent `bun` invocations (creating the junit file on vitest).
    const shim = [
      "bun() {",
      '  if [ "${2:-}" = "scripts/ci/run-with-diagnostics.ts" ]; then',
      "    shift 4",
      '    "$@"',
      "    return $?",
      "  fi",
      String.raw`  printf "%s\n" "$*" >> "$CALLS_LOG"`,
      '  echo "${DATABASE_URL:-}" >> "$DB_URL_LOG"',
      '  if [ "${3:-}" = "vitest" ]; then',
      String.raw`    printf "<testsuite/>\n" > "../../.ci-reports/junit/shepherdjerred__alert-dashboard/vitest-sqlite.xml"`,
      `    return ${String(vitestExitCode)}`,
      "  fi",
      "  return 0",
      "}",
      "export -f bun",
      bodyCommand,
    ].join("\n");

    const child = Bun.spawn(["bash", "-c", shim], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      env: {
        ...Bun.env,
        CALLS_LOG: callsLog,
        DB_URL_LOG: dbUrlLog,
      },
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    const [calls, databaseUrls] = await Promise.all([
      readLines(callsLog),
      readLines(dbUrlLog),
    ]);

    return { exitCode, stdout, stderr, calls, databaseUrls };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("alert-dashboard-sqlite lane", () => {
  test("preserves bootstrap and bun-install prefix so small-check grouping stays intact", () => {
    const [step] = alertDashboardSteps(TEST_IMAGES);
    expect(step?.commands[0]).toBe(
      "MISE_TOOLCHAIN_SCOPE=runtime . ci/scripts/toolchain.sh",
    );
    expect(step?.commands[1]).toBe(
      "ci/scripts/bun-install.sh --frozen-lockfile --filter '@shepherdjerred/alert-dashboard' --filter '@shepherdjerred/root-scripts'",
    );
    expect(step?.commands[2]).toContain(
      "scripts/ci/run-with-diagnostics.ts alert-dashboard-sqlite --",
    );

    const grouped = groupSmallChecks(testPipelineSteps(), true);
    const smallChecks = grouped.find(
      (candidate) => candidate.key === "small-pr-checks",
    );
    expect(
      smallChecks?.orderedSteps?.some(
        (candidate) => candidate.key === "alert-dashboard-sqlite",
      ),
    ).toBe(true);
  });

  test("skips cleanly with exit 0 when schema.prisma declares provider = postgresql", async () => {
    const result = await runAlertDashboardBody(
      [
        "generator client {",
        '  provider = "prisma-client-js"',
        "}",
        "",
        "datasource db {",
        '  provider = "postgresql"',
        "}",
        "",
      ].join("\n"),
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout.trim()).toBe(SKIP_MESSAGE);
    expect(result.calls).toEqual([]);
  });

  test("runs the SQLite migration, integration suite, and JUnit namespacing when schema.prisma uses sqlite", async () => {
    const result = await runAlertDashboardBody(
      [
        "generator client {",
        '  provider = "prisma-client-js"',
        "}",
        "",
        "datasource db {",
        '  provider = "sqlite"',
        "}",
        "",
      ].join("\n"),
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain(SKIP_MESSAGE);
    expect(result.calls).toEqual([
      "--no-install run --cwd packages/alert-dashboard generate",
      "--no-install run --cwd packages/alert-dashboard migrate:deploy",
      "--no-install --bun vitest --config ../../vitest.config.ts run ./integration/sqlite.integration.test.ts --reporter=default --reporter=junit --outputFile=../../.ci-reports/junit/shepherdjerred__alert-dashboard/vitest-sqlite.xml",
      "--no-install scripts/ci/namespace-playwright-reports.ts --file .ci-reports/junit/shepherdjerred__alert-dashboard/vitest-sqlite.xml @shepherdjerred/alert-dashboard",
    ]);
    expect(result.databaseUrls).toEqual([
      "file:/tmp/alert-dashboard.db",
      "file:/tmp/alert-dashboard.db",
      "file:/tmp/alert-dashboard.db",
      "file:/tmp/alert-dashboard.db",
    ]);
  });

  test("preserves vitest failure exit code after namespacing JUnit output on sqlite", async () => {
    const result = await runAlertDashboardBody(
      'datasource db {\n  provider = "sqlite"\n}\n',
      { vitestExitCode: 1 },
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe("");
    expect(result.calls).toHaveLength(4);
    expect(result.calls[3]).toContain(
      "scripts/ci/namespace-playwright-reports.ts",
    );
  });
});
