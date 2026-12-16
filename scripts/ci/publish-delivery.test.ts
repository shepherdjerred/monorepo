import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { ArtifactVersionSchema } from "@shepherdjerred/delivery/contract";
import type { FindQualifiedArtifact } from "@shepherdjerred/delivery/contract";
import {
  SERVICE_CATALOG,
  ServiceIndex,
} from "@shepherdjerred/ops-model/catalog.ts";
import {
  buildPublications,
  parsePublicationOptions,
} from "./publish-delivery.ts";
import {
  downloadChartArtifact,
  resolvePublishedChartArtifact,
} from "../lib/artifacts/published-chart-artifact.ts";
import { readPublicationHandoffs as readProducerHandoffs } from "../lib/ci/delivery-publication-handoffs.ts";
import { createRetryingDeliveryFetch } from "../lib/delivery/retry-fetch.ts";
import { publicationOwners } from "@shepherdjerred/ops-model/delivery-catalog/publication-owners.ts";
import { imageRuntimeDigests } from "../lib/ci/image-runtime-digests.ts";

const absentChartHandoffs = new Map<string, string>();

/** These fixtures exercise image/chart/site handoffs with empty retained image artifacts by default. */
function readPublicationHandoffs(
  staticArchives: boolean,
  read: NonNullable<Parameters<typeof readProducerHandoffs>[1]>,
) {
  return readProducerHandoffs(staticArchives, {
    optional: (key) => read.optional(key),
    required: (key) =>
      key === "delivery-retained-image-artifacts"
        ? Promise.resolve("[]")
        : read.required(key),
  });
}

const childDigest = `sha256:${"a".repeat(64)}`;
const fingerprint = `sha256:${"d".repeat(64)}`;
const index = JSON.stringify({
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.index.v1+json",
  manifests: [
    { digest: childDigest, platform: { architecture: "amd64", os: "linux" } },
    {
      digest: `sha256:${"b".repeat(64)}`,
      platform: { architecture: "unknown", os: "unknown" },
    },
  ],
});

const scoutReceipt = {
  serviceId: "scout-for-lol",
  artifact: {
    id: "ci/1/42/site/scout-frontend",
    component: "site:scout-frontend",
    kind: "archive",
    uri: "s3://delivery-artifacts/sites/scout-frontend/archive.tar",
    digest: childDigest,
    version: "build-42",
  },
};
const noChartReads = {
  inspectImage: async () => {
    throw new Error("unexpected image read");
  },
  chartArtifact: async () => {
    throw new Error("unexpected chart read");
  },
};

