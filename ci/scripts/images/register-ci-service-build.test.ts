import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { DeliveryClientError } from "../../../packages/delivery/src/shared/client-error.ts";
import { PublishBuildSchema } from "../../../packages/delivery/src/shared/contract.ts";
import type {
  ArtifactVersion,
  PublishBuild,
} from "../../../packages/delivery/src/shared/contract.ts";
import { CATALOG_CORE } from "../../../packages/ops-model/src/delivery-catalog/core.ts";
import type { CiBuildContext } from "./ci-build-context.ts";
import {
  createCiServiceDeliveryClient,
  pinnedCiImages,
  pinnedVerifierImages,
  registerCiServiceBuild,
  type CiServiceClient,
  type PinnedCiImage,
} from "./register-ci-service-build.ts";

const manifest = (seed: string) =>
  JSON.stringify({
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.index.v1+json",
    manifests: [
      {
        digest: `sha256:${seed.repeat(64)}`,
        platform: { architecture: "amd64", os: "linux" },
      },
    ],
  });
const sha256 = (raw: string) =>
  `sha256:${createHash("sha256").update(raw).digest("hex")}`;
const manifests = new Map([
  ["ci-base", manifest("1")],
  ["ci-playwright", manifest("2")],
]);
const pinned = (name: "ci-base" | "ci-playwright"): PinnedCiImage => {
  const raw = manifests.get(name) ?? "";
  return {
    component: `image:${name}`,
    name,
    uri: `docker.io/shepherdjerred/${name}`,
    pin: {
      schema: "ci-image-pin-state/v1",
      buildNumber: name === "ci-base" ? 1_008_905 : 1_008_100,
      sourceCommit: "c".repeat(40),
      sourceFingerprint: `sha256:${"f".repeat(64)}`,
      digest: sha256(raw),
    },
  };
};
const pins = [pinned("ci-base"), pinned("ci-playwright")];
const context: CiBuildContext = {
  repositoryId: 7,
  pipelineNumber: 12_001,
  releaseNumber: 1_012_001,
  sourceRevision: "a".repeat(40),
  ciUrl: "https://ci.sjer.red/repos/7/pipeline/12001",
  verifiedAt: "2026-10-22T03:00:00.000Z",
};

const missing = () =>
  Promise.reject(
    new DeliveryClientError(404, "NOT_FOUND", "Qualified artifact not found"),
  );
const qualified = (
  component: string,
  id: string,
  digest: string,
): ArtifactVersion => ({
  id,
  component,
  kind: "image",
  uri: `docker.io/shepherdjerred/${component.slice("image:".length)}`,
  digest,
  runtimeDigests: [],
  requires: {},
  version: "2.0.0-1",
  origin: { kind: "first-party" },
  serviceId: "ci",
  buildId: `build/${id}`,
  sourceRevision: "b".repeat(40),
  createdAt: "2026-10-20T00:00:00.000Z",
});

test("verifier service bootstraps only when both genuine pins exist", async () => {
  expect(
    CATALOG_CORE.services.find(
      (entry) => entry.id === "ci-image-refresh-verifier",
    )?.components,
  ).toEqual([
    { name: "image:ci-image-refresh-verifier", producer: "first-party" },
  ]);
  expect(
    await pinnedVerifierImages({ exists: () => Promise.resolve(false) }),
  ).toEqual([]);
  await expect(
    pinnedVerifierImages({
      exists: (path) => Promise.resolve(path.endsWith("STATE.json")),
    }),
  ).rejects.toThrow("must both exist");
  await expect(
    pinnedVerifierImages({
      exists: () => Promise.reject(new Error("permission denied")),
    }),
  ).rejects.toThrow("permission denied");
  const pin = pinned("ci-base").pin;
  const images = await pinnedVerifierImages({
    exists: () => Promise.resolve(true),
    read: (path) =>
      Promise.resolve(
        path.endsWith("STATE.json") ? JSON.stringify(pin) : `${pin.digest}\n`,
      ),
  });
  expect(images).toEqual([
    {
      component: "image:ci-image-refresh-verifier",
      name: "ci-image-refresh-verifier",
      uri: "docker.io/shepherdjerred/ci-base",
      pin,
    },
  ]);
  await expect(
    pinnedVerifierImages({
      exists: () => Promise.resolve(true),
      read: () => Promise.resolve("invalid"),
    }),
  ).rejects.toThrow();
});

