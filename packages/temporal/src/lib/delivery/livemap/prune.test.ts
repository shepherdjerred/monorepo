import { describe, expect, it } from "vitest";
import { livemapSyncPrunes } from "./prune.ts";
import type { RetiredRouteRelease } from "#lib/delivery/retired-route-prune.ts";
import { renderedRelease } from "#lib/delivery/retired-route-prune.ts";
import { applicationProgress } from "#lib/delivery/model/application-proof.ts";
import { settledRouteRetirement } from "#lib/delivery/model/route-retirement-readback.ts";
import type { RenderedApplication } from "#lib/delivery/model/application.ts";
import { DELIVERY_ENVIRONMENT_ANNOTATION } from "homelab/src/delivery-ownership.ts";
import { DeploymentDetailSchema } from "@shepherdjerred/delivery/contract";
import { renderApplication } from "#lib/delivery/model/application.ts";
import { requireModelRecipe } from "#lib/delivery/model/recipe.ts";
import { artifact, detail } from "#lib/delivery/model/testing.ts";

const app = "minecraft-tsmc-companion";
const revision = "2.0.0-1025448";
const source = { chart: app, targetRevision: revision };
const release: RetiredRouteRelease = {
  application: app,
  chart: app,
  namespace: "minecraft-tsmc",
  environmentId: "minecraft/tsmc",
  revision,
  source: () => structuredClone(source),
};

const companionRecipe = {
  kind: "kubernetes-application",
  application: {
    name: app,
    metadata: {
      labels: { "ci.sjer.red/managed-application": "true" },
      annotations: {
        "argocd.argoproj.io/sync-options": "Prune=false",
        "ci.sjer.red/application-lifecycle": "retain",
      },
      finalizers: [],
    },
    project: "workloads",
    destination: {
      server: "https://kubernetes.default.svc",
      namespace: "minecraft-tsmc",
    },
    source: {
      repoURL: "https://chartmuseum.tailnet-1a49.ts.net",
      chart: app,
    },
    syncOptions: [],
    ignoreDifferences: [],
    revisionHistoryLimit: 5,
    lifecycle: "retain",
  },
  chartComponent: `chart:${app}`,
  artifactParameters: {},
  runner: { service: "ci", component: "image:ci-base" },
  steps: [
    { kind: "apply-safety", instance: `application:${app}` },
    { kind: "sync", instance: `application:${app}` },
  ],
  oracle: { probes: [], tests: [] },
};

function renderedCompanion(): RenderedApplication {
  const chart = artifact({
    id: `chart/${app}`,
    component: `chart:${app}`,
    kind: "chart",
    uri: `https://chartmuseum.tailnet-1a49.ts.net/charts/${app}-${revision}.tgz`,
    version: revision,
    character: "b",
  });
  const base = detail(companionRecipe, chart);
  const current = DeploymentDetailSchema.parse({
    ...base,
    deployment: {
      ...base.deployment,
      serviceId: app,
      environmentId: "minecraft/tsmc",
    },
    versionSet: { ...base.versionSet, serviceId: app },
    configuration: { id: "config/1", content: {} },
  });
  const recipe = requireModelRecipe(current);
  if (recipe.kind !== "kubernetes-application")
    throw new Error("Expected a companion Kubernetes recipe");
  return renderApplication(current, recipe);
}

function canonicalManifests() {
  return [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "minecraft-tsmc-livemap",
        namespace: "minecraft-tsmc",
      },
      spec: {
        selector: { app: "minecraft-tsmc" },
        ports: [
          {
            name: "livemap",
            protocol: "TCP",
            port: 8100,
            targetPort: 8100,
          },
        ],
      },
    },
    {
      apiVersion: "networking.cfargotunnel.com/v1alpha1",
      kind: "TunnelBinding",
      metadata: {
        name: "apps-minecraft-tsmc-livemap-cf-tunnel",
        namespace: "minecraft-tsmc",
      },
      subjects: [
        {
          kind: "Service",
          name: "minecraft-tsmc-livemap",
          spec: { fqdn: "livemap.ts-mc.net" },
        },
      ],
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: {
        name: "apps-minecraft-tsmc-livemap-ingress",
        namespace: "minecraft-tsmc",
      },
      spec: {
        defaultBackend: {
          service: {
            name: "minecraft-tsmc-livemap",
            port: { number: 8100 },
          },
        },
        ingressClassName: "tailscale",
        tls: [{ hosts: ["minecraft-tsmc-livemap"] }],
      },
    },
  ];
}