describe("explicit static archive publication", () => {
  test("strict options default to catalog-only and reject unknown inputs", () => {
    expect(parsePublicationOptions([])).toEqual({
      staticArchives: false,
    });
    expect(parsePublicationOptions(["--static-archives"])).toEqual({
      staticArchives: true,
    });
    expect(() => parsePublicationOptions(["--archives"])).toThrow();
    expect(() => parsePublicationOptions(["unexpected"])).toThrow();
  });

  test("catalog-only does not read static producer handoffs", async () => {
    const reads: string[] = [];
    const result = await readPublicationHandoffs(false, {
      required: async (key) => {
        reads.push(key);
        if (key === "delivery-chart-publications")
          return JSON.stringify(freshCharts);
        if (key !== "delivery-image-digests")
          throw new Error("Unexpected static producer dependency");
        return JSON.stringify({ "shepherdjerred/arcade": indexDigest });
      },
      optional: async (key) => {
        reads.push(key);
        return JSON.stringify([{ name: "arcade", revision: "2.0.0-42" }]);
      },
    });
    expect(reads).toEqual([
      "delivery-image-digests",
      "argocd-release-expected",
      "delivery-chart-publications",
    ]);
    expect(result.siteArtifacts).toEqual([]);
  });

  test.each(["site-artifacts", "scout-site-artifacts"])(
    "enabled archive publication requires the %s producer receipt",
    async (missing) => {
      await expect(
        readPublicationHandoffs(true, {
          required: async (key) => {
            if (key === missing) throw new Error(`Missing producer ${key}`);
            return key === "delivery-image-digests" ? "{}" : "[]";
          },
          optional: async (key) => absentChartHandoffs.get(key),
        }),
      ).rejects.toThrow(`Missing producer ${missing}`);
    },
  );

  test("an explicit producer no-op remains valid", async () => {
    const result = await readPublicationHandoffs(true, {
      required: async (key) => (key === "delivery-image-digests" ? "{}" : "[]"),
      optional: async (key) => absentChartHandoffs.get(key),
    });
    expect(result.siteArtifacts).toEqual([]);
  });

  test("matching archive producer receipts preserve the published artifact", async () => {
    const result = await readPublicationHandoffs(true, {
      required: async (key) =>
        key === "delivery-image-digests"
          ? "{}"
          : JSON.stringify([scoutReceipt]),
      optional: async (key) => absentChartHandoffs.get(key),
    });
    expect(result.siteArtifacts).toMatchObject([scoutReceipt]);
  });

  test("a Scout archive cannot disappear from the combined producer handoff", async () => {
    await expect(
      readPublicationHandoffs(true, {
        required: async (key) =>
          key === "delivery-image-digests"
            ? "{}"
            : key === "site-artifacts"
              ? "[]"
              : JSON.stringify([scoutReceipt]),
        optional: async (key) => absentChartHandoffs.get(key),
      }),
    ).rejects.toThrow("omitted or changed a Scout producer artifact");
  });
});
const indexDigest = `sha256:${createHash("sha256").update(index).digest("hex")}`;
const ci = {
  sourceRevision: "c".repeat(40),
  ciUrl: "https://woodpecker.sjer.red/repos/1/pipeline/42",
  pipelineNumber: 42,
  repositoryId: 1,
  capturedAt: "2026-10-16T00:00:00.000Z",
};
const freshCharts = {
  schema: "delivery-chart-publications/v2",
  sourceRevision: ci.sourceRevision,
  pipelineNumber: ci.pipelineNumber,
  repositoryId: ci.repositoryId,
  charts: [
    {
      name: "arcade",
      revision: "2.0.0-42",
      digest: childDigest,
      contentFingerprint: fingerprint,
    },
  ],
  retained: [],
};
const retainedApps = {
  name: "apps",
  revision: "2.0.0-1000030",
  digest: childDigest,
  artifactId: "ci/1/30/chart/apps",
  contentFingerprint: fingerprint,
};

test("retained release inventory is never republished as a fresh CI chart", async () => {
  const result = await readPublicationHandoffs(false, {
    required: async (key) =>
      key === "delivery-image-digests"
        ? "{}"
        : JSON.stringify({ ...freshCharts, charts: [] }),
    optional: async () =>
      JSON.stringify([{ name: "arcade", revision: "2.0.0-41" }]),
  });
  expect(result.charts).toEqual([]);
  expect(result.retainedCharts).toEqual([]);
  expect(result.chartPublication?.charts).toEqual([]);
});

test("a release inventory without its real chart producer receipt fails loudly", async () => {
  await expect(
    readPublicationHandoffs(false, {
      required: async (key) => {
        if (key === "delivery-image-digests") return "{}";
        throw new Error("missing actual chart publication");
      },
      optional: async () =>
        JSON.stringify([{ name: "arcade", revision: "2.0.0-41" }]),
    }),
  ).rejects.toThrow("missing actual chart publication");
});

test("a fresh chart must match the coordinated root inventory", async () => {
  await expect(
    readPublicationHandoffs(false, {
      required: async (key) =>
        key === "delivery-image-digests" ? "{}" : JSON.stringify(freshCharts),
      optional: async () =>
        JSON.stringify([{ name: "arcade", revision: "2.0.0-41" }]),
    }),
  ).rejects.toThrow("coordinated release inventory");
});

