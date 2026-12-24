import { afterEach, describe, expect, test, vi } from "vitest";
import { IngestEvalPayloadSchema } from "../../../packages/test-engine/src/shared/ingest-schema.ts";
import type { TestEngineFetch } from "./test-engine-s3.ts";
import { uploadEvalToTestEngine } from "./test-engine-eval-upload.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("uploadEvalToTestEngine", () => {
  test("skips cleanly when neither ingest URL nor S3 credentials are configured", async () => {
    let called = false;
    const fetchImpl: TestEngineFetch = async () => {
      called = true;
      return new Response("ok", { status: 200 });
    };
    const result = await uploadEvalToTestEngine({
      payload: {
        suite: "scout-lane-priors",
        workspace: "@scout-for-lol/data",
        cadence: "scheduled",
        commitSha: "a".repeat(40),
        branch: "main",
        status: "passed",
        primaryMetricName: "participant_accuracy",
        primaryMetricValue: 0.983,
        primaryMetricUnit: "ratio",
        primaryThreshold: 0.95,
        durationMs: 1200,
        startedAt: "2026-12-15T06:00:00.000Z",
      },
      env: {},
      fetchImpl,
    });
    expect(result).toEqual({
      skipped: true,
      s3Uploaded: false,
      ingestPosted: false,
      s3Prefix: null,
      evalRunId: undefined,
    });
    expect(called).toBe(false);
  });

  test("uploads gzipped raw artifact to S3 and POSTs schema-valid payload to /api/ingest/eval", async () => {
    const requests: {
      url: string;
      method: string;
      auth: string | null;
      body: string;
    }[] = [];
    const fetchImpl: TestEngineFetch = async (input, init) => {
      if (input instanceof Request) {
        const bytes = new Uint8Array(await input.arrayBuffer());
        const decompressed = Buffer.from(Bun.gunzipSync(bytes)).toString(
          "utf8",
        );
        requests.push({
          url: input.url,
          method: input.method,
          auth: input.headers.get("authorization"),
          body: decompressed,
        });
        return new Response("", { status: 200 });
      }
      const headers = new Headers(init?.headers);
      requests.push({
        url: input,
        method: init?.method ?? "GET",
        auth: headers.get("authorization"),
        body: typeof init?.body === "string" ? init.body : "",
      });
      return Response.json({ evalRunId: "eval-123" }, { status: 201 });
    };

    const result = await uploadEvalToTestEngine({
      payload: {
        suite: "scout-lane-priors",
        workspace: "@scout-for-lol/data",
        cadence: "scheduled",
        target: "holdout-100",
        commitSha: "b".repeat(40),
        branch: "main",
        status: "passed",
        primaryMetricName: "participant_accuracy",
        primaryMetricValue: 0.983,
        primaryMetricUnit: "ratio",
        primaryThreshold: 0.95,
        durationMs: 4200,
        startedAt: "2026-12-15T06:00:00.000Z",
        metrics: [
          {
            name: "lane.top",
            value: 0.97,
            unit: "ratio",
            threshold: 0.95,
            comparator: "gte",
            passed: true,
          },
        ],
        cases: [
          {
            caseName: "lane:top",
            status: "passed",
            score: 0.97,
            durationMs: 0,
            detail: "194/200",
          },
        ],
      },
      rawArtifactJson: JSON.stringify({ participantAccuracy: 0.983 }),
      rawArtifactFilename: "lane-priors.eval-report.json",
      env: {
        TEST_ENGINE_INGEST_URL:
          "http://test-engine.test-engine.svc.cluster.local:7420/",
        TEST_ENGINE_INGEST_TOKEN: "secret-token",
        TEST_ENGINE_S3_ACCESS_KEY_ID: "ak",
        TEST_ENGINE_S3_SECRET_ACCESS_KEY: "sk",
        TEST_ENGINE_S3_ENDPOINT: "http://s3.local:8333",
      },
      fetchImpl,
    });

    expect(result.skipped).toBe(false);
    expect(result.s3Uploaded).toBe(true);
    expect(result.ingestPosted).toBe(true);
    expect(result.evalRunId).toBe("eval-123");
    expect(result.s3Prefix).toBe(
      "evals/scout-lane-priors/20261215-060000Z-bbbbbbbbbbbb",
    );
    expect(requests).toHaveLength(2);
    expect(requests[0]?.method).toBe("PUT");
    expect(requests[0]?.url).toContain(
      "/test-engine/evals/scout-lane-priors/20261215-060000Z-bbbbbbbbbbbb/lane-priors.eval-report.json.gz",
    );
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      participantAccuracy: 0.983,
    });

    const ingestReq = requests[1];
    expect(ingestReq?.method).toBe("POST");
    expect(ingestReq?.url).toBe(
      "http://test-engine.test-engine.svc.cluster.local:7420/api/ingest/eval",
    );
    expect(ingestReq?.auth).toBe("Bearer secret-token");
    const validated = IngestEvalPayloadSchema.parse(
      JSON.parse(ingestReq?.body ?? "{}"),
    );
    expect(validated.suite).toBe("scout-lane-priors");
    expect(validated.s3Prefix).toBe(result.s3Prefix);
    expect(validated.metrics).toHaveLength(1);
    expect(validated.cases).toHaveLength(1);
  });
});

