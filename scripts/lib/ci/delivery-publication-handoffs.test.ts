import { expect, test } from "vitest";
import { readPublicationHandoffs } from "./delivery-publication-handoffs.ts";
import { buildPublications } from "../../ci/publish-delivery.ts";

const artifact = {
  id: "ci/1/42/trmnl-plugins",
  kind: "archive",
  component: "archive:trmnl-plugins",
  uri: `s3://delivery-artifacts/trmnl-plugins/${"a".repeat(64)}.json`,
  digest: `sha256:${"a".repeat(64)}`,
  version: "2.0.0-1000042",
  requires: { "image:trmnl-dashboard": `sha256:${"b".repeat(64)}` },
};
const publication = { serviceId: "trmnl-dashboard", artifact };
function handoffs(trmnl?: unknown) {
  return {
    optional: (key: string) =>
      Promise.resolve(
        key === "trmnl-plugin-artifacts" && trmnl !== undefined
          ? JSON.stringify(trmnl)
          : undefined,
      ),
    required: (key: string) =>
      Promise.resolve(key === "delivery-image-digests" ? "{}" : "[]"),
  };
}

test.each([false, true])(
  "TRMNL provenance handoff is optional and defaults to empty when absent (static=%s)",
  async (staticArchives) => {
    const absent = await readPublicationHandoffs(staticArchives, {
      optional: () => Promise.resolve(undefined),
      required: (key) => {
        if (key === "delivery-image-digests") return Promise.resolve("{}");
        if (
          key === "delivery-retained-image-artifacts" ||
          (staticArchives &&
            (key === "site-artifacts" || key === "scout-site-artifacts"))
        )
          return Promise.resolve("[]");
        throw new Error(`Unexpected required ${key}`);
      },
    });
    expect(absent.siteArtifacts).toEqual([]);
    const empty = await readPublicationHandoffs(staticArchives, handoffs([]));
    expect(empty.siteArtifacts).toEqual([]);
  },
);

test.each([false, true])(
  "TRMNL archive preserves its original producer and exact backend dependency (static=%s)",
  async (staticArchives) => {
    const input = await readPublicationHandoffs(
      staticArchives,
      handoffs([publication]),
    );
    const builds = await buildPublications(
      {
        ...input,
        sourceRevision: "c".repeat(40),
        ciUrl: "https://woodpecker.sjer.red/repos/1/pipeline/42",
        pipelineNumber: 42,
        repositoryId: 1,
        capturedAt: "2026-10-17T10:00:00.000Z",
      },
      {
        inspectImage: () => {
          throw new Error("No image was produced");
        },
        chartArtifact: () => {
          throw new Error("No chart was produced");
        },
      },
    );
    expect(builds).toHaveLength(1);
    expect(builds[0]?.serviceId).toBe("trmnl-dashboard");
    expect(builds[0]?.artifacts[0]).toMatchObject(artifact);
  },
);

test("retained charts are accepted only at the coordinated inventory revision", async () => {
  const retained = {
    name: "apps",
    revision: "2.0.0-1000030",
    digest: `sha256:${"a".repeat(64)}`,
    artifactId: "ci/1/30/chart/apps",
    contentFingerprint: `sha256:${"b".repeat(64)}`,
  };
  const read = (inventory: unknown) => ({
    optional: (key: string) =>
      Promise.resolve(
        key === "argocd-release-expected"
          ? JSON.stringify(inventory)
          : undefined,
      ),
    required: (key: string) =>
      Promise.resolve(
        key === "delivery-image-digests"
          ? "{}"
          : key === "delivery-chart-publications"
            ? JSON.stringify({
                schema: "delivery-chart-publications/v2",
                sourceRevision: "c".repeat(40),
                pipelineNumber: 42,
                repositoryId: 1,
                charts: [],
                retained: [retained],
              })
            : "[]",
      ),
  });
  // The inventory may pin charts this producer neither pushed nor retained.
  const result = await readPublicationHandoffs(
    false,
    read([
      { name: "apps", revision: retained.revision },
      { name: "arcade", revision: "2.0.0-1000029" },
    ]),
  );
  expect(result.retainedCharts).toEqual([retained]);
  expect(result.charts).toEqual([]);
  await expect(
    readPublicationHandoffs(
      false,
      read([{ name: "apps", revision: "2.0.0-1000042" }]),
    ),
  ).rejects.toThrow("Retained chart publication does not match");
  await expect(readPublicationHandoffs(false, read([]))).rejects.toThrow(
    "Retained chart publication does not match",
  );
});

test.each([
  { ...publication, serviceId: "static-sites" },
  { ...publication, artifact: { ...artifact, component: "archive:other" } },
  { ...publication, artifact: { ...artifact, requires: {} } },
  {
    ...publication,
    artifact: {
      ...artifact,
      uri: `s3://delivery-artifacts/trmnl-plugins/${"d".repeat(64)}.json`,
    },
  },
])(
  "TRMNL handoff rejects another owner, component, bytes, or missing backend: %j",
  async (invalid) => {
    await expect(
      readPublicationHandoffs(false, handoffs([invalid])),
    ).rejects.toThrow();
  },
);
