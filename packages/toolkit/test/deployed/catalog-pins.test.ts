import { test, expect, describe } from "vitest";
import { parseCatalogPins } from "#lib/deployed/catalog-pins.ts";

function entry(name: string, value: string, artifactType = "image") {
  return {
    name,
    value,
    category: name.startsWith("shepherdjerred/")
      ? "internal-image"
      : "upstream",
    artifactType,
    management: { managed: false },
  };
}

const SAMPLE = JSON.stringify({
  $schema: "./schema.json",
  schemaVersion: 1,
  entries: [
    entry("argo-cd", "9.5.14", "helm-chart"),
    entry(
      "shepherdjerred/streambot",
      "2.0.0-3637@sha256:7b7dcd2c5d50dfdd44a961cfe07af01425189b7feb1f3761f04af769bfbbd554",
    ),
    entry(
      "shepherdjerred/scout-for-lol/beta",
      "2.0.0-3637@sha256:d654e23855cab9719befb2952fb9c6c042f403c825f187c5af47d61561c3a06c",
    ),
    entry(
      "shepherdjerred/scout-for-lol/prod",
      "2.0.0-2985@sha256:8b66f27b0daaff642a2ac838e838e8f8ccd64a21e2f9e09fb69730c1bbf8ff36",
    ),
    entry(
      "redlib/redlib",
      "latest@sha256:e6647a94d553bf3f7c95c53fc6d9da5785e6c278d9002e99ea32abdb5e3c513a",
    ),
  ],
});

describe("parseCatalogPins", () => {
  test("extracts only first-party 2.0.0-<build> pins", () => {
    const pins = parseCatalogPins(SAMPLE);
    expect([...pins.keys()].toSorted()).toEqual([
      "shepherdjerred/scout-for-lol/beta",
      "shepherdjerred/scout-for-lol/prod",
      "shepherdjerred/streambot",
    ]);
  });

  test("parses build number and digest", () => {
    const pins = parseCatalogPins(SAMPLE);
    const beta = pins.get("shepherdjerred/scout-for-lol/beta");
    expect(beta?.build).toBe(3637);
    expect(beta?.tag).toBe("2.0.0-3637");
    expect(beta?.digest).toBe(
      "sha256:d654e23855cab9719befb2952fb9c6c042f403c825f187c5af47d61561c3a06c",
    );
  });

  test("ignores third-party (redlib, helm charts)", () => {
    const pins = parseCatalogPins(SAMPLE);
    expect(pins.has("redlib/redlib")).toBe(false);
    expect(pins.has("argo-cd")).toBe(false);
  });

  test("rejects text that is not a valid catalog", () => {
    expect(() => parseCatalogPins("{}")).toThrow();
  });

  test("does not turn a declared unpublished image into a published release", () => {
    const catalog = JSON.stringify({
      $schema: "./schema.json",
      schemaVersion: 1,
      entries: [
        entry("shepherdjerred/arcade", `0.0.0@sha256:${"0".repeat(64)}`),
      ],
    });
    expect(parseCatalogPins(catalog).has("shepherdjerred/arcade")).toBe(false);
  });
});
