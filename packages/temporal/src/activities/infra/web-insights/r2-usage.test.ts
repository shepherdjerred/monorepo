import type { R2Analytics } from "@shepherdjerred/ops-clients/web-insights/edge-types.ts";
import { describe, expect, test } from "vitest";
import { summarizeR2Usage } from "./r2-usage.ts";

const firstBucket = {
  bucketName: "a",
  objectCount: 1,
  payloadSize: 70_000_000_000,
  metadataSize: 1,
  uploadCount: 0,
};

const analytics: R2Analytics = {
  storage: [
    firstBucket,
    {
      bucketName: "b",
      objectCount: 1,
      payloadSize: 30_000_000_000,
      metadataSize: 0,
      uploadCount: 0,
    },
  ],
  operations: [
    {
      bucketName: "a",
      actionType: "PutObject",
      actionStatus: "success",
      requests: 700_000,
      responseBytes: 0,
    },
    {
      bucketName: "b",
      actionType: "PutObject",
      actionStatus: "success",
      requests: 300_001,
      responseBytes: 0,
    },
    {
      bucketName: "b",
      actionType: "GetObject",
      actionStatus: "success",
      requests: 11_000_001,
      responseBytes: 42,
    },
    {
      bucketName: "b",
      actionType: "DeleteObject",
      actionStatus: "success",
      requests: 100,
      responseBytes: 0,
    },
    {
      bucketName: "b",
      actionType: "OtherAction",
      actionStatus: "success",
      requests: 10,
      responseBytes: 0,
    },
  ],
  bandwidth: [],
};

const buckets = [
  { name: "a", storageClass: "Standard" },
  { name: "b", storageClass: "Standard" },
];

describe("R2 Standard monthly estimate", () => {
  test("aggregates operations and applies free allowances and rounding at account level", () => {
    const result = summarizeR2Usage(
      analytics,
      buckets,
      new Date("2027-03-14T23:59:59Z"),
    );
    expect(result.operationsByBucket.get("a")).toEqual({
      a: 700_000,
      b: 0,
      free: 0,
      unclassified: 0,
    });
    expect(result.operationsByBucket.get("b")).toEqual({
      a: 300_001,
      b: 11_000_001,
      free: 100,
      unclassified: 10,
    });
    expect(result.monthlyCost).toBeCloseTo(6.585);
  });

  test("uses the new rate from March 15 for the existing subscription", () => {
    expect(
      summarizeR2Usage(analytics, buckets, new Date("2027-03-15T00:00:00Z"))
        .monthlyCost,
    ).toBeCloseTo(6.9035);
  });

  test("rejects possibly truncated results before publishing a spend estimate", () => {
    expect(() =>
      summarizeR2Usage(
        {
          ...analytics,
          storage: Array.from({ length: 100 }, () => firstBucket),
        },
        buckets,
        new Date("2027-03-15T00:00:00Z"),
      ),
    ).toThrow("reached the result limit");
  });

  test("preserves a reported zero and refuses missing storage for an active bucket", () => {
    const now = new Date("2027-03-15T00:00:00Z");
    const emptyBucket = {
      ...firstBucket,
      payloadSize: 0,
      metadataSize: 0,
      objectCount: 0,
    };
    const measured = { operations: [], storage: [emptyBucket], bandwidth: [] };
    expect(
      summarizeR2Usage(measured, buckets.slice(0, 1), now).monthlyCost,
    ).toBe(0);
    expect(() => summarizeR2Usage(measured, buckets, now)).toThrow(
      "missing storage",
    );
  });
});
