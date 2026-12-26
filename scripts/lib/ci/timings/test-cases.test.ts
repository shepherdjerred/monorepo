import { mkdir, mkdtemp, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  MAX_FAILURE_MESSAGE_LENGTH,
  collectTestCases,
  inferRunner,
  parseTestCases,
  sanitizeFailureMessage,
} from "./test-cases.ts";

async function withTempWorkspace(
  run: (root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "ci-test-cases-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function seedJUnit(
  root: string,
  relativePath: string,
  xml: string,
): Promise<string> {
  const target = path.join(root, ".ci-reports", "junit", relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await Bun.write(target, xml);
  return target;
}

describe("inferRunner", () => {
  test("infers runner from JUnit step filename", () => {
    expect(inferRunner("shepherdjerred__web/playwright.xml")).toBe(
      "playwright",
    );
    expect(inferRunner("shepherdjerred__web/playwright-smoke.xml")).toBe(
      "playwright",
    );
    expect(inferRunner("shepherdjerred__errors/vitest-browser.xml")).toBe(
      "vitest-browser",
    );
    expect(inferRunner("shepherdjerred__test-engine/vitest-1.xml")).toBe(
      "vitest",
    );
    expect(inferRunner("shepherdjerred__test-engine/vitest.xml")).toBe(
      "vitest",
    );
    expect(inferRunner("shepherdjerred__cli/go-1.xml")).toBe("go");
    expect(
      inferRunner("shepherdjerred__woodpecker-config-extension/pms-runner.xml"),
    ).toBe("go");
    expect(inferRunner("shepherdjerred__toolkit/capture-addon.xml")).toBe(
      "pytest",
    );
    expect(
      inferRunner("shepherdjerred__the-storm/rwf-learning-python.xml"),
    ).toBe("pytest");
    expect(inferRunner("shepherdjerred__the-storm/livemap.xml")).toBe("pytest");
    expect(inferRunner("shepherdjerred__charts/cargo-1.xml")).toBe("cargo");
    expect(inferRunner("shepherdjerred__windows/dotnet-1.xml")).toBe("dotnet");
    expect(inferRunner("shepherdjerred__storm/gradle-1.xml")).toBe("junit");
    expect(inferRunner("shepherdjerred__misc/custom-step.xml")).toBe("junit");
  });
});

const parseProjects = (...suites: (readonly [string, string])[]) =>
  parseTestCases(
    "site/playwright.xml",
    `<testsuites>${suites
      .map(
        ([project, result]) =>
          `<testsuite name="site::nav.spec.ts" hostname="${project}">
                <testcase classname="site::nav.spec.ts" name="opens" time="1">${result}</testcase>
              </testsuite>`,
      )
      .join("")}</testsuites>`,
  );

describe("parseTestCases", () => {
  test("parses passed, failed, and skipped cases and ignores system-out/system-err", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites tests="3" failures="1" time="2.5">
  <testsuite name="@test/media::src/audio.test.ts" tests="3" failures="1" time="2.5">
    <testcase classname="@test/media::src/audio.test.ts" name="decodes wav" time="0.125">
      <system-out>SECRET_TOKEN=never-leak-this</system-out>
      <system-err>STDERR_SECRET=also-never-leak</system-err>
    </testcase>
    <testcase classname="@test/media::src/audio.test.ts" name="rejects corrupt header" time="1.5">
      <failure type="AssertionError" message="expected 200 to be 400">stack trace</failure>
      <system-out>SECRET_IN_FAILURE_STDOUT</system-out>
    </testcase>
    <testcase classname="@test/media::src/audio.test.ts" name="skipped on linux" time="0">
      <skipped/>
    </testcase>
  </testsuite>
</testsuites>`;

    const cases = parseTestCases("test__media/vitest-1.xml", xml);
    expect(cases).toEqual([
      {
        workspace: "@test/media",
        suiteName: "src/audio.test.ts",
        caseName: "decodes wav",
        filePath: "src/audio.test.ts",
        runner: "vitest",
        status: "passed",
        durationMs: 125,
        retries: 0,
      },
      {
        workspace: "@test/media",
        suiteName: "src/audio.test.ts",
        caseName: "rejects corrupt header",
        filePath: "src/audio.test.ts",
        runner: "vitest",
        status: "failed",
        durationMs: 1500,
        retries: 0,
        failureKind: "AssertionError",
        failureMessage: "expected 200 to be 400",
      },
      {
        workspace: "@test/media",
        suiteName: "src/audio.test.ts",
        caseName: "skipped on linux",
        filePath: "src/audio.test.ts",
        runner: "vitest",
        status: "skipped",
        durationMs: 0,
        retries: 0,
      },
    ]);
    expect(JSON.stringify(cases)).not.toContain("SECRET");
  });

  test("detects flaky tests when the same case fails then passes in one report", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="@test/web::e2e/login.spec.ts" tests="2" failures="1" time="4.2">
    <testcase classname="@test/web::e2e/login.spec.ts" name="signs in" time="2.0">
      <failure type="TimeoutError" message="locator timed out"/>
    </testcase>
    <testcase classname="@test/web::e2e/login.spec.ts" name="signs in" time="2.2"/>
  </testsuite>
</testsuites>`;

    const cases = parseTestCases("test__web/playwright.xml", xml);
    expect(cases).toEqual([
      {
        workspace: "@test/web",
        suiteName: "e2e/login.spec.ts",
        caseName: "signs in",
        filePath: "e2e/login.spec.ts",
        runner: "playwright",
        status: "flaky",
        durationMs: 4200,
        retries: 1,
        failureKind: "TimeoutError",
        failureMessage: "locator timed out",
      },
    ]);
  });

  test("detects flaky tests from Playwright retry property or flakyFailure element", () => {
    const xml = `<testsuite name="@test/web::e2e/nav.spec.ts" tests="2" failures="0" time="1.0">
  <testcase classname="@test/web::e2e/nav.spec.ts" name="navigates" time="0.6">
    <properties>
      <property name="retry" value="2"/>
    </properties>
  </testcase>
  <testcase classname="@test/web::e2e/nav.spec.ts" name="loads feed" time="0.4">
    <flakyFailure type="NetworkError" message="ECONNRESET"/>
  </testcase>
</testsuite>`;

    const cases = parseTestCases("test__web/playwright.xml", xml);
    expect(cases).toEqual([
      {
        workspace: "@test/web",
        suiteName: "e2e/nav.spec.ts",
        caseName: "navigates",
        filePath: "e2e/nav.spec.ts",
        runner: "playwright",
        status: "flaky",
        durationMs: 600,
        retries: 2,
      },
      {
        workspace: "@test/web",
        suiteName: "e2e/nav.spec.ts",
        caseName: "loads feed",
        filePath: "e2e/nav.spec.ts",
        runner: "playwright",
        status: "flaky",
        durationMs: 400,
        retries: 1,
        failureKind: "NetworkError",
        failureMessage: "ECONNRESET",
      },
    ]);
  });

  describe("one test run in several Playwright projects", () => {
    const failure = '<failure message="closed"/>';

    test.each([
      {
        name: "passes when every project passes",
        cases: parseProjects(["desktop", ""], ["mobile", ""]),
        expected: { status: "passed", retries: 0 },
      },
      {
        name: "fails when one project fails",
        cases: parseProjects(["desktop", failure], ["mobile", ""]),
        expected: { status: "failed", retries: 0, failureMessage: "closed" },
      },
      {
        name: "is flaky when a project fails and then passes",
        cases: parseProjects(
          ["desktop", failure],
          ["desktop", ""],
          ["mobile", ""],
        ),
        expected: { status: "flaky", retries: 1, failureMessage: "closed" },
      },
      {
        name: "passes when a project skips it",
        cases: parseProjects(["desktop", ""], ["mobile", "<skipped/>"]),
        expected: { status: "passed", retries: 0 },
      },
    ])("$name", ({ cases, expected }) => {
      expect(cases).toHaveLength(1);
      expect(cases[0]).toMatchObject({
        durationMs: expect.any(Number),
        ...expected,
      });
    });
  });

  test("does not count passing tests that share a name as retries", () => {
    const cases = parseTestCases(
      "pkg/vitest-1.xml",
      `<testsuite name="pkg::a.test.ts"><testcase name="same" time="1"/><testcase name="same" time="1"/></testsuite>`,
    );
    expect(cases).toMatchObject([
      { status: "passed", retries: 0, durationMs: 2000 },
    ]);
  });

  test("truncates and sanitizes failureMessage to 500 chars", () => {
    const longMessage = `bad\u0000msg ${"x".repeat(600)}`;
    const sanitized = sanitizeFailureMessage(longMessage);
    expect(sanitized.length).toBe(MAX_FAILURE_MESSAGE_LENGTH);
    expect(sanitized.endsWith("...")).toBe(true);
    expect(sanitized).not.toContain("\u0000");

    const xml = `<testsuite name="pkg::suite" tests="1" failures="1" time="0.1">
  <testcase classname="pkg::suite" name="fails loudly" time="0.1">
    <failure message="${"a".repeat(700)}"/>
  </testcase>
</testsuite>`;
    const [parsed] = parseTestCases("pkg/vitest-1.xml", xml);
    expect(parsed?.failureMessage?.length).toBe(MAX_FAILURE_MESSAGE_LENGTH);
    expect(parsed?.failureMessage?.endsWith("...")).toBe(true);
  });

  test("returns empty array for malformed XML", () => {
    expect(parseTestCases("pkg/vitest-1.xml", "<testsuite name=")).toEqual([]);
  });
});

describe("collectTestCases", () => {
  test("collects cases across reports and skips oversized or invalid paths", async () => {
    await withTempWorkspace(async (root) => {
      await seedJUnit(
        root,
        "pkg__a/vitest-1.xml",
        `<testsuite name="@pkg/a::src/a.test.ts" tests="1" failures="0" time="0.2">
        <testcase classname="@pkg/a::src/a.test.ts" name="works" time="0.2"/>
      </testsuite>`,
      );
      const oversized = await seedJUnit(root, "pkg__huge/vitest-1.xml", "<x/>");
      await truncate(oversized, 20 * 1024 * 1024 + 1);

      const { testCases, reportPaths } = await collectTestCases(root);
      expect(reportPaths).toEqual(["pkg__a/vitest-1.xml"]);
      expect(testCases).toHaveLength(1);
      expect(testCases[0]?.workspace).toBe("@pkg/a");
    });
  });

  test("returns empty results when .ci-reports/junit does not exist", async () => {
    await withTempWorkspace(async (root) => {
      expect(await collectTestCases(root)).toEqual({
        testCases: [],
        reportPaths: [],
      });
    });
  });
});
