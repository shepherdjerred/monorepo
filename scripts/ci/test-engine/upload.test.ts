import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { IngestRunPayloadSchema } from "../../../packages/test-engine/src/shared/ingest-schema.ts";
import type { TestEngineFetch } from "../../lib/ci/test-engine-s3.ts";
import { runUploadCli } from "./upload.ts";

describe("upload-test-engine CLI", () => {
  test("uploads local JUnit and coverage from custom directories with trigger=local", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "upload-cli-test-"));
    try {
      const junitDir = path.join(
        temp,
        "my-junit",
        "shepherdjerred__test-engine",
      );
      const covDir = path.join(temp, "my-cov", "shepherdjerred__test-engine");
      await mkdir(junitDir, { recursive: true });
      await mkdir(covDir, { recursive: true });
      await Bun.write(
        path.join(junitDir, "vitest-browser.xml"),
        `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="@shepherdjerred/test-engine::app" tests="1" failures="0" time="0.5">
    <testcase classname="@shepherdjerred/test-engine::app" name="renders overview" time="0.5"/>
  </testsuite>
</testsuites>`,
      );
      await Bun.write(
        path.join(covDir, "lcov.info"),
        "SF:src/app.tsx\nLF:10\nLH:8\nFNF:2\nFNH:2\nBRF:4\nBRH:3\nend_of_record\n",
      );

      let postedBody: string | undefined;
      const fetchImpl: TestEngineFetch = async (_input, init) => {
        postedBody = typeof init?.body === "string" ? init.body : undefined;
        return Response.json({ runId: "run-1" }, { status: 201 });
      };

      const lines: string[] = [];
      const code = await runUploadCli({
        args: [
          "--workflow",
          "local-browser",
          "--class",
          "browser",
          "--junit-dir",
          path.join(temp, "my-junit"),
          "--coverage-dir",
          path.join(temp, "my-cov"),
          "--coverage-scope",
          "browser",
          "--duration-ms",
          "1500",
          "--root",
          temp,
        ],
        env: {
          TEST_ENGINE_INGEST_URL: "https://tests.tailnet-1a49.ts.net",
          TEST_ENGINE_INGEST_TOKEN: "tok",
          CI_COMMIT_SHA: "d".repeat(40),
          CI_COMMIT_BRANCH: "feat/local",
        },
        fetchImpl,
        stdout: (line) => lines.push(line),
      });

      expect(code).toBe(0);
      expect(postedBody).toBeDefined();
      const parsed = IngestRunPayloadSchema.parse(
        JSON.parse(postedBody ?? "{}"),
      );
      expect(parsed.workflow).toBe("local-browser");
      expect(parsed.testClass).toBe("browser");
      expect(parsed.trigger).toBe("local");
      expect(parsed.event).toBe("local");
      expect(parsed.coverageScope).toBe("browser");
      expect(parsed.testCases).toHaveLength(1);
      expect(parsed.coverage).toHaveLength(1);
      expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
        skipped: false,
        ingestPosted: true,
        testCaseCount: 1,
        coverageWorkspaceCount: 1,
      });
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  test("uploads an eval payload read from stdin via --eval -", async () => {
    let postedUrl: string | undefined;
    let postedBody: string | undefined;
    const fetchImpl: TestEngineFetch = async (input, init) => {
      postedUrl = typeof input === "string" ? input : input.url;
      postedBody = typeof init?.body === "string" ? init.body : undefined;
      return Response.json({ evalRunId: "eval-99" }, { status: 201 });
    };
    const lines: string[] = [];
    const code = await runUploadCli({
      args: ["--eval", "-"],
      stdinText: JSON.stringify({
        suite: "mc-harness",
        workspace: "@shepherdjerred/mc-harness",
        cadence: "manual",
        target: "codex/gpt-5",
        commitSha: "e".repeat(40),
        branch: "main",
        status: "passed",
        primaryMetricName: "task_pass_rate",
        primaryMetricValue: 1,
        primaryMetricUnit: "ratio",
        durationMs: 25_000,
        startedAt: "2026-12-15T06:00:00.000Z",
      }),
      env: {
        TEST_ENGINE_INGEST_URL: "https://tests.tailnet-1a49.ts.net",
        TEST_ENGINE_INGEST_TOKEN: "tok",
      },
      fetchImpl,
      stdout: (line) => lines.push(line),
    });

    expect(code).toBe(0);
    expect(postedUrl).toBe("https://tests.tailnet-1a49.ts.net/api/ingest/eval");
    expect(JSON.parse(postedBody ?? "{}")).toMatchObject({
      suite: "mc-harness",
      cadence: "manual",
      primaryMetricValue: 1,
    });
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      skipped: false,
      ingestPosted: true,
      evalRunId: "eval-99",
    });
  });
});
