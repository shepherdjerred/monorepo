import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  DeploymentDetailSchema,
  type DeploymentDetail,
} from "@shepherdjerred/delivery/contract";
import { RecipeDefinitionSchema } from "@shepherdjerred/delivery/model-contract";
import type { ManagedResource } from "homelab/scripts/argocd/argocd-apply-safety.ts";
import { renderApplication } from "#lib/delivery/model/application.ts";
import { definition, temporal } from "./model-worker-fixture.ts";
import { retiredCentralWorkers } from "./worker-pool-fixture.ts";
import { provenRetiredHostPrunes } from "./worker-prune.ts";

const [retired, second] = retiredCentralWorkers(2);
if (retired === undefined || second === undefined)
  throw new Error("No retired fixture host");
const trackOf = (buildId: string) =>
  `delivery-wf-retained-${buildId.slice(0, 12)}`;
const track = trackOf(retired.buildId);

function withRetired(workers: unknown[] = [retired]): DeploymentDetail {
  const current = temporal([]);
  const pool = current.deployment.workerSnapshot;
  if (pool === null) throw new Error("The fixture has no worker pool");
  return DeploymentDetailSchema.parse({
    ...current,
    deployment: {
      ...current.deployment,
      workerSnapshot: { ...pool, versions: [...pool.versions, ...workers] },
    },
  });
}

function rendered(detail: DeploymentDetail) {
  const recipe = RecipeDefinitionSchema.parse(definition);
  if (recipe.kind !== "kubernetes-application")
    throw new Error("temporal is a Kubernetes application recipe");
  return renderApplication(detail, recipe);
}

type Live = {
  apiVersion: string;
  kind: string;
  metadata: {
    name: string;
    namespace: string;
    uid: string;
    annotations: Record<string, string>;
  };
};

function apiGroup(apiVersion: string) {
  return apiVersion.includes("/")
    ? apiVersion.slice(0, apiVersion.indexOf("/"))
    : "";
}

/** One live object Argo tracks for the temporal Application. */
function object(
  apiVersion: string,
  kind: string,
  name: string,
  extra: Record<string, unknown> = {},
): Live {
  return {
    apiVersion,
    kind,
    metadata: {
      name,
      namespace: "temporal",
      uid: `uid/${kind}/${name}`,
      annotations: {
        "argocd.argoproj.io/tracking-id": `temporal:${apiGroup(apiVersion)}/${kind}:temporal/${name}`,
      },
    },
    ...extra,
  };
}

function retiredHost(
  replicas = 0,
  build = retired?.buildId ?? "",
  name = track,
) {
  return [
    object("apps/v1", "Deployment", `temporal-${name}`, {
      spec: {
        replicas,
        template: {
          metadata: {
            labels: { "delivery.shepherdjerred.com/worker-build": build },
          },
        },
      },
      status: {},
    }),
    object("v1", "ServiceAccount", name),
    object("v1", "Service", `${name}-app-metrics`),
    object(
      "monitoring.coreos.com/v1",
      "ServiceMonitor",
      `${name}-app-metrics-service-monitor`,
    ),
  ];
}

