import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { IngestRunPayloadSchema } from "../../../packages/test-engine/src/shared/ingest-schema.ts";
import type { TestEngineFetch } from "./test-engine-s3.ts";
import {
  buildIngestRunPayload,
  deriveRunStatus,
  uploadToTestEngine,
} from "./test-engine-upload.ts";

async function withFixtureDir(
  fn: (dir: string) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "ci-test-engine-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function writeFixture(
  root: string,
  relativePath: string,
  content: string,
): Promise<void> {
  const fullPath = path.join(root, relativePath);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await Bun.write(fullPath, content);
}

const failingFetch: TestEngineFetch = () =>
  Promise.reject(new Error("network unreachable"));

const SAMPLE_JUNIT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="@shepherdjerred/test-engine::src/example.test.ts" tests="2" failures="0" time="0.5">
    <testcase classname="@shepherdjerred/test-engine::src/example.test.ts" name="adds numbers" time="0.2"/>
    <testcase classname="@shepherdjerred/test-engine::src/example.test.ts" name="handles zero" time="0.3"/>
  </testsuite>
</testsuites>`;

const SAMPLE_LCOV = `TN:
SF:src/example.ts
FN:1,add
FNDA:3,add
FNF:1
FNH:1
DA:1,3
DA:2,3
DA:3,0
LF:3
LH:2
BRF:2
BRH:1
end_of_record
`;

const SAMPLE_GO_COVER = `mode: set
example.com/pkg/foo.go:10.1,15.2 4 1
example.com/pkg/foo.go:16.1,20.2 2 0
`;

describe("deriveRunStatus", () => {
  test("derives failed, flaky, and passed statuses", () => {
    expect(deriveRunStatus(1, [])).toBe("failed");
    expect(
      deriveRunStatus(0, [
        {
          workspace: "@pkg/a",
          suiteName: "a",
          caseName: "b",
          runner: "vitest",
          status: "failed",
          durationMs: 10,
          retries: 0,
        },
      ]),
    ).toBe("failed");
    expect(
      deriveRunStatus(0, [
        {
          workspace: "@pkg/a",
          suiteName: "a",
          caseName: "b",
          runner: "vitest",
          status: "flaky",
          durationMs: 10,
          retries: 1,
        },
      ]),
    ).toBe("flaky");
    expect(deriveRunStatus(0, [])).toBe("passed");
  });
});

describe("buildIngestRunPayload", () => {
  test("constructs a schema-valid payload from Woodpecker env vars", () => {
    const payload = buildIngestRunPayload({
      identity: {
        workflow: "verify",
        pipeline: "4242",
        commit: "a".repeat(40),
        startedAt: 1_700_000_000_000,
        finishedAt: 1_700_000_012_345,
        exitCode: 0,
      },
      env: {
        CI_COMMIT_BRANCH: "feat/test-engine",
        CI_PIPELINE_EVENT: "pull_request",
        CI_COMMIT_PULL_REQUEST: "987",
      },
      testCases: [],
      coverage: [],
      s3Prefix: "runs/4242/verify",
    });

    expect(payload).toEqual({
      pipelineNumber: 4242,
      workflow: "verify",
      testClass: "unit",
      trigger: "pr",
      commitSha: "a".repeat(40),
      branch: "feat/test-engine",
      event: "pull_request",
      prNumber: 987,
      status: "passed",
      durationMs: 12_345,
      startedAt: new Date(1_700_000_000_000).toISOString(),
      s3Prefix: "runs/4242/verify",
      testCases: [],
    });
  });
});

describe("uploadToTestEngine", () => {
  test("skips cleanly when neither ingest URL nor explicit S3 credentials are configured", async () => {
    await withFixtureDir(async (root) => {
      const calls: string[] = [];
      const fakeFetch: TestEngineFetch = (input) => {
        calls.push(typeof input === "string" ? input : input.url);
        return Promise.resolve(new Response("ok", { status: 200 }));
      };

      const result = await uploadToTestEngine({
        root,
        identity: {
          workflow: "verify",
          pipeline: "100",
          commit: "a".repeat(40),
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_005_000,
          exitCode: 0,
        },
        env: {},
        fetchImpl: fakeFetch,
      });

      expect(result.skipped).toBe(true);
      expect(calls).toEqual([]);
    });
  });

  test("uploads S3 artifacts (gzipped JUnit, cases, coverage, manifest) and POSTs ingest payload", async () => {
    await withFixtureDir(async (root) => {
      await writeFixture(
        root,
        ".ci-reports/junit/shepherdjerred__test-engine/vitest-1.xml",
        SAMPLE_JUNIT,
      );
      await writeFixture(
        root,
        ".ci-reports/coverage/raw/shepherdjerred__test-engine/vitest-1/lcov.info",
        SAMPLE_LCOV,
      );
      await writeFixture(
        root,
        ".ci-reports/coverage/raw/shepherdjerred__go-tool/go-1/coverage.out",
        SAMPLE_GO_COVER,
      );

      const s3Puts: {
        url: string;
        contentType: string | null;
        bodyBytes: number;
      }[] = [];
      const ingestRequests: {
        url: string;
        authorization: string | null;
        body: unknown;
      }[] = [];

      const fakeFetch: TestEngineFetch = async (input, init) => {
        if (input instanceof Request) {
          const buf = new Uint8Array(await input.arrayBuffer());
          s3Puts.push({
            url: input.url,
            contentType: input.headers.get("content-type"),
            bodyBytes: buf.byteLength,
          });
          return new Response("", { status: 200 });
        }
        const headers = new Headers(init?.headers);
        const rawBody = typeof init?.body === "string" ? init.body : "null";
        ingestRequests.push({
          url: input,
          authorization: headers.get("authorization"),
          body: JSON.parse(rawBody),
        });
        return Response.json({ runId: "run-1" }, { status: 200 });
      };

      const result = await uploadToTestEngine({
        root,
        identity: {
          workflow: "verify-coverage-nightly",
          pipeline: "555",
          commit: "b".repeat(40),
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_060_000,
          exitCode: 0,
        },
        env: {
          CI_COMMIT_BRANCH: "main",
          CI_PIPELINE_EVENT: "manual",
          TEST_ENGINE_INGEST_URL: "https://test-engine.tailnet-1a49.ts.net/",
          TEST_ENGINE_INGEST_TOKEN: "secret-ingest-token",
          TEST_ENGINE_S3_ACCESS_KEY_ID: "ak-test",
          TEST_ENGINE_S3_SECRET_ACCESS_KEY: "sk-test",
          TEST_ENGINE_S3_ENDPOINT: "https://s3.example.test",
        },
        fetchImpl: fakeFetch,
      });

      expect(result).toEqual({
        skipped: false,
        s3Uploaded: true,
        ingestPosted: true,
        s3Prefix: "runs/555/verify-coverage-nightly",
        testCaseCount: 2,
        coverageWorkspaceCount: 2,
      });

      const putUrls = s3Puts.map((put) => put.url);
      expect(putUrls).toEqual([
        "https://s3.example.test/test-engine/runs/555/verify-coverage-nightly/manifest.json",
        "https://s3.example.test/test-engine/runs/555/verify-coverage-nightly/test-cases.json.gz",
        "https://s3.example.test/test-engine/runs/555/verify-coverage-nightly/junit/shepherdjerred__test-engine/vitest-1.xml.gz",
        "https://s3.example.test/test-engine/runs/555/verify-coverage-nightly/coverage/shepherdjerred__go-tool/go-1/coverage.out.gz",
        "https://s3.example.test/test-engine/runs/555/verify-coverage-nightly/coverage/shepherdjerred__test-engine/vitest-1/lcov.info.gz",
      ]);

      const ingestRequest = ingestRequests[0];
      expect(ingestRequest).toBeDefined();
      expect(ingestRequest?.url).toBe(
        "https://test-engine.tailnet-1a49.ts.net/api/ingest/run",
      );
      expect(ingestRequest?.authorization).toBe("Bearer secret-ingest-token");

      const parsedPayload = IngestRunPayloadSchema.parse(ingestRequest?.body);
      expect(parsedPayload.testClass).toBe("unit");
      expect(parsedPayload.trigger).toBe("nightly");
      expect(parsedPayload.coverageScope).toBe("unit");
      expect(parsedPayload.testCases).toHaveLength(2);
      expect(parsedPayload.coverage).toEqual([
        {
          workspace: "shepherdjerred__go-tool",
          format: "go",
          linesTotal: 6,
          linesCovered: 4,
          functionsTotal: 0,
          functionsCovered: 0,
          branchesTotal: 0,
          branchesCovered: 0,
          s3Key:
            "runs/555/verify-coverage-nightly/coverage/shepherdjerred__go-tool/go-1/coverage.out.gz",
        },
        {
          workspace: "@shepherdjerred/test-engine",
          format: "lcov",
          linesTotal: 3,
          linesCovered: 2,
          functionsTotal: 1,
          functionsCovered: 1,
          branchesTotal: 2,
          branchesCovered: 1,
          s3Key:
            "runs/555/verify-coverage-nightly/coverage/shepherdjerred__test-engine/vitest-1/lcov.info.gz",
        },
      ]);
    });
  });

  test("never throws when S3 or ingest endpoint fails", async () => {
    await withFixtureDir(async (root) => {
      await writeFixture(
        root,
        ".ci-reports/junit/pkg__a/vitest-1.xml",
        SAMPLE_JUNIT,
      );

      const result = await uploadToTestEngine({
        root,
        identity: {
          workflow: "verify",
          pipeline: "777",
          commit: "c".repeat(40),
          startedAt: 1_700_000_000_000,
          finishedAt: 1_700_000_001_000,
          exitCode: 0,
        },
        env: {
          TEST_ENGINE_INGEST_URL: "https://test-engine.invalid",
          TEST_ENGINE_S3_ACCESS_KEY_ID: "ak",
          TEST_ENGINE_S3_SECRET_ACCESS_KEY: "sk",
        },
        fetchImpl: failingFetch,
      });

      expect(result).toEqual({
        skipped: false,
        s3Uploaded: false,
        ingestPosted: false,
        s3Prefix: null,
        testCaseCount: 2,
        coverageWorkspaceCount: 0,
      });
    });
  });
});