function reader(
  options: {
    liveBinding?: ReturnType<typeof canonicalManifests>[number];
    missingResource?: string;
    resourceError?: Error;
  } = {},
) {
  const calls: string[] = [];
  const live = canonicalManifests().map((manifest, index) => {
    const selected =
      manifest.kind === "TunnelBinding" && options.liveBinding !== undefined
        ? options.liveBinding
        : manifest;
    const group = selected.apiVersion.includes("/")
      ? selected.apiVersion.slice(0, selected.apiVersion.indexOf("/"))
      : "";
    return {
      ...selected,
      metadata: {
        ...selected.metadata,
        uid: `canonical-${index.toString()}`,
        annotations: {
          "argocd.argoproj.io/tracking-id": `${app}:${group}/${selected.kind}:${selected.metadata.namespace}/${selected.metadata.name}`,
        },
        ...(selected.kind === "TunnelBinding"
          ? { finalizers: ["cfargotunnel.com/finalizer"] }
          : {}),
      },
    };
  });
  const observedApplication = {
    metadata: { uid: "app-uid" },
    operation: null,
    spec: { source: structuredClone(source), ignoreDifferences: [] },
    status: { operationState: { phase: "Succeeded" } },
  };
  return {
    calls,
    read: async (path: string): Promise<unknown> => {
      calls.push(path);
      if (path.endsWith("?refresh=hard"))
        return structuredClone(observedApplication);
      if (path.endsWith("/manifests?revision=" + revision))
        return {
          manifests: canonicalManifests().map((manifest) =>
            JSON.stringify(manifest),
          ),
        };
      if (path.endsWith("/managed-resources")) return { items: [] };
      if (path.includes("/resource?")) {
        if (options.resourceError !== undefined) throw options.resourceError;
        const query = new URLSearchParams(path.split("?")[1]);
        const kind = query.get("kind");
        const name = query.get("resourceName");
        if (kind === options.missingResource)
          throw new Error("Argo API returned HTTP 404");
        const manifest = live.find(
          (item) => item.kind === kind && item.metadata.name === name,
        );
        if (manifest === undefined)
          throw new Error("Argo API returned HTTP 404");
        return { manifest: JSON.stringify(manifest) };
      }
      if (path === app) return structuredClone(observedApplication);
      throw new Error(`Unexpected read ${path}`);
    },
  };
}

function ownedPruneOperationFixture() {
  const rendered = renderedCompanion();
  const requestId = "11111111-1111-4111-8111-111111111111";
  const operation = {
    sync: { revision: rendered.revision, prune: true },
    info: [
      { name: "ci.sjer.red/request-id", value: requestId },
      {
        name: "ci.sjer.red/operation-id",
        value: "22222222-2222-4222-8222-222222222222",
      },
    ],
  };
  const observed = {
    metadata: {
      ...rendered.body.metadata,
      uid: "app-uid",
      annotations: {
        ...rendered.body.metadata.annotations,
        [DELIVERY_ENVIRONMENT_ANNOTATION]: "minecraft/tsmc",
      },
    },
    spec: { source: rendered.source },
    status: {
      sync: { status: "Synced", revision: rendered.revision },
      health: { status: "Healthy" },
      operationState: {
        phase: "Succeeded",
        operation,
        syncResult: { revision: rendered.revision },
      },
    },
  };
  return { rendered, requestId, operation, observed };
}

function withAnotherStatusRequest(
  observed: ReturnType<typeof ownedPruneOperationFixture>["observed"],
  operation: ReturnType<typeof ownedPruneOperationFixture>["operation"],
) {
  return {
    ...observed,
    operation,
    status: {
      ...observed.status,
      operationState: {
        ...observed.status.operationState,
        operation: {
          info: [{ name: "ci.sjer.red/request-id", value: "another-request" }],
        },
      },
    },
  };
}