test("retained charts must match the coordinated root inventory revision", async () => {
  const handoffs = (inventory: unknown) => ({
    required: async (key: string) =>
      key === "delivery-image-digests"
        ? "{}"
        : JSON.stringify({
            ...freshCharts,
            charts: [],
            retained: [retainedApps],
          }),
    optional: async () => JSON.stringify(inventory),
  });
  const result = await readPublicationHandoffs(
    false,
    handoffs([
      { name: "apps", revision: retainedApps.revision },
      { name: "arcade", revision: "2.0.0-1000029" },
    ]),
  );
  expect(result.retainedCharts).toEqual([retainedApps]);
  expect(result.charts).toEqual([]);
  await expect(
    readPublicationHandoffs(
      false,
      handoffs([{ name: "apps", revision: "2.0.0-1000031" }]),
    ),
  ).rejects.toThrow("Retained chart publication does not match");
  await expect(
    readPublicationHandoffs(
      false,
      handoffs([{ name: "arcade", revision: "2.0.0-1000029" }]),
    ),
  ).rejects.toThrow("Retained chart publication does not match");
});

test("chart provenance cannot be moved to a later CI execution", async () => {
  await expect(
    buildPublications(
      {
        ...ci,
        pipelineNumber: 500,
        digests: {},
        charts: freshCharts.charts,
        chartPublication: freshCharts,
      },
      noChartReads,
    ),
  ).rejects.toThrow("another source or CI execution");
});

function coordinatedHandoffs(chart: string, revision: string) {
  return {
    required: async (key: string) =>
      key === "delivery-image-digests"
        ? "{}"
        : JSON.stringify({
            ...freshCharts,
            charts: [
              {
                name: chart,
                revision,
                digest: childDigest,
                contentFingerprint: fingerprint,
              },
            ],
          }),
    optional: async () =>
      JSON.stringify([{ name: "apps", revision: "2.0.0-1000042" }]),
  };
}

test("the full catalog publication preserves the smaller coordinated root inventory", async () => {
  const revision = "2.0.0-1000042";
  const charts = SERVICE_CATALOG.services.flatMap((service) =>
    [...new Set([...service.argoApps, ...service.charts])]
      .filter((name) => service.rootReleaseExclusions?.[name] !== "upstream")
      .map((name) => ({
        name,
        revision,
        digest: childDigest,
        contentFingerprint: fingerprint,
      })),
  );
  const rootInventory = new ServiceIndex(SERVICE_CATALOG)
    .rootReleaseCharts()
    .map(({ name }) => ({ name, revision }));
  const result = await readPublicationHandoffs(false, {
    required: async (key) =>
      key === "delivery-image-digests"
        ? "{}"
        : JSON.stringify({ ...freshCharts, charts }),
    optional: async () => JSON.stringify(rootInventory),
  });
  // Actual full publication includes delegated and inactive charts, not root selections.
  // The baseline and data-layer charts publish but stay out of the root
  // inventory: no root Application renders a baseline chart, and the two
  // data layers join together once transition rendering renders theirs. The
  // upstream-chart companions and the following charts (Velero's Schedules,
  // Kueue's queues and ArgoCD's tunnel) are owned now and publish once
  // transition rendering synthesizes them; none joins the root inventory.
  const helmRoot = fileURLToPath(
    new URL("../../packages/homelab/src/cdk8s/helm", import.meta.url),
  );
  const helmCharts = [
    ...new Bun.Glob("*/Chart.yaml").scanSync({ cwd: helmRoot }),
  ]
    .map((file) => file.slice(0, -"/Chart.yaml".length))
    .toSorted();
  expect(charts.length).toBeGreaterThan(0);
  expect(charts.map((chart) => chart.name).toSorted()).toEqual(helmCharts);
  const dataLayers = rootInventory.filter(({ name }) =>
    ["delivery-data", "temporal-data"].includes(name),
  ).length;
  expect([0, 2]).toContain(dataLayers);
  expect(rootInventory.length).toBeGreaterThan(0);
  expect(rootInventory.length).toBeLessThan(charts.length);
  const expectedRoot = new ServiceIndex(SERVICE_CATALOG)
    .rootReleaseCharts()
    .map(({ name }) => name)
    .toSorted();
  expect(rootInventory.map(({ name }) => name).toSorted()).toEqual(
    expectedRoot,
  );
  for (const name of Object.keys(SERVICE_CATALOG.deliveryDelegations ?? {})) {
    expect(rootInventory.map((chart) => chart.name)).not.toContain(name);
  }
  expect(result.charts).toEqual(charts);
  expect(result.rootInventory).toEqual(rootInventory);
});

