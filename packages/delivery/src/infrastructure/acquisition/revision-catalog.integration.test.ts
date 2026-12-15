import { createHash } from "node:crypto";
import { beforeEach, expect, test } from "vitest";
import rawCatalog from "@shepherdjerred/version-catalog/catalog.json" with { type: "json" };
import { useDeliveryFixture } from "#testing/delivery-fixture.ts";
import { declareAcquisitions } from "#testing/services.ts";
import { testPublisher } from "#testing/seed.ts";
import type { AcquireUpstreamArtifact } from "#shared/contract.ts";
import { createTestApp } from "#testing/http-app.ts";
import { createDeliveryClient } from "#shared/client.ts";
import { createRevisionCatalogReader } from "./revision-catalog.ts";
import type { RevisionCatalogReader } from "./revision-catalog.ts";
import { catalogComponents } from "#infrastructure/upstream-artifact.ts";

/**
 * Main #21709 (AI-396): #5603 added the trust-manager chart to the version
 * catalog together with the service acquiring it. Its pipeline asked the live
 * API, whose bundled catalog predates the entry, to acquire it; the refusal
 * failed delivery-publish, so the API that knew the entry never shipped.
 */
const context = useDeliveryFixture();
const REVISION = "e".repeat(40);
const PIPELINE = { repositoryId: 1, pipelineNumber: 21_709 };
const CHARTS = "https://charts.jetstack.io/";
const CHART_NAME = "revision-catalog-fixture-chart";
const COMPONENT = `chart:${CHART_NAME}` as const;
const ARCHIVE = `${CHARTS}charts/${CHART_NAME}-v0.26.0.tgz`;
const chart = new TextEncoder().encode(`${CHART_NAME} v0.26.0 chart fixture`);
const digest = `sha256:${createHash("sha256").update(chart).digest("hex")}`;
const fixtureChart = {
  name: CHART_NAME,
  category: "upstream",
  artifactType: "helm-chart",
  management: {
    managed: true,
    datasource: "helm",
    registryUrl: "https://charts.jetstack.io",
    versioning: "semver",
  },
  value: "v0.26.0",
  component: true,
};
const origin = {
  kind: "upstream" as const,
  repository: CHARTS,
  name: CHART_NAME,
  version: "v0.26.0",
  checksum: digest,
};
const acquisition: AcquireUpstreamArtifact = {
  requestId: `ci/1/21709/acquire/arcade/${CHART_NAME}/v0.26.0`,
  serviceId: "arcade",
  sourceRevision: REVISION,
  pipeline: PIPELINE,
  artifact: {
    id: `upstream/arcade/${CHART_NAME}/v0.26.0/${digest.slice(7)}`,
    component: COMPONENT,
    kind: "chart",
    uri: ARCHIVE,
    version: "v0.26.0",
    digest,
    origin,
  },
};

beforeEach(async () => {
  await declareAcquisitions(context.cluster.database, "arcade", [COMPONENT]);
});

/** The upstream chart repository: an index attesting the pin, and its archive. */
function upstream(url: string | URL) {
  const href = url.toString();
  if (href === `${CHARTS}index.yaml`)
    return Promise.resolve(
      Response.json({
        entries: {
          [CHART_NAME]: [
            {
              name: CHART_NAME,
              version: "v0.26.0",
              digest: digest.slice(7),
              urls: [ARCHIVE],
            },
          ],
        },
      }),
    );
  if (href === ARCHIVE) return Promise.resolve(new Response(chart));
  return Promise.reject(new Error(`Unexpected upstream read ${href}`));
}