describe("Minecraft LiveMap route pruning", () => {
  it("passes the untouched settled Application to renderedRelease source validation", async () => {
    const { rendered, observed } = ownedPruneOperationFixture();
    const fixture = reader();
    const fallbackRead = fixture.read;
    fixture.read = async (path) => {
      if (path.endsWith("?refresh=hard") || path === app)
        return structuredClone(observed);
      return await fallbackRead(path);
    };

    await expect(
      livemapSyncPrunes(renderedRelease(rendered), fixture.read),
    ).resolves.toBe(false);
  });

  it("keeps an ordinary guarded sync available while the canonical target is still legacy", async () => {
    const legacyBinding = structuredClone(canonicalManifests()[1]);
    if (legacyBinding?.kind !== "TunnelBinding") throw new Error("fixture");
    legacyBinding.subjects = [
      {
        kind: "Service",
        name: "minecraft-tsmc-bluemap",
        spec: { fqdn: "livemap.ts-mc.net" },
      },
    ];
    const fixture = reader({ liveBinding: legacyBinding });

    await expect(livemapSyncPrunes(release, fixture.read)).resolves.toBe(false);
    expect(
      fixture.calls.some((path) => path.endsWith("/managed-resources")),
    ).toBe(false);
  });

  it("accepts the rendered Tailscale ingress and only the owned public TunnelBinding route", async () => {
    const fixture = reader();
    await expect(livemapSyncPrunes(release, fixture.read)).resolves.toBe(false);
    expect(
      fixture.calls.some((path) => path.includes("/managed-resources")),
    ).toBe(true);
    const ingress = canonicalManifests()[2];
    expect(ingress?.spec).toMatchObject({
      defaultBackend: {
        service: {
          name: "minecraft-tsmc-livemap",
          port: { number: 8100 },
        },
      },
      ingressClassName: "tailscale",
      tls: [{ hosts: ["minecraft-tsmc-livemap"] }],
    });
  });

  it("allows a missing canonical managed object to receive an ordinary non-pruning sync", async () => {
    const fixture = reader({ missingResource: "Ingress" });
    await expect(livemapSyncPrunes(release, fixture.read)).resolves.toBe(false);
  });

  it("surfaces authorization and network failures while reading canonical objects", async () => {
    const fixture = reader({
      resourceError: new Error("Argo API returned HTTP 403"),
    });
    await expect(livemapSyncPrunes(release, fixture.read)).rejects.toThrow(
      "Argo API returned HTTP 403",
    );
  });
});