test("explicitly inactive chart publication does not add root ownership", async () => {
  const result = await readPublicationHandoffs(
    false,
    coordinatedHandoffs("delivery", "2.0.0-1000042"),
  );
  expect(result.charts?.map((chart) => chart.name)).toEqual(["delivery"]);
  expect(result.rootInventory?.map((chart) => chart.name)).toEqual(["apps"]);
  await expect(
    readPublicationHandoffs(
      false,
      coordinatedHandoffs("woodpecker", "2.0.0-1000042"),
    ),
  ).rejects.toThrow("coordinated release inventory");
  await expect(
    readPublicationHandoffs(
      false,
      coordinatedHandoffs("apps", "2.0.0-1000043"),
    ),
  ).rejects.toThrow("coordinated release inventory");
});

test.each(["unknown-chart", "kueue", "constructor"])(
  "a missing %s chart is not a delegated or inactive publication",
  async (chart) => {
    await expect(
      readPublicationHandoffs(
        false,
        coordinatedHandoffs(chart, "2.0.0-1000042"),
      ),
    ).rejects.toThrow("coordinated release inventory");
  },
);

test.each([false, true])(
  "genuine CI retains the original acquired upstream chart without cloning it (new image: %s)",
  async (newImage) => {
    const original = ArtifactVersionSchema.parse({
      id: "upstream/minecraft/original",
      buildId: "upstream/minecraft/build",
      serviceId: "minecraft",
      component: "chart:minecraft",
      kind: "chart",
      uri: "https://chartmuseum.sjer.red/charts/minecraft-5.2.0.tgz",
      digest: childDigest,
      version: "5.2.0",
      sourceRevision: "a".repeat(40),
      createdAt: ci.capturedAt,
      origin: {
        kind: "upstream",
        repository: "https://itzg.github.io/minecraft-server-charts/",
        name: "minecraft",
        version: "5.2.0",
        checksum: childDigest,
      },
    });
    const [publication] = await buildPublications(
      {
        ...ci,
        digests: newImage
          ? { "shepherdjerred/the-storm-server": indexDigest }
          : {},
        charts: [],
        retainedArtifacts: [original],
      },
      {
        inspectImage: async () => index,
        chartArtifact: async () => {
          throw new Error("Retained archive is not republished");
        },
      },
    );
    expect(publication?.sourceRevision).toBe(ci.sourceRevision);
    expect(publication?.retainedArtifactIds).toEqual([original.id]);
    expect(
      publication?.artifacts.map((artifact) => artifact.component),
    ).toEqual(newImage ? ["image:the-storm-server"] : []);
    expect(original.sourceRevision).toBe("a".repeat(40));
    expect(original.buildId).toBe("upstream/minecraft/build");
  },
);

test("an unchanged chart becomes a retained reference of its owning service", async () => {
  const retainedArcade = {
    ...retainedApps,
    name: "arcade",
    artifactId: "ci/1/30/chart/arcade",
  };
  const publications = await buildPublications(
    {
      ...ci,
      digests: {},
      charts: [],
      retainedCharts: [retainedApps, retainedArcade],
    },
    noChartReads,
  );
  expect(
    publications.map((build) => [
      build.serviceId,
      build.artifacts,
      build.retainedArtifactIds,
    ]),
  ).toEqual([["arcade", [], [retainedArcade.artifactId]]]);
  await expect(
    buildPublications(
      {
        ...ci,
        digests: {},
        charts: [],
        retainedCharts: [{ ...retainedApps, name: "unregistered" }],
      },
      noChartReads,
    ),
  ).rejects.toThrow("first-party catalog owner");
  await expect(
    buildPublications(
      {
        ...ci,
        digests: {},
        charts: freshCharts.charts,
        retainedCharts: [retainedArcade],
      },
      {
        ...noChartReads,
        chartArtifact: async () => ({
          uri: "https://chartmuseum.sjer.red/charts/arcade-2.0.0-42.tgz",
          digest: childDigest,
        }),
      },
    ),
  ).rejects.toThrow("replace and retain the same component");
});