function captureErrors(): unknown[] {
  const logged: unknown[] = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    logged.push(line);
  });
  return logged;
}

describe("eval upload failures", () => {
  test.each<[string, TestEngineFetch, string, string]>([
    [
      "S3 and ingest refuse the credential",
      async (input) =>
        input instanceof Request
          ? new Response(
              "<Error><Code>AccessDenied</Code><Message>sk</Message></Error>",
              { status: 403 },
            )
          : new Response("secret-token", { status: 401 }),
      "authorization (HTTP 403 AccessDenied)",
      "authentication (HTTP 401)",
    ],
    [
      "nothing answers",
      async () => {
        throw Object.assign(new Error("secret-token"), {
          code: "ECONNREFUSED",
        });
      },
      "network (ECONNREFUSED)",
      "network (ECONNREFUSED)",
    ],
    [
      "S3 fails and the ingest body breaks off",
      async (input) =>
        input instanceof Request
          ? new Response("", { status: 500 })
          : new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(
                    Object.assign(new Error("secret-token"), {
                      code: "ECONNRESET",
                    }),
                  );
                },
              }),
              { status: 201 },
            ),
      "server response (HTTP 500)",
      "network (ECONNRESET)",
    ],
  ])(
    "logs why and never throws when %s",
    async (_name, fetchImpl, s3, ingest) => {
      const logged: unknown[] = [];
      vi.spyOn(console, "error").mockImplementation((line: unknown) => {
        logged.push(line);
      });
      const result = await uploadEvalToTestEngine({
        payload: {
          suite: "mc-harness",
          workspace: "@shepherdjerred/mc-harness",
          cadence: "manual",
          commitSha: "c".repeat(40),
          branch: "feature/eval",
          status: "failed",
          primaryMetricName: "task_pass_rate",
          primaryMetricValue: 0.5,
          durationMs: 1000,
          startedAt: "2026-12-15T06:00:00.000Z",
        },
        rawArtifactJson: "{}",
        env: {
          TEST_ENGINE_INGEST_URL: "https://tests.tailnet-1a49.ts.net",
          TEST_ENGINE_INGEST_TOKEN: "secret-token",
          TEST_ENGINE_S3_ACCESS_KEY_ID: "ak",
          TEST_ENGINE_S3_SECRET_ACCESS_KEY: "sk",
        },
        fetchImpl,
      });
      expect(logged).toEqual([
        `Test Engine eval S3 upload to s3://test-engine/evals/mc-harness/20261215-060000Z-cccccccccccc/ failed: ${s3}; continuing`,
        `Test Engine eval ingest POST to /api/ingest/eval failed: ${ingest}; continuing`,
      ]);
      expect(result).toEqual({
        skipped: false,
        s3Uploaded: false,
        ingestPosted: false,
        s3Prefix: null,
        evalRunId: undefined,
      });
    },
  );

  const payload = {
    suite: "mc-harness",
    workspace: "@shepherdjerred/mc-harness",
    cadence: "manual",
    commitSha: "c".repeat(40),
    branch: "feature/eval",
    status: "failed",
    primaryMetricName: "task_pass_rate",
    primaryMetricValue: 0.5,
    durationMs: 1000,
    startedAt: "2026-12-15T06:00:00.000Z",
  } as const;
  const credentials = {
    TEST_ENGINE_INGEST_TOKEN: "secret-token",
    TEST_ENGINE_S3_ACCESS_KEY_ID: "ak",
    TEST_ENGINE_S3_SECRET_ACCESS_KEY: "sk",
  };

  test("classifies malformed URLs as invalid data without echoing them", async () => {
    const logged = captureErrors();
    await uploadEvalToTestEngine({
      payload,
      rawArtifactJson: "{}",
      env: {
        ...credentials,
        TEST_ENGINE_INGEST_URL: "not a url secret-token",
        TEST_ENGINE_S3_ENDPOINT: "not a url secret-token",
      },
    });
    expect(logged).toEqual([
      "Test Engine eval S3 upload to s3://test-engine/evals/mc-harness/20261215-060000Z-cccccccccccc/ failed: invalid data (malformed URL (ERR_INVALID_URL)); continuing",
      "Test Engine eval ingest POST to /api/ingest/eval failed: invalid data (malformed URL (ERR_INVALID_URL)); continuing",
    ]);
  });

  test("keeps the status when a response body has already failed", async () => {
    const logged = captureErrors();
    const result = await uploadEvalToTestEngine({
      payload,
      rawArtifactJson: "{}",
      env: {
        ...credentials,
        TEST_ENGINE_INGEST_URL: "https://tests.tailnet-1a49.ts.net",
      },
      fetchImpl: async (input) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("secret-token"));
            },
          }),
          { status: input instanceof Request ? 200 : 401 },
        ),
    });
    expect(logged).toEqual([
      "Test Engine eval ingest POST to /api/ingest/eval failed: authentication (HTTP 401); continuing",
    ]);
    expect(result).toMatchObject({ s3Uploaded: true, ingestPosted: false });
  });
});
