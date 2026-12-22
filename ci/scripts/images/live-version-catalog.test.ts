import { setTimeout as delay } from "node:timers/promises";
import { expect, test } from "vitest";
import { DeliveryClientError } from "../../../packages/delivery/src/shared/client-error.ts";
import { ArtifactVersionSchema } from "../../../packages/delivery/src/shared/artifact-contract.ts";
import {
  CANONICAL_IMAGE_TARGETS,
  imageIdentity,
  qualifiedImage,
  unbuiltImageOriginals,
} from "../../../scripts/lib/image-pin-catalog.ts";
import { publicationOwners } from "../../../packages/ops-model/src/delivery-catalog/publication-owners.ts";
import {
  RETAINABLE_IMAGE_CONCURRENCY,
  currentPipelineNumber,
  readRetainableImages,
} from "./live-version-catalog.ts";
import { includeMissingQualifiedImages } from "../selectors/select-image-targets-pins.ts";
import {
  ServiceIndex,
  SERVICE_CATALOG,
} from "../../../packages/ops-model/src/catalog.ts";
import imageTargetsJson from "../../../packages/ops-model/src/image-targets.json" with { type: "json" };

function original(name: string) {
  return ArtifactVersionSchema.parse({
    ...imageIdentity(name),
    id: `ci/1/42/image/${name}`,
    buildId: `ci/1/42/${imageIdentity(name).serviceId}`,
    sourceRevision: "a".repeat(40),
    createdAt: "2026-10-17T12:00:00.000Z",
    digest: `sha256:${"b".repeat(64)}`,
    version: "2.0.0-1000042",
    origin: { kind: "first-party" },
  });
}

test("all canonical recipes match image-targets.json and have a fixed component/repository/owner without Git selected versions", () => {
  const declaredTargets = [
    ...Object.keys(imageTargetsJson.applications),
    ...imageTargetsJson.infrastructure,
  ];
  expect(CANONICAL_IMAGE_TARGETS.length).toBeGreaterThan(0);
  expect(new Set(CANONICAL_IMAGE_TARGETS).size).toBe(
    CANONICAL_IMAGE_TARGETS.length,
  );
  expect([...CANONICAL_IMAGE_TARGETS].toSorted()).toEqual(
    declaredTargets.toSorted(),
  );
  expect(CANONICAL_IMAGE_TARGETS).toContain("storm-account");
  expect(CANONICAL_IMAGE_TARGETS).toContain("feeds");
  expect(CANONICAL_IMAGE_TARGETS).toContain("charts");
  expect(CANONICAL_IMAGE_TARGETS).toContain("ci-cache");
  expect(CANONICAL_IMAGE_TARGETS).toContain("flags");
  expect(CANONICAL_IMAGE_TARGETS).toContain("mail");
  expect(CANONICAL_IMAGE_TARGETS).toContain("errors");
  expect(CANONICAL_IMAGE_TARGETS).toContain("artifacts");
  expect(CANONICAL_IMAGE_TARGETS).toContain("agents");
  expect(CANONICAL_IMAGE_TARGETS).not.toContain("brim-service");
  expect(CANONICAL_IMAGE_TARGETS).not.toContain("birmel");
  expect(CANONICAL_IMAGE_TARGETS).not.toContain("obsidian-headless");
  expect(CANONICAL_IMAGE_TARGETS).toContain("golink");
  expect(imageIdentity("glitter-boys-launcher")).toMatchObject({
    serviceId: "glitter-boys-launcher",
    component: "image:glitter-boys-launcher",
  });
  expect(CANONICAL_IMAGE_TARGETS).toContain("media");
  expect(imageIdentity("media")).toEqual({
    serviceId: "streambot",
    component: "image:media",
    kind: "image",
    uri: "docker.io/shepherdjerred/media",
  });
  expect(CANONICAL_IMAGE_TARGETS).toContain("zfs-driver");
  expect(imageIdentity("zfs-driver")).toMatchObject({
    serviceId: "zfs-driver",
    component: "image:zfs-driver",
    kind: "image",
    uri: "docker.io/shepherdjerred/zfs-driver",
  });
  for (const name of CANONICAL_IMAGE_TARGETS) {
    expect(imageIdentity(name)).toMatchObject({
      kind: "image",
      component: `image:${name}`,
      uri: `docker.io/shepherdjerred/${name}`,
    });
  }
  expect(() => imageIdentity("scout-for-lol/prod/workflows/stable")).toThrow(
    "Unknown CI image recipe",
  );
});

test("root chart publication owns only its canonical undelegated charts", () => {
  const index = new ServiceIndex(SERVICE_CATALOG);
  const charts = index.rootReleaseCharts();
  expect(charts.length).toBeGreaterThan(0);
  expect(new Set(charts.map((chart) => chart.name)).size).toBe(charts.length);
  for (const chart of charts) {
    expect(index.byChart(chart.name)?.id).toBe(chart.serviceId);
    expect(SERVICE_CATALOG.deliveryDelegations?.[chart.name]).toBeUndefined();
  }
  expect(charts.map((chart) => chart.name)).not.toContain(
    "delivery-control-plane",
  );
});