describe("Minecraft LiveMap retirement readback", () => {
  it("refuses the shared enforcement-staging policy outside the two legacy identities", async () => {
    const fixture = reader();
    const originalRead = fixture.read;
    fixture.read = async (path) => {
      if (path.endsWith("/managed-resources"))
        return {
          items: [
            {
              group: "networking.k8s.io",
              kind: "NetworkPolicy",
              name: "enforcement-staging-minecraft-tsmc",
              namespace: "minecraft-tsmc",
              liveState: JSON.stringify({
                apiVersion: "networking.k8s.io/v1",
                kind: "NetworkPolicy",
                metadata: {
                  name: "enforcement-staging-minecraft-tsmc",
                  namespace: "minecraft-tsmc",
                  uid: "staging-policy-uid",
                },
                spec: {},
              }),
            },
          ],
        };
      return await originalRead(path);
    };
    await expect(livemapSyncPrunes(release, fixture.read)).rejects.toThrow(
      "unrelated or storage pruning",
    );
  });

  it("recovers a pruned LiveMap operation and waits if either legacy object remains", async () => {
    const { rendered, requestId, observed } = ownedPruneOperationFixture();
    const progress = applicationProgress(observed, rendered, requestId);
    if (!progress.settled) throw new Error("Expected owned prune readback");
    expect(progress).toMatchObject({
      settled: true,
      operationId: "22222222-2222-4222-8222-222222222222",
      livemapRetirement: true,
    });
    const legacyIngress = {
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: {
        name: "apps-minecraft-tsmc-bluemap-ingress",
        namespace: "minecraft-tsmc",
        finalizers: ["example.test/finalizer"],
      },
    };
    const reads: string[] = [];
    await expect(
      settledRouteRetirement({
        rendered,
        requestId,
        previous: progress,
        read: async (path) => {
          reads.push(path);
          return {
            items: [
              {
                group: "networking.k8s.io",
                kind: "Ingress",
                name: "apps-minecraft-tsmc-bluemap-ingress",
                namespace: "minecraft-tsmc",
                liveState: JSON.stringify(legacyIngress),
              },
            ],
          };
        },
      }),
    ).resolves.toBeNull();
    expect(reads).toEqual([`${app}/managed-resources`]);
  });

  it("recovers retirement scope only from the exact pending pruned request and revision", () => {
    const { rendered, requestId, operation, observed } =
      ownedPruneOperationFixture();
    const pending = applicationProgress(
      withAnotherStatusRequest(observed, operation),
      rendered,
      requestId,
    );
    expect(pending).toMatchObject({
      settled: false,
      requested: true,
      livemapRetirement: true,
    });
    const unrelatedPrune = applicationProgress(
      withAnotherStatusRequest(observed, {
        ...operation,
        sync: { revision: rendered.revision, prune: false },
      }),
      rendered,
      requestId,
    );
    expect(unrelatedPrune).toMatchObject({ settled: false, requested: true });
    expect(unrelatedPrune).not.toHaveProperty("livemapRetirement");
    const otherRevision = applicationProgress(
      withAnotherStatusRequest(observed, {
        ...operation,
        sync: { revision: "old", prune: true },
      }),
      rendered,
      requestId,
    );
    expect(otherRevision).not.toHaveProperty("livemapRetirement");
  });

  it("requires the same retirement marker on refreshed operation readback", async () => {
    const { rendered, requestId, operation, observed } =
      ownedPruneOperationFixture();
    const previous = applicationProgress(observed, rendered, requestId);
    if (!previous.settled) throw new Error("Expected owned prune readback");
    const changedOperation = {
      ...operation,
      sync: { revision: rendered.revision, prune: false },
    };
    await expect(
      settledRouteRetirement({
        rendered,
        requestId,
        previous,
        read: async (path) =>
          path.endsWith("/managed-resources")
            ? { items: [] }
            : {
                ...observed,
                status: {
                  ...observed.status,
                  operationState: {
                    ...observed.status.operationState,
                    operation: changedOperation,
                  },
                },
              },
      }),
    ).rejects.toThrow("Owned Minecraft LiveMap prune operation changed");
  });
});

describe("Minecraft LiveMap route guard scope", () => {
  it("requires the frozen render to contain the canonical route", async () => {
    const fixture = reader();
    fixture.read = async (path) => {
      fixture.calls.push(path);
      if (path.endsWith("?refresh=hard"))
        return {
          spec: { source: structuredClone(source), ignoreDifferences: [] },
        };
      if (path.includes("/manifests?revision=")) return { manifests: [] };
      throw new Error(`Unexpected read ${path}`);
    };
    await expect(livemapSyncPrunes(release, fixture.read)).rejects.toThrow(
      "canonical hostname and Service in the frozen render",
    );
  });

  it("refuses a simultaneous Argo operation before any prune decision", async () => {
    const fixture = reader();
    fixture.read = async (path) => {
      fixture.calls.push(path);
      if (path.endsWith("?refresh=hard"))
        return {
          operation: { sync: {} },
          spec: { source: structuredClone(source), ignoreDifferences: [] },
        };
      throw new Error(`Unexpected read ${path}`);
    };
    await expect(livemapSyncPrunes(release, fixture.read)).rejects.toThrow(
      "settled, owned Application operation",
    );
  });

  it("does not inspect or authorize another Application", async () => {
    const fixture = reader();
    await expect(
      livemapSyncPrunes(
        { ...release, application: "another-app" },
        fixture.read,
      ),
    ).resolves.toBe(false);
    expect(fixture.calls).toEqual([]);
  });
});