function argo(detail: DeploymentDetail, live: Live[]) {
  const application = rendered(detail);
  const app = {
    metadata: {
      name: "temporal",
      uid: "app-uid",
      annotations: {
        "delivery.shepherdjerred.com/environment": "temporal/prod",
      },
    },
    spec: { source: structuredClone(application.source) },
    status: { operationState: { phase: "Succeeded", operation: { info: [] } } },
  };
  const kept = object("v1", "ConfigMap", "temporal-config");
  const managed: ManagedResource[] = [kept, ...live].map((resource) => ({
    ...(apiGroup(resource.apiVersion) === ""
      ? {}
      : { group: apiGroup(resource.apiVersion) }),
    kind: resource.kind,
    name: resource.metadata.name,
    namespace: "temporal",
    liveState: JSON.stringify(resource),
    targetState: resource === kept ? JSON.stringify(kept) : "null",
  }));
  const paths: string[] = [];
  const read = async (path: string): Promise<unknown> => {
    paths.push(path);
    await Promise.resolve();
    if (path === "temporal?refresh=hard" || path === "temporal") return app;
    if (path.startsWith("temporal/manifests?"))
      return { manifests: [JSON.stringify(kept)] };
    if (path === "temporal/managed-resources") return { items: managed };
    if (path.startsWith("temporal/resource?")) {
      const query = new URLSearchParams(path.slice(path.indexOf("?") + 1));
      const found = live.find(
        (resource) =>
          resource.metadata.name === query.get("resourceName") &&
          resource.kind === query.get("kind"),
      );
      if (found === undefined) throw new Error(`Unexpected resource ${path}`);
      return { manifest: JSON.stringify(found) };
    }
    throw new Error(`Unexpected read ${path}`);
  };
  return { application, app, read, paths };
}

const ManagedAnswer = z.object({ items: z.array(z.unknown()) });
const ManifestAnswer = z.object({ manifest: z.string() });
const LiveSchema = z.looseObject({
  apiVersion: z.string(),
  kind: z.string(),
  metadata: z.looseObject({
    name: z.string(),
    namespace: z.string(),
    uid: z.string(),
    annotations: z.record(z.string(), z.string()),
  }),
});

/** The identities a decision selects, as `Kind/name`. */
function names(
  decision: Awaited<ReturnType<typeof provenRetiredHostPrunes>>,
): string[] {
  if (decision === null) throw new Error("Not a worker Application");
  return decision.selected.map(({ kind, name }) => `${kind}/${name}`);
}

function identities(live: Live[]): string[] {
  return live.map(({ kind, metadata }) => `${kind}/${metadata.name}`);
}

