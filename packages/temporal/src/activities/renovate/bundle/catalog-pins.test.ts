import type { RenovateTarget } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { describe, expect, test } from "vitest";

import { expectedVersionCatalog } from "./catalog-pins.ts";
import { actualPinFile, expectedPinFile } from "./pins.ts";

const filePath = "packages/version-catalog/src/catalog.json";
const oldDigest =
  "sha256:d3c53deb09f6b8fffd1476c7154da538394193955d1e909f3b126068102fb7cf";
const newDigest =
  "sha256:7ca2e262712700ae28ca5b32f9cebf1168e3ea3bfcd97a8da6e040f5ca6227a5";
const image = {
  name: "linuxserver/tautulli",
  category: "upstream",
  artifactType: "image",
  management: {
    managed: true,
    datasource: "docker",
    registryUrl: "https://ghcr.io",
    versioning: "docker",
  },
  value: `2.18.2@${oldDigest}`,
  notes: ["Keep catalog metadata and unrelated entries intact."],
};
const source = {
  name: "adyanth/cloudflare-operator",
  category: "upstream",
  artifactType: "source",
  management: {
    managed: true,
    datasource: "github-releases",
    versioning: "semver",
  },
  value: "v0.13.0",
};

function catalog(entries: readonly unknown[]) {
  return {
    $schema: "./schema.json",
    schemaVersion: 1,
    entries,
  };
}

function dockerTarget(overrides: Partial<RenovateTarget> = {}): RenovateTarget {
  return {
    manager: "custom.regex",
    datasource: "docker",
    packageName: image.name,
    lookupName: image.name,
    filePath,
    currentValue: "2.18.2",
    currentVersion: "2.18.2",
    targetValue: "2.18.2",
    targetVersion: null,
    currentDigest: oldDigest,
    digest: newDigest,
    ...overrides,
  };
}

describe("exact catalog pins", () => {
  test("applies digest-only and version-only proposals by entry identity", () => {
    const before = catalog([image, source]);
    const output = expectedVersionCatalog(JSON.stringify(before, null, 2), [
      dockerTarget(),
      dockerTarget({
        datasource: "github-releases",
        packageName: source.name,
        lookupName: source.name,
        currentValue: "v0.13.0",
        currentVersion: "v0.13.0",
        targetValue: "v0.14.0",
        targetVersion: "v0.14.0",
        currentDigest: null,
        digest: null,
      }),
    ]);
    expect(output).toEqual(
      catalog([
        { ...image, value: `2.18.2@${newDigest}` },
        { ...source, value: "v0.14.0" },
      ]),
    );
  });

  test("requires the upstream alias and both exact values for an OCI chart", () => {
    const chart = {
      ...image,
      name: "chart-alias",
      artifactType: "helm-chart",
      management: { ...image.management, packageName: "owner/chart" },
    };
    const before = JSON.stringify(catalog([chart]));
    const target = dockerTarget({
      packageName: "chart-alias",
      lookupName: "owner/chart",
      targetValue: "2.19.0",
      targetVersion: "2.19.0",
    });
    expect(expectedVersionCatalog(before, [target])).toEqual(
      catalog([{ ...chart, value: `2.19.0@${newDigest}` }]),
    );
    expect(
      expectedVersionCatalog(before, [
        { ...target, lookupName: "other/chart" },
      ]),
    ).toBeUndefined();
  });

  test("compares the complete catalog at the exact manifest path", () => {
    const before = JSON.stringify(catalog([image, source]));
    const proposedImage = { ...image, value: `2.18.2@${newDigest}` };
    const after = JSON.stringify(catalog([proposedImage, source]), null, 2);
    const expected = expectedPinFile(filePath, before, [dockerTarget()]);

    expect(expected).toBeDefined();
    expect(actualPinFile(filePath, after)).toBe(expected);
    expect(
      actualPinFile(
        filePath,
        JSON.stringify(
          catalog([proposedImage, { ...source, value: "v0.20.0" }]),
        ),
      ),
    ).not.toBe(expected);
    expect(
      expectedPinFile("fixture/catalog.json", before, [dockerTarget()]),
    ).toBeUndefined();
  });

  test.each([
    { currentValue: "2.18.1" },
    { currentDigest: newDigest },
    { digest: null },
    { digest: oldDigest },
    { digest: newDigest.slice("sha256:".length) },
    { datasource: "helm" },
  ])("holds exact pin mismatches and no-op proposals (%o)", (overrides) => {
    const before = JSON.stringify(catalog([image]));
    expect(
      expectedVersionCatalog(before, [dockerTarget(overrides)]),
    ).toBeUndefined();
  });

  test("rejects duplicate catalog entries and competing targets", () => {
    const repeated = JSON.stringify(catalog([image, image]));
    expect(expectedVersionCatalog(repeated, [dockerTarget()])).toBeUndefined();
    const before = JSON.stringify(catalog([image]));
    expect(
      expectedVersionCatalog(before, [
        dockerTarget(),
        dockerTarget({
          currentDigest: newDigest,
          targetValue: "2.19.0",
          digest: oldDigest,
        }),
      ]),
    ).toBeUndefined();
  });

  test("holds unmanaged entries and Helm index checksums", () => {
    const unmanaged = { ...image, management: { managed: false } };
    expect(
      expectedVersionCatalog(JSON.stringify(catalog([unmanaged])), [
        dockerTarget(),
      ]),
    ).toBeUndefined();
    const chart = {
      ...image,
      name: "mc-router",
      artifactType: "helm-chart",
      management: { ...image.management, datasource: "helm" },
      value: "1.5.0",
    };
    expect(
      expectedVersionCatalog(
        JSON.stringify(catalog([{ ...chart, digest: oldDigest }])),
        [
          dockerTarget({
            datasource: "helm",
            packageName: chart.name,
            lookupName: chart.name,
            currentValue: chart.value,
            targetValue: "1.5.1",
            currentDigest: null,
            digest: null,
          }),
        ],
      ),
    ).toBeUndefined();
    expect(
      expectedVersionCatalog(JSON.stringify(catalog([chart])), [
        dockerTarget({
          datasource: "helm",
          packageName: chart.name,
          lookupName: chart.name,
          currentValue: "1.5.0",
          targetValue: "1.5.1",
          currentDigest: null,
          digest:
            "a1d4ec4ac31bc031b326261f31fd9f41771f77b99d8bdc5a5e61c0c2e8d73e10",
        }),
      ]),
    ).toBeUndefined();
  });
});