test("retainable inventory preserves each original artifact/build/source through no-target and partial publications", async () => {
  const owners = publicationOwners();
  const activeTargets = CANONICAL_IMAGE_TARGETS.filter((name) =>
    owners.imageActive(name),
  );
  const originals = new Map(
    activeTargets.map((name) => [name, original(name)]),
  );
  const requested: string[] = [];
  const actual = await readRetainableImages(async (query) => {
    const name = query.component.slice("image:".length);
    requested.push(name);
    expect(query).toEqual({
      serviceId: imageIdentity(name).serviceId,
      component: `image:${name}`,
      kind: "image",
      beforePipeline: 43,
    });
    return originals.get(name);
  }, 43);
  expect(requested).toEqual(activeTargets);
  expect(actual).toEqual(originals);
  expect(unbuiltImageOriginals(actual, [])).toEqual([...originals.values()]);
  expect(unbuiltImageOriginals(actual, ["delivery"])).toEqual(
    [...originals]
      .filter(([name]) => name !== "delivery")
      .map(([, artifact]) => artifact),
  );
  expect(includeMissingQualifiedImages([], actual, activeTargets)).toEqual([]);
});

test("only404 absence selects new builds, including the fixed infra recipe group", async () => {
  const owners = publicationOwners();
  const activeTargets = CANONICAL_IMAGE_TARGETS.filter((name) =>
    owners.imageActive(name),
  );
  const originals = await readRetainableImages(async (query) => {
    const name = query.component.slice("image:".length);
    if (name === "delivery" || name === "redlib")
      throw new DeliveryClientError(
        404,
        "NOT_FOUND",
        "No original qualified artifact",
      );
    return original(name);
  }, 43);
  expect(
    includeMissingQualifiedImages(["tracker"], originals, activeTargets),
  ).toEqual(["delivery", "infra", "tracker"]);
});

test.each([401, 403, 500])(
  "API status%s cannot become missing-original rebuild or Git/history fallback",
  async (status) => {
    await expect(
      readRetainableImages(async () => {
        throw new DeliveryClientError(status, "HTTP_ERROR", "refused");
      }, 43),
    ).rejects.toMatchObject({ status });
  },
);

test("malformed or foreign qualified identities are refused", async () => {
  await expect(readRetainableImages(async () => ({}), 43)).rejects.toThrow();
  for (const mutation of [
    { serviceId: "arcade" },
    { component: "image:arcade" },
    { uri: "docker.io/foreign/delivery" },
  ]) {
    expect(() =>
      qualifiedImage("delivery", { ...original("delivery"), ...mutation }),
    ).toThrow("canonical owner/component/repository");
  }
  await expect(
    readRetainableImages(async () => {
      throw new Error("network unavailable");
    }, 43),
  ).rejects.toThrow("network unavailable");
});

test("the base bound is this exact main pipeline number", () => {
  expect(currentPipelineNumber({ CI_PIPELINE_NUMBER: "12158" })).toBe(12_158);
  for (const raw of [undefined, "", "0", "012", "1.5", "9".repeat(17)])
    expect(() => currentPipelineNumber({ CI_PIPELINE_NUMBER: raw })).toThrow(
      "CI_PIPELINE_NUMBER must be a positive safe integer",
    );
});

test("retained images are looked up under their Delivery catalog owners", async () => {
  const queried: string[] = [];
  const inventory = await readRetainableImages(
    async (query) => {
      queried.push(`${query.component}=${query.serviceId}`);
      throw new DeliveryClientError(404, "NOT_FOUND", "No original");
    },
    43,
    publicationOwners(),
  );
  expect(inventory.size).toBe(0);
  expect(queried).toContain("image:caddy-s3proxy=static-site-proxy");
  expect(queried).toContain("image:woodpecker-config-extension=woodpecker");
  expect(queried.some((entry) => entry.includes("discord-plays-"))).toBe(false);
  expect(imageIdentity("redlib").serviceId).toBe("redlib");
  expect(imageIdentity("golink").serviceId).toBe("golink");
});

test("retainable image lookups cap in-flight Delivery concurrency", async () => {
  const owners = publicationOwners();
  const activeTargets = CANONICAL_IMAGE_TARGETS.filter((name) =>
    owners.imageActive(name),
  );
  let inFlight = 0;
  let peakInFlight = 0;
  const inventory = await readRetainableImages(
    async (query) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await delay(5);
      inFlight -= 1;
      return original(query.component.slice("image:".length));
    },
    43,
    owners,
  );
  expect(peakInFlight).toBeGreaterThan(1);
  expect(peakInFlight).toBeLessThanOrEqual(RETAINABLE_IMAGE_CONCURRENCY);
  expect([...inventory.keys()]).toEqual(activeTargets);
});

test("retainable image lookups stop claiming new targets after a worker fails", async () => {
  const owners = publicationOwners();
  let started = 0;
  await expect(
    readRetainableImages(
      async (query) => {
        started += 1;
        if (started === 1)
          throw new DeliveryClientError(500, "INTERNAL", "boom");
        await delay(10);
        return original(query.component.slice("image:".length));
      },
      43,
      owners,
    ),
  ).rejects.toThrow("boom");
  await delay(25);
  expect(started).toBeLessThanOrEqual(RETAINABLE_IMAGE_CONCURRENCY);
});