describe("retired worker host pruning", () => {
  it("selects exactly the objects of a host an earlier retirement scaled to zero", async () => {
    const detail = withRetired();
    const host = retiredHost();
    const { application, read, paths } = argo(detail, host);
    const decision = await provenRetiredHostPrunes(detail, application, read);
    expect(names(decision)).toEqual(identities(host));
    expect(decision?.selected.map(({ uid }) => uid)).toEqual(
      host.map(({ metadata }) => metadata.uid),
    );
    expect(decision).toMatchObject({
      pending: { retainedHost: 4, other: 0 },
      refused: [],
    });
    expect(paths.filter((path) => path.includes("/resource?"))).toHaveLength(4);
  });

  it("selects nothing when nothing is obsolete", async () => {
    const detail = withRetired();
    const { application, read } = argo(detail, []);
    expect(await provenRetiredHostPrunes(detail, application, read)).toEqual({
      selected: [],
      pending: { retainedHost: 0, other: 0 },
      refused: [],
    });
  });

  it("does not consult Argo without a retired host or for another Application", async () => {
    const detail = temporal([]);
    const reads: string[] = [];
    const read = async (path: string): Promise<unknown> => {
      reads.push(path);
      await Promise.resolve();
      throw new Error("unexpected read");
    };
    expect(
      await provenRetiredHostPrunes(detail, rendered(detail), read),
    ).toMatchObject({
      selected: [],
      refused: [{ reason: "no-retired-host-in-pool" }],
    });
    const retiredDetail = withRetired();
    expect(
      await provenRetiredHostPrunes(
        retiredDetail,
        { ...rendered(retiredDetail), name: "scout-beta" },
        read,
      ),
    ).toBeNull();
    expect(reads).toEqual([]);
  });

  it("never selects an unrelated obsolete object, and says it stays", async () => {
    const detail = withRetired();
    const host = retiredHost();
    const { application, read, paths } = argo(detail, [
      object("v1", "ConfigMap", "temporal-removed-config"),
      object(
        "onepassword.com/v1",
        "OnePasswordItem",
        "temporal-removed-credential",
      ),
      ...host,
      object("v1", "Service", "temporal-removed-metrics-service"),
      // A kind the worker chart never renders for a host, whatever its name.
      object("v1", "ConfigMap", `${track}-config`),
    ]);
    const decision = await provenRetiredHostPrunes(detail, application, read);
    expect(names(decision)).toEqual(identities(host));
    expect(decision).toMatchObject({
      pending: { retainedHost: 4, other: 4 },
      refused: [
        {
          reason: "not-a-retained-host-object",
          objects: 4,
          example: "/ConfigMap temporal-removed-config",
        },
      ],
    });
    expect(paths.some((path) => path.includes("removed"))).toBe(false);
  });

  it("selects only the proven host when another host's build is missing from the pool", async () => {
    const detail = withRetired();
    const host = retiredHost();
    const { application, read } = argo(detail, [
      ...retiredHost(0, second.buildId, trackOf(second.buildId)),
      ...host,
    ]);
    const decision = await provenRetiredHostPrunes(detail, application, read);
    expect(names(decision)).toEqual(identities(host));
    expect(decision?.refused).toMatchObject([
      { reason: "build-not-retired-in-pool", objects: 4 },
    ]);
  });

  it("leaves a live host's objects alone", async () => {
    const detail = withRetired();
    const live = object(
      "v1",
      "Service",
      `delivery-wf-retained-${"a".repeat(12)}-app-metrics`,
    );
    const host = retiredHost();
    const { application, read } = argo(detail, [...host, live]);
    const decision = await provenRetiredHostPrunes(detail, application, read);
    expect(names(decision)).toEqual(identities(host));
    expect(decision?.refused).toMatchObject([
      { reason: "build-not-retired-in-pool", objects: 1 },
    ]);
  });

  it("keeps every object of a host whose Deployment still runs or serves another build", async () => {
    const detail = withRetired([retired, second]);
    const proven = retiredHost(0, second.buildId, trackOf(second.buildId));
    const stillRunning = retiredHost();
    const [deployment] = stillRunning;
    if (deployment === undefined) throw new Error("No fixture Deployment");
    Object.assign(deployment, { status: { replicas: 1, readyReplicas: 1 } });
    const unlabelled = retiredHost();
    Object.assign(unlabelled[0] ?? {}, {
      spec: { replicas: 0, template: { metadata: {} } },
    });
    for (const host of [
      retiredHost(1),
      unlabelled,
      retiredHost(0, "f".repeat(40)),
      stillRunning,
      // The Deployment is proven last, after its other objects passed.
      retiredHost(1).toReversed(),
    ]) {
      const { application, read } = argo(detail, [...host, ...proven]);
      const decision = await provenRetiredHostPrunes(detail, application, read);
      expect(names(decision)).toEqual(identities(proven));
      expect(decision?.refused).toMatchObject([
        { reason: "deployment-not-at-zero-for-its-build", objects: 4 },
      ]);
    }
  });

  it("keeps a host whose Deployment is managed but not obsolete, and finishes one whose Deployment is gone", async () => {
    const detail = withRetired();
    const [deployment, ...rest] = retiredHost();
    if (deployment === undefined) throw new Error("No fixture Deployment");
    const gone = argo(detail, rest);
    expect(
      names(await provenRetiredHostPrunes(detail, gone.application, gone.read)),
    ).toEqual(identities(rest));

    const { application, read } = argo(detail, rest);
    const managed = async (path: string) => {
      const answer = await read(path);
      return path === "temporal/managed-resources"
        ? {
            items: [
              ...ManagedAnswer.parse(answer).items,
              {
                group: "apps",
                kind: "Deployment",
                name: deployment.metadata.name,
                namespace: "temporal",
                liveState: JSON.stringify(deployment),
                targetState: JSON.stringify(deployment),
              },
            ],
          }
        : answer;
    };
    expect(
      await provenRetiredHostPrunes(detail, application, managed),
    ).toMatchObject({
      selected: [],
      refused: [{ reason: "deployment-still-managed", objects: 3 }],
    });
  });
});