describe("archive retention by qualified bytes", () => {
  const requires = { "image:scout-for-lol": `sha256:${"e".repeat(64)}` };
  const receipt = {
    ...scoutReceipt,
    artifact: { ...scoutReceipt.artifact, requires },
  };
  const original = (overrides: Record<string, unknown> = {}) =>
    ArtifactVersionSchema.parse({
      id: "ci/1/30/site/scout-frontend",
      buildId: "ci/1/30/scout-for-lol",
      serviceId: "scout-for-lol",
      component: "site:scout-frontend",
      kind: "archive",
      uri: "s3://delivery-artifacts/sites/scout-frontend/original.tar",
      digest: childDigest,
      version: "build-30",
      sourceRevision: "a".repeat(40),
      createdAt: ci.capturedAt,
      requires,
      ...overrides,
    });

  test("bytes already qualified with the same dependencies are retained, not registered again", async () => {
    const queries: FindQualifiedArtifact[] = [];
    const [publication] = await buildPublications(
      { ...ci, digests: {}, charts: [], siteArtifacts: [receipt] },
      {
        ...noChartReads,
        findQualifiedArchive: async (query) => {
          queries.push(query);
          return original();
        },
      },
    );
    expect(queries).toEqual([
      {
        serviceId: "scout-for-lol",
        component: "site:scout-frontend",
        kind: "archive",
        digest: childDigest,
        originKind: "first-party",
      },
    ]);
    expect(publication).toMatchObject({
      serviceId: "scout-for-lol",
      artifacts: [],
      retainedArtifactIds: ["ci/1/30/site/scout-frontend"],
    });
  });

  test("the same bytes with different dependencies are a new artifact", async () => {
    const [publication] = await buildPublications(
      { ...ci, digests: {}, charts: [], siteArtifacts: [receipt] },
      {
        ...noChartReads,
        findQualifiedArchive: async () =>
          original({
            requires: { "image:scout-for-lol": `sha256:${"f".repeat(64)}` },
          }),
      },
    );
    expect(publication?.retainedArtifactIds).toEqual([]);
    expect(publication?.artifacts.map((artifact) => artifact.id)).toEqual([
      receipt.artifact.id,
    ]);
  });

  test("no qualified bytes (404) or no lookup registers the archive fresh", async () => {
    const absent = new Map<string, ReturnType<typeof original>>();
    for (const dependencies of [
      {
        ...noChartReads,
        findQualifiedArchive: async (query: FindQualifiedArtifact) =>
          absent.get(query.digest),
      },
      noChartReads,
    ]) {
      const [publication] = await buildPublications(
        { ...ci, digests: {}, charts: [], siteArtifacts: [receipt] },
        dependencies,
      );
      expect(publication?.retainedArtifactIds).toEqual([]);
      expect(publication?.artifacts).toHaveLength(1);
    }
  });

  test("a lookup answered with other bytes or another owner is a broken contract", async () => {
    await expect(
      buildPublications(
        { ...ci, digests: {}, charts: [], siteArtifacts: [receipt] },
        {
          ...noChartReads,
          findQualifiedArchive: async () =>
            original({ digest: `sha256:${"b".repeat(64)}` }),
        },
      ),
    ).rejects.toThrow("differs from its lookup");
    await expect(
      buildPublications(
        { ...ci, digests: {}, charts: [], siteArtifacts: [receipt] },
        {
          ...noChartReads,
          findQualifiedArchive: async () =>
            original({ serviceId: "static-sites" }),
        },
      ),
    ).rejects.toThrow("differs from its lookup");
  });
});
function requestUrl(input: string | URL | Request) {
  return input instanceof Request ? input.url : String(input);
}