test("verifier registers under its distinct catalog service and repository", async () => {
  const image = {
    ...pinned("ci-base"),
    component: "image:ci-image-refresh-verifier",
    name: "ci-image-refresh-verifier",
  };
  const published: PublishBuild[] = [];
  const client: CiServiceClient = {
    latestQualifiedArtifact: (query) => {
      expect(query.serviceId).toBe("ci-image-refresh-verifier");
      return missing();
    },
    findQualifiedArtifact: (query) => {
      expect(query.serviceId).toBe("ci-image-refresh-verifier");
      return missing();
    },
    publish: (input) => {
      published.push(input);
      return Promise.resolve({ buildId: "verifier-build", artifacts: [] });
    },
  };
  await registerCiServiceBuild({
    context,
    client,
    pins: [image],
    serviceId: "ci-image-refresh-verifier",
    inspect: () => Promise.resolve(manifest("1")),
  });
  expect(published[0]).toMatchObject({
    serviceId: "ci-image-refresh-verifier",
    artifacts: [
      {
        component: "image:ci-image-refresh-verifier",
        uri: "docker.io/shepherdjerred/ci-base",
        digest: image.pin.digest,
      },
    ],
  });
});

/** A Delivery that knows the given latest and previously qualified artifacts. */
function delivery(
  latest: readonly ArtifactVersion[],
  originals: readonly ArtifactVersion[] = [],
) {
  const published: PublishBuild[] = [];
  const client: CiServiceClient = {
    latestQualifiedArtifact: async (query) => {
      expect(query).toEqual({
        serviceId: "ci",
        component: query.component,
        kind: "image",
      });
      return (
        latest.find((entry) => entry.component === query.component) ?? missing()
      );
    },
    findQualifiedArtifact: async (query) =>
      originals.find(
        (entry) =>
          entry.component === query.component &&
          entry.digest === query.digest &&
          query.serviceId === "ci",
      ) ?? missing(),
    publish: async (input) => {
      published.push(input);
      return { buildId: "build/ci-seed", artifacts: [] };
    },
  };
  return { client, published };
}

function inspector() {
  const inspected: string[] = [];
  return {
    inspected,
    inspect: async (reference: string) => {
      inspected.push(reference);
      const name = /shepherdjerred\/([\w-]+)@/u.exec(reference)?.[1] ?? "";
      return manifests.get(name) ?? "";
    },
  };
}

test("the catalog's ci components are exactly the committed CI image pins", async () => {
  const committed = await pinnedCiImages();
  expect(committed.map((image) => image.component)).toEqual([
    "image:ci-base",
    "image:ci-playwright",
  ]);
  for (const image of committed) {
    const digestFile =
      image.name === "ci-base"
        ? "ci/ci-image/DIGEST"
        : "ci/ci-playwright/DIGEST";
    const committedDigest = await Bun.file(
      `${import.meta.dir}/../../../${digestFile}`,
    ).text();
    expect(image.pin.digest).toBe(committedDigest.trim());
    expect(image.uri).toBe(`docker.io/shepherdjerred/${image.name}`);
  }
});

test("a separately pinned verifier component resolves to its real ci-base repository", async () => {
  const catalog = structuredClone(CATALOG_CORE);
  const service = catalog.services.find((entry) => entry.id === "ci");
  if (service === undefined) throw new Error("ci service missing");
  service.components = [
    { name: "image:ci-image-refresh-verifier", producer: "first-party" },
  ];
  const pin = pinned("ci-base").pin;
  const reads: string[] = [];
  const result = await pinnedCiImages(catalog, (path) => {
    reads.push(path);
    return Promise.resolve(
      path.endsWith("STATE.json") ? JSON.stringify(pin) : `${pin.digest}\n`,
    );
  });
  expect(reads.toSorted()).toEqual([
    "ci/ci-image/image-refresh-verifier/DIGEST",
    "ci/ci-image/image-refresh-verifier/STATE.json",
  ]);
  expect(result).toEqual([
    {
      component: "image:ci-image-refresh-verifier",
      name: "ci-image-refresh-verifier",
      uri: "docker.io/shepherdjerred/ci-base",
      pin,
    },
  ]);
});

test("registers the verifier by its distinct component and actual repository", async () => {
  const image: PinnedCiImage = {
    ...pinned("ci-base"),
    component: "image:ci-image-refresh-verifier",
    name: "ci-image-refresh-verifier",
  };
  const { client, published } = delivery([]);
  await registerCiServiceBuild({
    context,
    client,
    pins: [image],
    inspect: (reference) => {
      expect(reference).toBe(`${image.uri}@${image.pin.digest}`);
      return Promise.resolve(manifest("1"));
    },
  });
  expect(published[0]?.artifacts).toEqual([
    expect.objectContaining({
      component: "image:ci-image-refresh-verifier",
      uri: "docker.io/shepherdjerred/ci-base",
      digest: image.pin.digest,
    }),
  ]);
});