describe("retired worker host pruning refusals", () => {
  it("refuses a host whose object changed UID, tracking, namespace or lifecycle", async () => {
    const detail = withRetired();
    const changes: ((service: Live) => void)[] = [
      (service) => {
        service.metadata.uid = "replaced";
      },
      (service) => {
        service.metadata.annotations["argocd.argoproj.io/tracking-id"] =
          "scout-beta:/Service:temporal/other";
      },
      (service) => {
        service.metadata.namespace = "other";
      },
      (service) => {
        Object.assign(service.metadata, { finalizers: ["example/hold"] });
      },
      (service) => {
        service.metadata.annotations["argocd.argoproj.io/sync-options"] =
          "Prune=false";
      },
    ];
    for (const change of changes) {
      const { application, read } = argo(detail, retiredHost());
      const changed = async (path: string) => {
        const answer = await read(path);
        if (!path.endsWith("kind=Service")) return answer;
        const service = LiveSchema.parse(
          JSON.parse(ManifestAnswer.parse(answer).manifest),
        );
        change(service);
        return { manifest: JSON.stringify(service) };
      };
      expect(
        await provenRetiredHostPrunes(detail, application, changed),
      ).toMatchObject({
        selected: [],
        refused: [{ reason: "not-the-exact-owned-object", objects: 4 }],
      });
    }
  });

  it("refuses while an operation runs, before reading any object", async () => {
    const detail = withRetired();
    const { application, app, read, paths } = argo(detail, retiredHost());
    for (const busy of [
      { ...app, operation: { sync: {} } },
      ...["Running", "Terminating"].map((phase) => ({
        ...app,
        status: {
          operationState: { ...app.status.operationState, phase },
        },
      })),
    ]) {
      expect(
        await provenRetiredHostPrunes(detail, application, async (path) =>
          path === "temporal?refresh=hard" ? busy : await read(path),
        ),
      ).toMatchObject({
        selected: [],
        refused: [{ reason: "application-operation-not-settled" }],
      });
    }
    expect(paths).toEqual([]);
  });

  it("refuses when the Application or its operation changed during inspection", async () => {
    const detail = withRetired();
    const { application, app, read } = argo(detail, retiredHost());
    for (const changed of [
      { ...app, metadata: { ...app.metadata, uid: "replaced" } },
      { ...app, operation: { sync: {} } },
      {
        ...app,
        status: {
          operationState: {
            phase: "Succeeded",
            operation: { info: [{ name: "another", value: "request" }] },
          },
        },
      },
    ]) {
      // Only the final readback reads the plain path; the first one refreshes.
      expect(
        await provenRetiredHostPrunes(detail, application, async (path) =>
          path === "temporal" ? changed : await read(path),
        ),
      ).toMatchObject({
        selected: [],
        refused: [{ reason: "application-changed-during-proof" }],
      });
    }
  });

  it("rejects an Application whose source is not the rendered revision", async () => {
    const detail = withRetired();
    const { application, app, read } = argo(detail, retiredHost());
    await expect(
      provenRetiredHostPrunes(detail, application, async (path) =>
        path === "temporal?refresh=hard"
          ? {
              ...app,
              spec: { source: { ...app.spec.source, targetRevision: "9.9.9" } },
            }
          : await read(path),
      ),
    ).rejects.toThrow(/source differs from the rendered exact source/u);
  });

  it("bounds one operation to whole hosts and defers the rest", async () => {
    const workers = retiredCentralWorkers(60);
    const detail = withRetired(workers);
    const { application, read } = argo(
      detail,
      workers.flatMap(({ buildId }) =>
        retiredHost(0, buildId, trackOf(buildId)),
      ),
    );
    const decision = await provenRetiredHostPrunes(detail, application, read);
    expect(decision?.selected).toHaveLength(200);
    expect(
      decision?.selected.filter(({ kind }) => kind === "Deployment"),
    ).toHaveLength(50);
    expect(decision?.refused).toMatchObject([
      { reason: "deferred-to-a-later-sync", objects: 40 },
    ]);
  });
});