test("new TaskNotes API publication resolves to its application release owner", async () => {
  const publications = await buildPublications(
    {
      ...ci,
      digests: {
        "shepherdjerred/tasknotes-server": indexDigest,
      },
      charts: undefined,
    },
    {
      inspectImage: async () => index,
      chartArtifact: async () => {
        throw new Error("Unexpected chart publication");
      },
    },
  );
  expect(publications).toHaveLength(1);
  expect(publications[0]?.serviceId).toBe("tasknotes-server");
  expect(
    publications[0]?.artifacts.map((artifact) => artifact.component),
  ).toEqual(["image:tasknotes-server"]);
  expect(
    publications[0]?.artifacts.every((artifact) =>
      artifact.id.startsWith("ci/1/42/image/"),
    ),
  ).toBe(true);
});

describe("immutable CI artifact publication", () => {
  test("content-verifies OCI index and retains runtime child manifests", () => {
    expect(imageRuntimeDigests(index, indexDigest)).toEqual([childDigest]);
    expect(imageRuntimeDigests(`${index}\n`, indexDigest)).toEqual([
      childDigest,
    ]);
    expect(() => imageRuntimeDigests(index, childDigest)).toThrow(
      "manifest bytes",
    );
  });
  test("single-platform manifests require a real config and layers", () => {
    const raw = JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: { digest: childDigest },
      layers: [],
    });
    const digest = `sha256:${createHash("sha256").update(raw).digest("hex")}`;
    expect(imageRuntimeDigests(raw, digest)).toEqual([]);
  });
  test("groups artifacts by catalog service and keeps stable component keys", async () => {
    const publications = await buildPublications(
      {
        ...ci,
        digests: { "shepherdjerred/arcade": indexDigest },
        charts: freshCharts.charts,
      },
      {
        inspectImage: async (reference) => {
          expect(reference).toBe(
            `docker.io/shepherdjerred/arcade@${indexDigest}`,
          );
          return index;
        },
        chartArtifact: async () => ({
          uri: "https://chartmuseum.sjer.red/charts/arcade-2.0.0-42.tgz",
          digest: childDigest,
        }),
      },
    );
    expect(publications).toHaveLength(1);
    expect(publications[0]?.serviceId).toBe("arcade");
    expect(
      publications[0]?.artifacts.find((entry) => entry.kind === "image")
        ?.version,
    ).toBe("2.0.0-1000042");
    expect(publications[0]?.artifacts.map((entry) => entry.component)).toEqual([
      "image:arcade",
      "chart:arcade",
    ]);
    expect(publications[0]?.artifacts[0]?.runtimeDigests).toEqual([
      childDigest,
    ]);
    // The planner of the next release compares against this fingerprint.
    expect(publications[0]?.artifacts[1]).toMatchObject({
      kind: "chart",
      version: "2.0.0-42",
      digest: childDigest,
      contentFingerprint: fingerprint,
    });
  });
  test("a chart receipt without its content fingerprint or digest is rejected", async () => {
    for (const chart of [
      { name: "arcade", revision: "2.0.0-42", digest: childDigest },
      {
        name: "arcade",
        revision: "2.0.0-42",
        contentFingerprint: fingerprint,
      },
    ])
      await expect(
        buildPublications(
          { ...ci, digests: {}, charts: [chart] },
          noChartReads,
        ),
      ).rejects.toThrow();
  });
  test("a legitimate chart no-op and empty image map publish nothing", async () => {
    const publications = await buildPublications(
      { ...ci, digests: {}, charts: undefined },
      noChartReads,
    );
    expect(publications).toEqual([]);
  });
  test("unknown ownership and invalid image handoff fail loudly", async () => {
    const dependencies = {
      inspectImage: async () => index,
      chartArtifact: async () => ({
        uri: "https://chartmuseum.sjer.red/charts/unknown-1.tgz",
        digest: childDigest,
      }),
    };
    await expect(
      buildPublications(
        {
          ...ci,
          digests: { "shepherdjerred/unregistered": indexDigest },
          charts: undefined,
        },
        dependencies,
      ),
    ).rejects.toThrow("first-party catalog owner");
    await expect(
      buildPublications(
        {
          ...ci,
          digests: {},
          charts: [
            {
              name: "unregistered",
              revision: "2.0.0-1",
              digest: childDigest,
              contentFingerprint: fingerprint,
            },
          ],
        },
        dependencies,
      ),
    ).rejects.toThrow("first-party catalog owner");
    await expect(
      buildPublications(
        {
          ...ci,
          digests: { "shepherdjerred/arcade": "latest" },
          charts: undefined,
        },
        dependencies,
      ),
    ).rejects.toThrow();
  });
  test("release channel keys resolve to one immutable image component", async () => {
    const publications = await buildPublications(
      {
        ...ci,
        digests: {
          "shepherdjerred/scout-for-lol/beta": indexDigest,
          "shepherdjerred/scout-for-lol/workflow-candidate": indexDigest,
        },
        charts: undefined,
      },
      {
        inspectImage: async () => index,
        chartArtifact: async () => {
          throw new Error("unexpected chart read");
        },
      },
    );
    expect(publications[0]?.serviceId).toBe("scout-for-lol");
    expect(publications[0]?.artifacts).toHaveLength(1);
    expect(publications[0]?.artifacts[0]?.component).toBe(
      "image:scout-for-lol",
    );
  });
});