test.each([
  ["image:macos-cross-compiler", "first-party", "Unknown CI image"],
  ["chart:woodpecker", "first-party", "not a first-party image"],
  ["image:ci-base", "acquisition", "not a first-party image"],
] as const)(
  "refuses a ci component %s (%s) that no CI pin produces",
  async (name, producer, reason) => {
    const catalog = structuredClone(CATALOG_CORE);
    const service = catalog.services.find((entry) => entry.id === "ci");
    if (service === undefined) throw new Error("ci service missing");
    service.components = [{ name, producer }];
    await expect(pinnedCiImages(catalog)).rejects.toThrow(reason);
  },
);

test("refuses a pin whose DIGEST disagrees with its STATE.json", async () => {
  const state = JSON.stringify(pinned("ci-base").pin);
  await expect(
    pinnedCiImages(undefined, async (path) =>
      path.endsWith("STATE.json") ? state : `sha256:${"9".repeat(64)}\n`,
    ),
  ).rejects.toThrow("DIGEST and STATE.json disagree");
});

test("a new ci lineage with no qualified artifact registers every pin, read back by digest", async () => {
  const { client, published } = delivery([]);
  const { inspect, inspected } = inspector();
  const result = await registerCiServiceBuild({
    context,
    client,
    inspect,
    pins,
  });
  expect(result?.buildId).toBe("build/ci-seed");
  expect(inspected).toEqual(
    pins.map((image) => `${image.uri}@${image.pin.digest}`),
  );
  expect(published).toEqual([
    {
      requestId: "ci/7/12001/ci/pinned-images",
      serviceId: "ci",
      sourceRevision: context.sourceRevision,
      ciUrl: context.ciUrl,
      verifiedAt: context.verifiedAt,
      artifacts: [
        {
          id: "ci/7/12001/image/ci-base",
          component: "image:ci-base",
          kind: "image",
          uri: "docker.io/shepherdjerred/ci-base",
          digest: pins[0]?.pin.digest,
          runtimeDigests: [`sha256:${"1".repeat(64)}`],
          requires: {},
          version: "2.0.0-1008905",
        },
        {
          id: "ci/7/12001/image/ci-playwright",
          component: "image:ci-playwright",
          kind: "image",
          uri: "docker.io/shepherdjerred/ci-playwright",
          digest: pins[1]?.pin.digest,
          runtimeDigests: [`sha256:${"2".repeat(64)}`],
          requires: {},
          version: "2.0.0-1008100",
        },
      ],
      retainedArtifactIds: [],
    },
  ]);
  expect(PublishBuildSchema.parse(published[0]).serviceId).toBe("ci");
});

test("a pinned digest ci qualified before is retained by its original instead of registered again", async () => {
  const base = pins[0];
  if (base === undefined) throw new Error("pin missing");
  const { client, published } = delivery(
    [],
    [qualified("image:ci-base", "ci/7/11000/image/ci-base", base.pin.digest)],
  );
  const { inspect, inspected } = inspector();
  await registerCiServiceBuild({ context, client, inspect, pins });
  expect(inspected).toEqual([
    `docker.io/shepherdjerred/ci-playwright@${pins[1]?.pin.digest ?? ""}`,
  ]);
  expect(published[0]?.retainedArtifactIds).toEqual([
    "ci/7/11000/image/ci-base",
  ]);
  expect(published[0]?.artifacts.map((artifact) => artifact.component)).toEqual(
    ["image:ci-playwright"],
  );
});

test("a changed pin registers one build that retains the latest qualified sibling", async () => {
  const { client, published } = delivery([
    qualified(
      "image:ci-base",
      "ci/7/11500/image/ci-base",
      `sha256:${"e".repeat(64)}`,
    ),
    qualified(
      "image:ci-playwright",
      "ci/7/11400/image/ci-playwright",
      pins[1]?.pin.digest ?? "",
    ),
  ]);
  const { inspect } = inspector();
  await registerCiServiceBuild({ context, client, inspect, pins });
  expect(published).toHaveLength(1);
  expect(published[0]?.artifacts.map((artifact) => artifact.id)).toEqual([
    "ci/7/12001/image/ci-base",
  ]);
  expect(published[0]?.retainedArtifactIds).toEqual([
    "ci/7/11400/image/ci-playwright",
  ]);
});

