import { expect, test } from "vitest";
import { imageScanReferences } from "./image-scan-inventory.ts";

test("scan inventory uses immutable first-party digests in deterministic order", () => {
  const digest = `sha256:${"a".repeat(64)}`;
  expect(
    imageScanReferences(
      JSON.stringify({
        "shepherdjerred/z": digest,
        "shepherdjerred/a": digest,
      }),
    ),
  ).toEqual([
    `docker.io/shepherdjerred/a@${digest}`,
    `docker.io/shepherdjerred/z@${digest}`,
  ]);
  expect(imageScanReferences("{}")).toEqual([]);
});

test("scan inventory rejects mutable or foreign image references", () => {
  expect(() =>
    imageScanReferences(JSON.stringify({ "shepherdjerred/a": "latest" })),
  ).toThrow();
  expect(() =>
    imageScanReferences(
      JSON.stringify({ "foreign/a": `sha256:${"a".repeat(64)}` }),
    ),
  ).toThrow();
});
