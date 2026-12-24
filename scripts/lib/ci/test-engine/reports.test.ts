import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  IngestRunPayloadSchema,
  type IngestRunPayload,
} from "../../../../packages/test-engine/src/shared/ingest-schema.ts";
import type { TestEngineFetch } from "../test-engine-s3.ts";
import {
  uploadToTestEngine,
  type TestEngineUploadIdentity,
} from "../test-engine-upload.ts";

/** What a run reports to Test Engine for the files its steps left behind. */

let root = "";

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "test-engine-reports-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function writeReport(relativePath: string, content: string) {
  const target = path.join(root, ".ci-reports", relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await Bun.write(target, content);
}

/** Upload the fixture reports and return the result and the ingest payloads. */
async function report(
  identity: Partial<TestEngineUploadIdentity> = {},
  env: Record<string, string> = {},
  s3Status = 200,
) {
  const posted: IngestRunPayload[] = [];
  const stored: string[] = [];
  const fetchImpl: TestEngineFetch = (input, init) => {
    if (input instanceof Request) {
      stored.push(new URL(input.url).pathname);
      return Promise.resolve(new Response("", { status: s3Status }));
    }
    const body = typeof init?.body === "string" ? init.body : "null";
    posted.push(IngestRunPayloadSchema.parse(JSON.parse(body)));
    return Promise.resolve(new Response("{}"));
  };
  const result = await uploadToTestEngine({
    root,
    identity: {
      workflow: "verify",
      pipeline: "31",
      commit: "d".repeat(40),
      startedAt: 1_700_000_000_000,
      finishedAt: 1_700_000_002_000,
      exitCode: 0,
      ...identity,
    },
    env: {
      TEST_ENGINE_INGEST_URL: "https://ingest.invalid",
      TEST_ENGINE_S3_ACCESS_KEY_ID: "access",
      TEST_ENGINE_S3_SECRET_ACCESS_KEY: "secret",
      ...env,
    },
    fetchImpl,
  });
  return { result, posted, stored };
}

const COVERLET = `<coverage lines-valid="40" lines-covered="30" branches-valid="8" branches-covered="6">
  <method name="Run" line-rate="0.5"></method>
  <method name="Stop" line-rate="0"></method>
</coverage>`;

describe("coverage reports", () => {
  test("reads LCOV without summary lines by counting its records", async () => {
    await writeReport(
      "coverage/raw/web/unit/lcov.info",
      [
        "SF:src/a.ts",
        "FNDA:2,open",
        "FNDA:0,close",
        "DA:1,2",
        "DA:2,0",
        "DA:3,1",
        "BRDA:1,0,0,1",
        "BRDA:1,0,1,-",
        "not a record",
        "end_of_record",
      ].join("\n"),
    );

    const { posted } = await report();

    expect(posted[0]?.coverage).toMatchObject([
      {
        workspace: "web",
        format: "lcov",
        linesTotal: 3,
        linesCovered: 2,
        functionsTotal: 2,
        functionsCovered: 1,
        branchesTotal: 2,
        branchesCovered: 1,
      },
    ]);
  });

  test("trusts LCOV summary lines over the records it lists", async () => {
    await writeReport(
      "coverage/raw/web/unit/lcov.info",
      [
        "SF:src/a.ts",
        "DA:1,1",
        "FNF:4",
        "FNH:3",
        "BRF:6",
        "BRH:5",
        "LF:10",
        "LH:9",
        "end_of_record",
        "SF:src/b.ts",
        "LF:2",
        "LH:0",
      ].join("\n"),
    );

    const { posted } = await report();

    expect(posted[0]?.coverage).toMatchObject([
      {
        linesTotal: 12,
        linesCovered: 9,
        functionsTotal: 4,
        functionsCovered: 3,
        branchesTotal: 6,
        branchesCovered: 5,
      },
    ]);
  });

  test("reads Cobertura totals, and counts lines when it has none", async () => {
    await writeReport(
      "coverage/raw/desktop/u/coverage.cobertura.xml",
      COVERLET,
    );
    await writeReport(
      "coverage/raw/tray/u/coverage.cobertura.xml",
      `<coverage><method name="Show"><lines>
        <line number="1" hits="4" condition-coverage="50% (1/2)"/>
        <line number="2" hits="0" condition-coverage="unknown"/>
        <line number="3" hits="1"/>
      </lines></method></coverage>`,
    );

    const { posted } = await report();

    expect(posted[0]?.coverage).toMatchObject([
      {
        workspace: "desktop",
        format: "cobertura",
        linesTotal: 40,
        linesCovered: 30,
        functionsTotal: 2,
        functionsCovered: 1,
        branchesTotal: 8,
        branchesCovered: 6,
      },
      {
        workspace: "tray",
        linesTotal: 3,
        linesCovered: 2,
        functionsTotal: 1,
        functionsCovered: 1,
        branchesTotal: 2,
        branchesCovered: 1,
      },
    ]);
  });

  test("adds the shards of one workspace and skips an empty report", async () => {
    await writeReport(
      "coverage/raw/desktop/1/coverage.cobertura.xml",
      COVERLET,
    );
    await writeReport(
      "coverage/raw/desktop/2/coverage.cobertura.xml",
      COVERLET,
    );
    await writeReport("coverage/raw/desktop/3/coverage.cobertura.xml", "");
    await writeReport(
      "coverage/raw/cli/go-1/coverage.out",
      "mode: set\na.go:1.1,2.2 3 1\na.go:3.1,4.2 2 0\ntruncated\n",
    );

    const { result, posted } = await report();

    expect(result.coverageWorkspaceCount).toBe(2);
    expect(posted[0]?.coverage).toMatchObject([
      { workspace: "cli", format: "go", linesTotal: 5, linesCovered: 3 },
      { workspace: "desktop", linesTotal: 80, linesCovered: 60 },
    ]);
  });

  test("does not point ingest at S3 objects that were never stored", async () => {
    vi.spyOn(console, "error").mockReturnValue();
    await writeReport(
      "coverage/raw/desktop/u/coverage.cobertura.xml",
      COVERLET,
    );

    const accepted = await report();
    const refused = await report({}, {}, 503);

    expect(accepted.posted[0]?.coverage?.[0]?.s3Key).toBe(
      "runs/31/verify/coverage/desktop/u/coverage.cobertura.xml.gz",
    );
    expect(refused.result).toMatchObject({
      s3Uploaded: false,
      ingestPosted: true,
      s3Prefix: null,
    });
    expect(refused.posted[0]?.s3Prefix).toBeNull();
    expect(refused.posted[0]?.coverage?.[0]).not.toHaveProperty("s3Key");
  });
});