test("unchanged pins still register an all-retained build, so Delivery decides between R0 and R2", async () => {
  const { client, published } = delivery(
    pins.map((image) =>
      qualified(image.component, `ci/7/11000/${image.name}`, image.pin.digest),
    ),
  );
  const { inspect, inspected } = inspector();
  await registerCiServiceBuild({ context, client, inspect, pins });
  expect(inspected).toEqual([]);
  expect(published).toHaveLength(1);
  expect(published[0]?.artifacts).toEqual([]);
  expect(published[0]?.retainedArtifactIds).toEqual([
    "ci/7/11000/ci-base",
    "ci/7/11000/ci-playwright",
  ]);
  expect(
    PublishBuildSchema.parse(published[0]).retainedArtifactIds,
  ).toHaveLength(2);
});

test("refuses registry bytes that are not the pinned digest", async () => {
  const { client, published } = delivery([]);
  await expect(
    registerCiServiceBuild({
      context,
      client,
      inspect: async () => manifest("3"),
      pins,
    }),
  ).rejects.toThrow("do not match the published digest");
  expect(published).toEqual([]);
});

test("an unavailable Delivery stops the registration instead of reading as a missing set", async () => {
  const { client, published } = delivery([]);
  await expect(
    registerCiServiceBuild({
      context,
      client: {
        ...client,
        latestQualifiedArtifact: () =>
          Promise.reject(
            new DeliveryClientError(503, "PAUSED", "Delivery is paused"),
          ),
      },
      inspect: inspector().inspect,
      pins,
    }),
  ).rejects.toThrow("Delivery is paused");
  expect(published).toEqual([]);
});

test("createCiServiceDeliveryClient retries transient 503 PAUSED across reads and publish", async () => {
  const sleeps: number[] = [];
  let latestCalls = 0;
  let publishCalls = 0;
  const pausedBody = {
    error: {
      code: "PAUSED",
      message: "Delivery mutations are paused",
      requestId: "req-paused",
    },
  };
  const client = createCiServiceDeliveryClient({
    baseUrl: "https://delivery.sjer.red",
    token: "test-token",
    retry: {
      delaysMs: [10, 20, 30],
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.pathname === "/api/v1/artifacts/latest-qualified") {
          latestCalls += 1;
          if (latestCalls === 1) {
            return Response.json(pausedBody, { status: 503 });
          }
          const component = url.searchParams.get("component") ?? "";
          const match = pins.find((image) => image.component === component);
          return Response.json(
            qualified(
              component,
              `ci/7/11000/${match?.name ?? "x"}`,
              match?.pin.digest ?? "",
            ),
          );
        }
        if (url.pathname === "/api/v1/builds" && init?.method === "POST") {
          publishCalls += 1;
          return publishCalls <= 2
            ? Response.json(pausedBody, { status: 503 })
            : Response.json({ buildId: "build/recovered", artifacts: [] });
        }
        return new Response("unexpected", { status: 500 });
      },
    },
  });

  const result = await registerCiServiceBuild({
    context,
    client,
    inspect: inspector().inspect,
    pins,
  });
  expect(result.buildId).toBe("build/recovered");
  expect(sleeps).toEqual([10, 10, 20]);
});

test.each([
  [400, "VALIDATION_ERROR", "Invalid build payload"],
  [409, "CONFLICT", "Conflicting build provenance"],
] as const)(
  "createCiServiceDeliveryClient fails immediately on %i %s without retrying",
  async (status, code, message) => {
    const sleeps: number[] = [];
    let calls = 0;
    const client = createCiServiceDeliveryClient({
      baseUrl: "https://delivery.sjer.red",
      token: "test-token",
      retry: {
        delaysMs: [10, 20],
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        fetch: async (input, init) => {
          calls += 1;
          const url = new URL(input instanceof Request ? input.url : input);
          if (url.pathname === "/api/v1/artifacts/latest-qualified") {
            const component = url.searchParams.get("component") ?? "";
            const match = pins.find((image) => image.component === component);
            return Response.json(
              qualified(
                component,
                `ci/7/11000/${match?.name ?? "x"}`,
                match?.pin.digest ?? "",
              ),
            );
          }
          return url.pathname === "/api/v1/builds" && init?.method === "POST"
            ? Response.json(
                { error: { code, message, requestId: "req-err" } },
                { status },
              )
            : new Response("unexpected", { status: 500 });
        },
      },
    });

    await expect(
      registerCiServiceBuild({
        context,
        client,
        inspect: inspector().inspect,
        pins,
      }),
    ).rejects.toThrow(message);
    expect(sleeps).toEqual([]);
    expect(calls).toBe(3);
  },
);
