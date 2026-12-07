/**
 * Tests for report-run chart PNG archival, using aws-sdk-client-mock.
 * Environment setup (S3_BUCKET_NAME) is handled by test-setup.ts.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type * as SentryModule from "@sentry/bun";
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { mockClient } from "aws-sdk-client-mock";
import { z } from "zod";
import { VisualizationSnapshotSchema } from "@scout-for-lol/data";

const sentryMocks = vi.hoisted(() => ({
  captureException: vi.fn(),
}));

vi.mock("@sentry/bun", async (importOriginal) => ({
  ...(await importOriginal<typeof SentryModule>()),
  captureException: sentryMocks.captureException,
}));

const { isTransientS3Error } = await import("#src/storage/s3-client.ts");
const {
  loadReportRunVisualization,
  loadReportRunImage,
  saveReportRunVisualization,
  saveReportRunImage,
} = await import("#src/storage/s3-report-run.ts");

const s3Mock = mockClient(S3Client);

const PutObjectCommandSchema = z.object({
  input: z.object({
    Bucket: z.string(),
    Key: z.string(),
    ContentType: z.string(),
  }),
});

beforeEach(() => {
  Bun.env["S3_BUCKET_NAME"] = "test-bucket";
  s3Mock.reset();
  sentryMocks.captureException.mockClear();
});

afterEach(() => {
  s3Mock.reset();
});

describe("saveReportRunImage", () => {
  test("uploads PNG under reports/report-{reportId}/runs/{runId}.png and returns the key", async () => {
    s3Mock
      .on(PutObjectCommand)
      .resolves({ $metadata: { httpStatusCode: 200 } });

    const key = await saveReportRunImage(7, 42, Buffer.from("fake-png"));

    expect(key).toBe("reports/report-7/runs/42.png");
    expect(s3Mock.calls().length).toBe(1);
    const command = PutObjectCommandSchema.parse(s3Mock.call(0)?.args?.[0]);
    expect(command.input.Bucket).toBe("test-bucket");
    expect(command.input.Key).toBe("reports/report-7/runs/42.png");
    expect(command.input.ContentType).toBe("image/png");
  });

  test("returns null (not an error) when the S3 upload throws", async () => {
    s3Mock.on(PutObjectCommand).rejects(new Error("S3 network error"));

    const key = await saveReportRunImage(7, 42, Buffer.from("fake-png"));

    expect(key).toBeNull();
  });
});

describe("loadReportRunImage", () => {
  test("returns null (not an error) when the object does not exist", async () => {
    s3Mock
      .on(GetObjectCommand)
      .rejects(Object.assign(new Error("missing"), { name: "NoSuchKey" }));

    const result = await loadReportRunImage(7, 42);

    expect(result).toBeNull();
  });
});

describe("isTransientS3Error", () => {
  test("recognizes transient S3 error names, network codes, and nested causes up to depth 3", () => {
    expect(
      isTransientS3Error(
        Object.assign(
          new Error("@smithy/node-http-handler - connection timeout 3000ms"),
          { name: "TimeoutError" },
        ),
      ),
    ).toBe(true);
    expect(
      isTransientS3Error(
        Object.assign(new Error("dns"), { code: "EAI_AGAIN" }),
      ),
    ).toBe(true);
    expect(
      isTransientS3Error(
        new Error("outer", {
          cause: new Error("mid", {
            cause: new Error("inner", {
              cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
            }),
          }),
        }),
      ),
    ).toBe(true);
    expect(
      isTransientS3Error(
        new Error("d0", {
          cause: new Error("d1", {
            cause: new Error("d2", {
              cause: new Error("d3", {
                cause: Object.assign(new Error("d4"), { code: "ECONNRESET" }),
              }),
            }),
          }),
        }),
      ),
    ).toBe(false);
    expect(isTransientS3Error(new Error("AccessDenied"))).toBe(false);
    expect(isTransientS3Error(null)).toBe(false);
  });
});

function sampleSnapshot() {
  return VisualizationSnapshotSchema.parse({
    version: 1,
    generatedAt: "2026-08-08T00:00:00.000Z",
    kind: "TABLE",
    title: null,
    temporal: null,
    bucket: null,
    display: {
      theme: null,
      palette: null,
      smooth: false,
      stack: "none",
      rollingWindow: null,
      cumulative: false,
      sparkline: false,
    },
    series: [],
    annotations: [],
    trends: [],
  });
}

describe("saveReportRunVisualization", () => {
  test("propagates a non-transient archive upload failure and reports to Sentry", async () => {
    const error = new Error("S3 access denied");
    s3Mock.on(PutObjectCommand).rejects(error);

    await expect(
      saveReportRunVisualization(7, 42, sampleSnapshot()),
    ).rejects.toThrow("S3 access denied");
    expect(sentryMocks.captureException).toHaveBeenCalledOnce();
    expect(sentryMocks.captureException).toHaveBeenCalledWith(error, {
      tags: {
        source: "s3-report-run-visualization-upload",
        reportId: "7",
        runId: "42",
      },
    });
  });

  test("re-throws a transient TimeoutError without calling Sentry.captureException", async () => {
    const timeoutError = Object.assign(
      new Error("@smithy/node-http-handler - connection timeout 3000ms"),
      { name: "TimeoutError" },
    );
    s3Mock.on(PutObjectCommand).rejects(timeoutError);

    await expect(
      saveReportRunVisualization(7, 42, sampleSnapshot()),
    ).rejects.toThrow("connection timeout 3000ms");
    expect(sentryMocks.captureException).not.toHaveBeenCalled();
  });
});

describe("loadReportRunVisualization", () => {
  test("loads the persisted artifact key instead of deriving one", async () => {
    const snapshot = VisualizationSnapshotSchema.parse({
      version: 1,
      generatedAt: "2026-08-08T00:00:00.000Z",
      kind: "TABLE",
      title: null,
      temporal: null,
      bucket: null,
      display: {
        theme: null,
        palette: null,
        smooth: false,
        stack: "none",
        rollingWindow: null,
        cumulative: false,
        sparkline: false,
      },
      series: [],
      annotations: [],
      trends: [],
    });
    const key = "reports/version-2/custom-visualization.json";
    s3Mock.on(GetObjectCommand).callsFake(() => ({
      Body: {
        transformToString: () => Promise.resolve(JSON.stringify(snapshot)),
      },
      $metadata: {},
    }));

    expect(await loadReportRunVisualization(key)).toEqual(snapshot);
    expect(s3Mock.commandCall(0, GetObjectCommand)?.args[0].input.Key).toBe(
      key,
    );
  });
});