describe("published chart artifact verification", () => {
  test("chart bytes are checked against exact version metadata", async () => {
    const archive = "immutable chart archive fixture";
    const digest = createHash("sha256").update(archive).digest("hex");
    const requests: string[] = [];
    const result = await downloadChartArtifact("arcade", "2.0.0-42", {
      origin: "https://chartmuseum.sjer.red",
      fetch: async (url) => {
        requests.push(requestUrl(url));
        return requestUrl(url).includes("/api/")
          ? Response.json({
              name: "arcade",
              version: "2.0.0-42",
              digest,
              urls: ["charts/arcade-2.0.0-42.tgz"],
            })
          : new Response(archive);
      },
    });
    expect(result).toEqual({
      uri: "https://chartmuseum.sjer.red/charts/arcade-2.0.0-42.tgz",
      digest: `sha256:${digest}`,
    });
    expect(requests).toHaveLength(2);
  });
  test("resolves charts-bootstrap from Docker Hub OCI and ordinary charts from first-party charts", async () => {
    const manifest = JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: { mediaType: "application/vnd.cncf.helm.config.v1+json" },
    });
    const manifestDigest = `sha256:${createHash("sha256").update(manifest).digest("hex")}`;
    const ociRequests: string[] = [];
    const bootstrapResult = await resolvePublishedChartArtifact(
      "charts-bootstrap",
      "2.0.0-42",
      {
        ociBootstrapEnabled: true,
        fetch: async (url) => {
          ociRequests.push(requestUrl(url));
          return new Response(manifest, {
            headers: { "docker-content-digest": manifestDigest },
          });
        },
      },
    );
    expect(bootstrapResult).toEqual({
      uri: "oci://registry-1.docker.io/shepherdjerred/charts-bootstrap",
      digest: manifestDigest,
    });
    expect(ociRequests).toEqual([
      "https://registry-1.docker.io/v2/shepherdjerred/charts-bootstrap/manifests/2.0.0-42",
    ]);

    const archive = "first-party chart bytes";
    const archiveHex = createHash("sha256").update(archive).digest("hex");
    const httpRequests: string[] = [];
    const ordinaryResult = await resolvePublishedChartArtifact(
      "arcade",
      "2.0.0-42",
      {
        origin: "https://charts.tailnet-1a49.ts.net",
        fetch: async (url) => {
          httpRequests.push(requestUrl(url));
          return requestUrl(url).includes("/api/")
            ? Response.json({
                name: "arcade",
                version: "2.0.0-42",
                digest: archiveHex,
                urls: ["charts/arcade-2.0.0-42.tgz"],
              })
            : new Response(archive);
        },
      },
    );
    expect(ordinaryResult).toEqual({
      uri: "https://charts.tailnet-1a49.ts.net/charts/arcade-2.0.0-42.tgz",
      digest: `sha256:${archiveHex}`,
    });
    expect(httpRequests).toEqual([
      "https://charts.tailnet-1a49.ts.net/api/charts/arcade/2.0.0-42",
      "https://charts.tailnet-1a49.ts.net/charts/arcade-2.0.0-42.tgz",
    ]);
  });
  test("mismatched chart checksum is never registered", async () => {
    await expect(
      downloadChartArtifact("arcade", "2.0.0-42", {
        origin: "https://chartmuseum.sjer.red",
        fetch: async (url) =>
          requestUrl(url).includes("/api/")
            ? Response.json({
                name: "arcade",
                version: "2.0.0-42",
                digest: "a".repeat(64),
                urls: ["charts/arcade-2.0.0-42.tgz"],
              })
            : new Response("changed bytes"),
      }),
    ).rejects.toThrow("checksum mismatch");
  });
});