/** Woodpecker reports the acquiring main push; GitHub serves that commit's catalog. */
function mainRevision(): RevisionCatalogReader {
  return createRevisionCatalogReader({
    ciOrigin: "https://woodpecker.sjer.red",
    repositoryId: 1,
    ciToken: "test-only-credential",
    fetch: (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url === "https://woodpecker.sjer.red/api/repos/1/pipelines/21709")
        return Promise.resolve(
          Response.json({
            number: 21_709,
            commit: REVISION,
            message: "feat(homelab): install trust-manager (#5603)",
            author: "jerred",
            branch: "main",
            event: "push",
            status: "running",
            finished: 0,
          }),
        );
      if (
        url ===
        `https://raw.githubusercontent.com/shepherdjerred/monorepo/${REVISION}/packages/version-catalog/src/catalog.json`
      )
        return Promise.resolve(
          Response.json({
            ...rawCatalog,
            entries: [...rawCatalog.entries, fixtureChart],
          }),
        );
      return Promise.reject(new Error(`Unexpected read ${url}`));
    },
  });
}

/** The API over HTTP, as main's delivery-publish calls it. */
function api(revisionCatalog?: RevisionCatalogReader) {
  const app = createTestApp(
    context.delivery,
    {
      writesEnabled: async () => true,
      enabledEnvironments: async () => [],
      machineCredentials: [
        { token: "upstream-test-publisher", principal: testPublisher },
      ],
    },
    undefined,
    {
      upstreamFetch: upstream,
      ...(revisionCatalog === undefined ? {} : { revisionCatalog }),
    },
  );
  return createDeliveryClient({
    baseUrl: "http://delivery.test",
    headers: { Authorization: "Bearer upstream-test-publisher" },
    fetch: async (url, init) => app.request(url, init),
  });
}

test("a component new on main is refused by the bundled catalog, as on main #21709", async () => {
  expect(catalogComponents.some((entry) => entry.name === CHART_NAME)).toBe(
    false,
  );
  await expect(
    api().acquireUpstreamArtifact(acquisition),
  ).rejects.toMatchObject({
    status: 400,
    code: "INVALID",
    message:
      "Independent acquisition is restricted to exactly one version catalog component entry",
  });
});

test("a component new on main is acquired against the catalog at its acquiring main revision", async () => {
  const client = api(mainRevision());
  const acquired = await client.acquireUpstreamArtifact(acquisition);
  expect(acquired.status).toBe("verified");
  expect(acquired.artifact).toMatchObject({
    serviceId: "arcade",
    component: COMPONENT,
    uri: ARCHIVE,
    digest,
  });
  expect(await context.delivery.build(acquired.buildId)).toMatchObject({
    sourceKind: "upstream",
    sourceRevision: REVISION,
    repositoryId: 1,
    pipelineNumber: 21_709,
  });
});

test("the revision's catalog is still the allowlist: an entry it lacks or an origin it does not name is refused", async () => {
  // Declared in the catalog document, so only the version catalog refuses it.
  await declareAcquisitions(context.cluster.database, "arcade", [
    COMPONENT,
    "chart:not-in-any-catalog",
  ]);
  const client = api(mainRevision());
  const builds = await context.cluster.database.build.count();
  await expect(
    client.acquireUpstreamArtifact({
      ...acquisition,
      requestId: "ci/1/21709/acquire/arcade/unlisted",
      artifact: {
        ...acquisition.artifact,
        id: "upstream/arcade/unlisted",
        component: "chart:not-in-any-catalog",
        origin: { ...origin, name: "not-in-any-catalog" },
      },
    }),
  ).rejects.toMatchObject({
    code: "INVALID",
    message:
      "Independent acquisition is restricted to exactly one version catalog component entry",
  });
  await expect(
    client.acquireUpstreamArtifact({
      ...acquisition,
      requestId: "ci/1/21709/acquire/arcade/elsewhere",
      artifact: {
        ...acquisition.artifact,
        id: "upstream/arcade/elsewhere",
        origin: {
          ...origin,
          repository: "https://example.com/charts/",
        },
      },
    }),
  ).rejects.toMatchObject({
    status: 400,
    code: "INVALID",
    message:
      "Chart acquisition must match the catalog component's repository and name",
  });
  expect(await context.cluster.database.build.count()).toBe(builds);
});