describe("test reports", () => {
  test("merges retries of one case and keeps the last failure", async () => {
    await writeReport(
      "junit/web/playwright.xml",
      `<testsuites><testsuite name="web::login" file="e2e/login.spec.ts">
        <testcase name="signs in" time="1"><failure type="First">one</failure></testcase>
        <testcase name="signs in" time="2"><failure type="Second">two</failure></testcase>
        <testcase name="signs out" time="1"><error message="boom"/></testcase>
        <testcase name="signs out" time="1"/>
      </testsuite></testsuites>`,
    );

    const { posted } = await report();

    expect(posted[0]?.status).toBe("failed");
    expect(posted[0]?.testCases).toMatchObject([
      {
        caseName: "signs in",
        filePath: "e2e/login.spec.ts",
        runner: "playwright",
        status: "failed",
        durationMs: 3000,
        retries: 1,
        failureKind: "Second",
        failureMessage: "two",
      },
      { caseName: "signs out", status: "flaky", failureMessage: "boom" },
    ]);
  });

  test("reads nested suites and each way a runner marks a flaky case", async () => {
    await writeReport(
      "junit/api/pytest.xml",
      `<testsuites><testsuite name="outer"><testsuite name="">
        <testcase classname="api::tests/test_a.py" name="attribute" retries="2" time="-1"/>
        <testcase classname="api::tests/test_a.py" name="status" status="flaky" time="soon"/>
        <testcase classname="api::tests/test_a.py" name="property">
          <properties><property name="owner" value="x"/><property name="retries" value="3"/></properties>
        </testcase>
        <testcase classname="api::tests/test_a.py" time="1"/>
      </testsuite></testsuite></testsuites>`,
    );

    const { posted } = await report();

    expect(posted[0]?.status).toBe("flaky");
    expect(posted[0]?.testCases).toMatchObject([
      {
        workspace: "api",
        caseName: "attribute",
        filePath: "tests/test_a.py",
        runner: "pytest",
        status: "flaky",
        durationMs: 0,
        retries: 2,
      },
      { caseName: "status", status: "flaky", durationMs: 0 },
      { caseName: "property", status: "flaky", retries: 3 },
    ]);
  });

  test("stores a malformed report but reports no cases from it", async () => {
    await writeReport("junit/api/vitest.xml", "<testsuite name=");

    const { result, posted, stored } = await report();

    expect(result.testCaseCount).toBe(0);
    expect(posted[0]?.testCases).toEqual([]);
    expect(stored).toContain(
      "/test-engine/runs/31/verify/junit/api/vitest.xml.gz",
    );
  });
});

describe("run identity", () => {
  test.each([
    ["verify-extended", "push", "integration nightly extended"],
    ["verify-browser-coverage-nightly", "cron", "browser nightly browser"],
    ["playwright-e2e", "pull_request", "e2e pr unit"],
    ["docker-e2e", "push", "smoke main unit"],
    ["scout-design-audit-web", "local", "design-audit local unit"],
    ["verify", "tag", "unit local unit"],
  ])("classifies %s on %s as %s", async (workflow, event, expected) => {
    await writeReport(
      "coverage/raw/desktop/u/coverage.cobertura.xml",
      COVERLET,
    );

    const { posted } = await report(
      { workflow },
      { CI_PIPELINE_EVENT: event, CI_COMMIT_BRANCH: "feature" },
    );

    const run = posted[0];
    expect([run?.testClass, run?.trigger, run?.coverageScope].join(" ")).toBe(
      expected,
    );
  });

  test("sends nothing for a run without a pipeline number", async () => {
    const { result, posted, stored } = await report({ pipeline: "local" });

    expect(result.skipped).toBe(true);
    expect([...posted, ...stored]).toEqual([]);
  });
});
