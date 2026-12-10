import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const script = path.join(import.meta.dir, "namespace-playwright-reports.ts");

const playwrightReport = `<testsuites id="" name="" tests="1" failures="0" skipped="0" errors="0" time="1.23">
<testsuite name="home.spec.ts" hostname="chromium" tests="1" failures="0" skipped="0" time="1.23" errors="0">
<testcase name="loads correctly" classname="home.spec.ts &#8250; loads correctly" time="1.23">
</testcase>
</testsuite>
</testsuites>
`;

async function run(
  reportsRoot: string,
): Promise<{ exitCode: number; stderr: string }> {
  const child = Bun.spawn(["bun", script, reportsRoot], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [exitCode, stderr] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stderr };
}

async function writeReport(
  root: string,
  dir: string,
  filename = "playwright.xml",
): Promise<string> {
  const reportDir = path.join(root, dir);
  await mkdir(reportDir, { recursive: true });
  const reportPath = path.join(reportDir, filename);
  await Bun.write(reportPath, playwrightReport);
  return reportPath;
}

describe("namespace-playwright-reports", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "namespace-pw-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("namespaces separate and workspace Playwright reports", async () => {
    const sjerReport = await writeReport(root, "sjer.red");
    const wikiReport = await writeReport(root, "shepherdjerred__docs-wiki");
    const alertsReport = await writeReport(
      root,
      "shepherdjerred__alert-dashboard",
    );
    const alertsBrowserReport = await writeReport(
      root,
      "shepherdjerred__alert-dashboard",
      "vitest-browser.xml",
    );
    const errorsBrowserReport = await writeReport(
      root,
      "shepherdjerred__errors",
      "vitest-browser.xml",
    );

    const { exitCode } = await run(root);
    expect(exitCode).toBe(0);

    expect(await Bun.file(sjerReport).text()).toContain(
      'classname="sjer.red::home.spec.ts',
    );
    expect(await Bun.file(wikiReport).text()).toContain(
      'classname="@shepherdjerred/docs-wiki::home.spec.ts',
    );
    expect(await Bun.file(alertsReport).text()).toContain(
      'classname="@shepherdjerred/alert-dashboard::home.spec.ts',
    );
    expect(await Bun.file(alertsBrowserReport).text()).toContain(
      'classname="@shepherdjerred/alert-dashboard::home.spec.ts',
    );
    expect(await Bun.file(errorsBrowserReport).text()).toContain(
      'classname="@shepherdjerred/errors::home.spec.ts',
    );
  });

  test("namespaces each shard report of the sharded Scout design audit", async () => {
    const reports = await Promise.all(
      ["playwright-shard-1.xml", "playwright-shard-16.xml"].map((file) =>
        writeReport(root, "scout-for-lol__design-audit", file),
      ),
    );

    const { exitCode } = await run(root);
    expect(exitCode).toBe(0);

    for (const report of reports) {
      expect(await Bun.file(report).text()).toContain(
        'classname="@scout-for-lol/design-audit::home.spec.ts',
      );
    }
  });

  test("is a no-op (exit 0) when no playwright reports exist", async () => {
    const { exitCode } = await run(root);
    expect(exitCode).toBe(0);
  });

  test("fails fast when a report directory maps to no known workspace", async () => {
    await writeReport(root, "not-a-real-workspace");
    const { exitCode, stderr } = await run(root);
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("unknown workspace");
  });
});
