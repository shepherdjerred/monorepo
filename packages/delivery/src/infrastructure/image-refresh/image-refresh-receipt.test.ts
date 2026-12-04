import { expect, test } from "vitest";
import {
  parseImageRefreshReceiptLog,
  validateImageRefreshReceipt,
} from "./image-refresh-receipt.ts";

test("extracts exactly one bounded receipt line", () => {
  expect(
    parseImageRefreshReceiptLog(
      'other output\nDELIVERY_JOB_RESULT_V1={"id":1}\n',
    ),
  ).toEqual({ id: 1 });
  expect(() => parseImageRefreshReceiptLog("other output")).toThrow(
    "exactly one",
  );
  expect(() =>
    parseImageRefreshReceiptLog(
      "DELIVERY_JOB_RESULT_V1={}\nDELIVERY_JOB_RESULT_V1={}\n",
    ),
  ).toThrow("exactly one");
  expect(() => parseImageRefreshReceiptLog("DELIVERY_JOB_RESULT_V1={")).toThrow(
    "invalid JSON",
  );
  expect(() =>
    parseImageRefreshReceiptLog(
      `DELIVERY_JOB_RESULT_V1=${"a".repeat(1024 * 1024 + 1)}`,
    ),
  ).toThrow("size limit");
});

test("requires a unique exact-digest scan for every fresh image", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const revision = "a".repeat(40);
  const digest = `sha256:${"b".repeat(64)}`;
  const expected = {
    requestId: id,
    sourceRevision: revision,
    targets: ["delivery"],
    originalArtifacts: [],
  };
  const scan = {
    image: "shepherdjerred/delivery",
    digest,
    platform: "linux/amd64",
    osDetected: false,
    high: 0,
    critical: 0,
  };
  const receipt = {
    requestId: id,
    sourceRevision: revision,
    targets: ["delivery"],
    digests: { "shepherdjerred/delivery": digest },
    retained: [],
    osScans: [scan],
  };
  expect(
    validateImageRefreshReceipt(receipt, expected).osScans[0]?.osDetected,
  ).toBe(false);
  expect(() =>
    validateImageRefreshReceipt({ ...receipt, osScans: [] }, expected),
  ).toThrow("coverage");
  expect(() =>
    validateImageRefreshReceipt(
      { ...receipt, osScans: [scan, scan] },
      expected,
    ),
  ).toThrow("unique");
  expect(() =>
    validateImageRefreshReceipt(
      {
        ...receipt,
        osScans: [{ ...scan, digest: `sha256:${"c".repeat(64)}` }],
      },
      expected,
    ),
  ).toThrow("digest");
  expect(() =>
    validateImageRefreshReceipt({ ...receipt, targets: ["other"] }, expected),
  ).toThrow("frozen");
});

test("requires a current scan even when image bytes are retained", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const revision = "a".repeat(40);
  const digest = `sha256:${"b".repeat(64)}`;
  const artifact = {
    id: "a",
    component: "image:delivery",
    serviceId: "delivery",
    kind: "image" as const,
    uri: "docker.io/shepherdjerred/delivery",
    digest,
    runtimeDigests: [],
    requires: {},
    version: "1",
    origin: { kind: "first-party" as const },
    buildId: "build",
    sourceRevision: revision,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const expected = {
    requestId: id,
    sourceRevision: revision,
    targets: ["delivery"],
    originalArtifacts: [artifact],
  };
  const receipt = {
    requestId: id,
    sourceRevision: revision,
    targets: ["delivery"],
    digests: {},
    retained: [artifact],
    osScans: [],
  };
  expect(() => validateImageRefreshReceipt(receipt, expected)).toThrow(
    "coverage",
  );
  expect(
    validateImageRefreshReceipt(
      {
        ...receipt,
        osScans: [
          {
            image: "shepherdjerred/delivery",
            digest,
            platform: "linux/amd64",
            osDetected: true,
            high: 1,
            critical: 0,
          },
        ],
      },
      expected,
    ).osScans,
  ).toHaveLength(1);
});