function publishedChart(name: string) {
  return {
    name,
    revision: "2.0.0-42",
    digest: childDigest,
    contentFingerprint: fingerprint,
  };
}

async function buildOwners() {
  const builds = await buildPublications(
    {
      ...ci,
      digests: { "shepherdjerred/woodpecker-config-extension": indexDigest },
      charts: [publishedChart("woodpecker"), publishedChart("apps")],
      owners: publicationOwners(),
    },
    {
      inspectImage: async () => index,
      chartArtifact: async (name) => ({
        uri: `https://chartmuseum.tailnet-1a49.ts.net/charts/${name}-2.0.0-42.tgz`,
        digest: childDigest,
      }),
    },
  );
  return Object.fromEntries(
    builds.flatMap((build) =>
      build.artifacts.map((artifact) => [artifact.component, build.serviceId]),
    ),
  );
}

describe("Delivery catalog build owners", () => {
  test("registers under the catalog's first-party owners and drops apps", async () => {
    expect(await buildOwners()).toEqual({
      "image:woodpecker-config-extension": "woodpecker",
      "chart:woodpecker": "woodpecker",
    });
  });
});

describe("transient Delivery API retry", () => {
  test("retries transient 5xx and transport errors while returning 4xx immediately", async () => {
    const waits: number[] = [];
    let calls = 0;
    const retrying = createRetryingDeliveryFetch({
      delaysMs: [10, 25],
      sleep: async (ms) => {
        waits.push(ms);
      },
      fetch: async () => {
        calls += 1;
        if (calls === 1) throw new TypeError("ECONNRESET");
        return calls === 2
          ? Response.json(
              {
                error: { code: "INTERNAL", message: "Delivery request failed" },
              },
              { status: 500 },
            )
          : Response.json({ buildId: "ok" }, { status: 201 });
      },
    });
    const ok = await retrying("https://delivery.example/api/v1/builds", {
      method: "POST",
    });
    expect(ok.status).toBe(201);
    expect(calls).toBe(3);
    expect(waits).toEqual([10, 25]);

    let conflictCalls = 0;
    const conflictFetch = createRetryingDeliveryFetch({
      delaysMs: [10, 25],
      sleep: async () => {
        throw new Error("4xx must not sleep or retry");
      },
      fetch: async () => {
        conflictCalls += 1;
        return Response.json(
          { error: { code: "CONFLICT", message: "Conflict" } },
          { status: 409 },
        );
      },
    });
    const conflict = await conflictFetch(
      "https://delivery.example/api/v1/builds",
    );
    expect(conflict.status).toBe(409);
    expect(conflictCalls).toBe(1);
  });
});
