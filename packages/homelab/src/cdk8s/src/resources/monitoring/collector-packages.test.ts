import { describe, expect, test } from "vitest";
import { App, Chart } from "cdk8s";
import { z } from "zod";
import { createNvmeMetricsMonitoring } from "./nvme-metrics.ts";
import { createSmartctlMonitoring } from "./smartctl.ts";
import { createZfsSnapshotsMonitoring } from "./zfs-snapshots.ts";
import { createZfsZpoolMonitoring } from "./zfs-zpool.ts";

const DaemonSetSchema = z.looseObject({
  kind: z.literal("DaemonSet"),
  spec: z.looseObject({
    template: z.looseObject({
      spec: z.looseObject({
        containers: z
          .array(
            z.looseObject({
              image: z.string(),
              args: z.array(z.string()),
            }),
          )
          .length(1),
      }),
    }),
  }),
});

const collectors = [
  ["smartctl", createSmartctlMonitoring],
  ["nvme-metrics", createNvmeMetricsMonitoring],
  ["zfs-snapshots", createZfsSnapshotsMonitoring],
  ["zfs-zpool", createZfsZpoolMonitoring],
] as const;

/**
 * The `apk add` lines the collectors still run at pod start. Alpine keeps only
 * the newest build of a package, so exact apk pins would crash-loop these
 * privileged pods; the durable fix is a baked collector image (AI-1725). When
 * that lands this set shrinks to empty and the test then forbids any `apk add`.
 */
const EXPECTED_APK_ADD_LINES: Record<string, readonly string[]> = {
  smartctl: ["apk add --no-cache smartmontools bash || exit 1"],
  "nvme-metrics": ["apk add --no-cache nvme-cli || exit 1"],
  "zfs-snapshots": ["apk add --no-cache zfs || exit 1"],
  "zfs-zpool": ["apk add --no-cache zfs bash || exit 1"],
};

function isDigestPinned(image: string): boolean {
  return /@sha256:[0-9a-f]{64}$/.test(image);
}

function installLines(script: string, command: "apk add" | "pip install") {
  return script
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith(`${command} `));
}

/** Packages on `pip install` lines that lack an exact `==` version. */
function unpinnedPipPackages(script: string): string[] {
  return installLines(script, "pip install").flatMap((line) =>
    line
      .replace(/^pip install /, "")
      .replace(/ \|\|.*$/, "")
      .split(/\s+/)
      .filter((token) => !token.startsWith("-"))
      .filter((token) => !/^[\w.-]+==\d[\w.]*$/.test(token)),
  );
}

async function renderContainer(create: (chart: Chart) => Promise<unknown>) {
  const chart = new Chart(new App(), "test");
  await create(chart);
  const daemonSets = chart
    .toJson()
    .filter((manifest: { kind: string }) => manifest.kind === "DaemonSet")
    .map((manifest: unknown) => DaemonSetSchema.parse(manifest));
  expect(daemonSets).toHaveLength(1);
  const container = daemonSets[0]?.spec.template.spec.containers[0];
  if (container === undefined) {
    throw new Error("collector rendered no container");
  }
  return { image: container.image, script: container.args.join("\n") };
}

describe("collector pod-start installs", () => {
  test.each(collectors)(
    "%s pins its image by digest",
    async (_name, create) => {
      const { image } = await renderContainer(create);
      expect(isDigestPinned(image)).toBe(true);
    },
  );

  test.each(collectors)(
    "%s pins every pip package to an exact version",
    async (_name, create) => {
      const { script } = await renderContainer(create);
      expect(unpinnedPipPackages(script)).toEqual([]);
    },
  );

  test.each(collectors)(
    "%s runs only the expected apk add lines",
    async (name, create) => {
      const { script } = await renderContainer(create);
      expect(installLines(script, "apk add")).toEqual(
        EXPECTED_APK_ADD_LINES[name],
      );
    },
  );

  test("the pip checks reject an unpinned or range-pinned install", () => {
    expect(
      unpinnedPipPackages("pip install prometheus_client || exit 1"),
    ).toEqual(["prometheus_client"]);
    expect(
      unpinnedPipPackages("pip install prometheus_client>=0.26 || exit 1"),
    ).toEqual(["prometheus_client>=0.26"]);
    expect(
      unpinnedPipPackages("pip install prometheus_client==0.26.0 || exit 1"),
    ).toEqual([]);
  });

  test("the digest check rejects an image without a digest", () => {
    expect(isDigestPinned("docker.io/library/python:3.15-alpine")).toBe(false);
    expect(
      isDigestPinned(
        `docker.io/library/python:3.15-alpine@sha256:${"0".repeat(64)}`,
      ),
    ).toBe(true);
  });
});
