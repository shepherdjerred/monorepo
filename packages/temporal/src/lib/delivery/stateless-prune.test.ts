import { describe, expect, test } from "vitest";
import {
  evaluateStatelessPrune,
  statelessObjectSyncPrunes,
  type StatelessPruneDecline,
} from "./stateless-prune.ts";
import type { RetiredRouteRelease } from "./retired-route-prune.ts";

const ignoreDecline = () => {
  // The decline itself is asserted in its own test.
};

const APP = "example-app";
const NAMESPACE = "example-ns";
const REVISION = "2.0.0-42";
const SOURCE = {
  repoURL: "https://charts.tailnet-1a49.ts.net",
  chart: APP,
  targetRevision: REVISION,
};

type FixtureObject = {
  apiVersion: string;
  group: string;
  kind: string;
  namespace?: string;
  name: string;
  uid?: string;
  trackingId?: string;
  annotations?: Record<string, string>;
  deletionTimestamp?: string;
  finalizers?: string[];
  ownerReferences?: unknown[];
  spec?: Record<string, unknown>;
  status?: Record<string, unknown>;
  nativeOverrides?: Record<string, unknown>;
};

function makeRelease(): RetiredRouteRelease {
  return {
    application: APP,
    chart: APP,
    namespace: NAMESPACE,
    environmentId: `${APP}/prod`,
    revision: REVISION,
    source: () => SOURCE,
  };
}

function makeNativeManifest(obj: FixtureObject) {
  const ns = obj.namespace ?? NAMESPACE;
  const uid = obj.uid ?? `uid-${obj.kind}-${obj.name}`;
  const trackingId =
    obj.trackingId ?? `${APP}:${obj.group}/${obj.kind}:${ns}/${obj.name}`;
  return {
    apiVersion: obj.apiVersion,
    kind: obj.kind,
    metadata: {
      name: obj.name,
      ...(obj.namespace === "" ? {} : { namespace: ns }),
      uid,
      ...(obj.deletionTimestamp === undefined
        ? {}
        : { deletionTimestamp: obj.deletionTimestamp }),
      ...(obj.finalizers === undefined ? {} : { finalizers: obj.finalizers }),
      ...(obj.ownerReferences === undefined
        ? {}
        : { ownerReferences: obj.ownerReferences }),
      annotations: {
        "argocd.argoproj.io/tracking-id": trackingId,
        ...obj.annotations,
      },
    },
    ...(obj.spec === undefined ? {} : { spec: obj.spec }),
    ...(obj.status === undefined ? {} : { status: obj.status }),
  };
}

function makeReader(options: {
  obsolete?: FixtureObject[];
  desired?: {
    apiVersion: string;
    kind: string;
    name: string;
    namespace?: string;
  }[];
  pods?: { ownerUid: string; phase: string }[];
  appAfterOverride?: Record<string, unknown>;
  operationPhase?: string;
  pendingOperation?: unknown;
}) {
  const obsolete = options.obsolete ?? [];
  const desired = options.desired ?? [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      name: APP,
      namespace: NAMESPACE,
    },
  ];
  const baseApp = {
    metadata: { uid: "app-uid-1" },
    ...(options.pendingOperation === undefined
      ? {}
      : { operation: options.pendingOperation }),
    spec: {
      source: SOURCE,
      destination: { namespace: NAMESPACE },
    },
    status: {
      operationState: { phase: options.operationPhase ?? "Succeeded" },
    },
  };

  return (path: string): Promise<unknown> => {
    if (path === `${APP}?refresh=hard`) {
      return Promise.resolve(baseApp);
    }
    if (path === APP) {
      return Promise.resolve(options.appAfterOverride ?? baseApp);
    }
    if (path === `${APP}/manifests?revision=${encodeURIComponent(REVISION)}`) {
      return Promise.resolve({
        manifests: desired.map((item) =>
          JSON.stringify({
            apiVersion: item.apiVersion,
            kind: item.kind,
            metadata: {
              name: item.name,
              ...(item.namespace === undefined
                ? {}
                : { namespace: item.namespace }),
            },
          }),
        ),
      });
    }
    if (path === `${APP}/managed-resources`) {
      return Promise.resolve({
        items: obsolete.map((obj) => {
          const live = makeNativeManifest(obj);
          return {
            group: obj.group,
            kind: obj.kind,
            namespace:
              obj.namespace === "" ? undefined : (obj.namespace ?? NAMESPACE),
            name: obj.name,
            liveState: JSON.stringify(live),
            targetState: "null",
          };
        }),
      });
    }
    if (path === `${APP}/resource-tree`) {
      return Promise.resolve({
        nodes: (options.pods ?? []).map((_pod, index) => ({
          group: "",
          version: "v1",
          kind: "Pod",
          namespace: NAMESPACE,
          name: `pod-${String(index)}`,
          uid: `pod-uid-${String(index)}`,
        })),
      });
    }
    if (path.startsWith(`${APP}/resource?`)) {
      const params = new URLSearchParams(path.slice(`${APP}/resource?`.length));
      const kind = params.get("kind");
      const name = params.get("resourceName");
      if (kind === "Pod") {
        const index = Number(name?.replace("pod-", "") ?? "-1");
        const pod = options.pods?.[index];
        return Promise.resolve({
          manifest: JSON.stringify({
            apiVersion: "v1",
            kind: "Pod",
            metadata: {
              name,
              namespace: NAMESPACE,
              ownerReferences: pod === undefined ? [] : [{ uid: pod.ownerUid }],
            },
            status: { phase: pod?.phase ?? "Succeeded" },
          }),
        });
      }
      const match = obsolete.find(
        (obj) => obj.kind === kind && obj.name === name,
      );
      if (match === undefined) {
        return Promise.reject(new Error(`Unexpected resource read: ${path}`));
      }
      const manifest = {
        ...makeNativeManifest(match),
        ...match.nativeOverrides,
      };
      return Promise.resolve({ manifest: JSON.stringify(manifest) });
    }
    return Promise.reject(new Error(`Unexpected Argo path: ${path}`));
  };
}

describe("statelessObjectSyncPrunes (AI-855) — allowlist and GVK classification", () => {
  test("returns false without pruning when there are no obsolete resources", async () => {
    const read = makeReader({ obsolete: [] });
    const result = await evaluateStatelessPrune(makeRelease(), read);
    expect(result).toEqual({
      allowed: false,
      reason: "no-obsolete-resources",
      candidates: [],
      refused: [],
    });
    expect(
      await statelessObjectSyncPrunes(makeRelease(), read, ignoreDecline),
    ).toBe(false);
  });

  test.each([
    {
      label: "NetworkPolicy",
      obj: {
        apiVersion: "networking.k8s.io/v1",
        group: "networking.k8s.io",
        kind: "NetworkPolicy",
        name: "old-netpol",
      },
    },
    {
      label: "Ingress",
      obj: {
        apiVersion: "networking.k8s.io/v1",
        group: "networking.k8s.io",
        kind: "Ingress",
        name: "retired-ingress",
      },
    },
    {
      label: "Service",
      obj: {
        apiVersion: "v1",
        group: "",
        kind: "Service",
        name: "retired-svc",
      },
    },
    {
      label: "ServiceMonitor",
      obj: {
        apiVersion: "monitoring.coreos.com/v1",
        group: "monitoring.coreos.com",
        kind: "ServiceMonitor",
        name: "retired-sm",
      },
    },
    {
      label: "Probe",
      obj: {
        apiVersion: "monitoring.coreos.com/v1",
        group: "monitoring.coreos.com",
        kind: "Probe",
        name: "probe-old",
      },
    },
    {
      label: "PrometheusRule",
      obj: {
        apiVersion: "monitoring.coreos.com/v1",
        group: "monitoring.coreos.com",
        kind: "PrometheusRule",
        name: "prometheus-old",
      },
    },
    {
      label: "ConfigMap",
      obj: {
        apiVersion: "v1",
        group: "",
        kind: "ConfigMap",
        name: "old-config",
      },
    },
    {
      label: "zero-replica Deployment",
      obj: {
        apiVersion: "apps/v1",
        group: "apps",
        kind: "Deployment",
        name: "retired-worker",
        spec: { replicas: 0 },
        status: { replicas: 0, readyReplicas: 0 },
      },
    },
    {
      label: "terminal Complete Job",
      obj: {
        apiVersion: "batch/v1",
        group: "batch",
        kind: "Job",
        name: "migration-job-1",
        uid: "job-uid-1",
        status: {
          active: 0,
          conditions: [{ type: "Complete", status: "True" }],
        },
      },
    },
    {
      label: "terminal Failed Job",
      obj: {
        apiVersion: "batch/v1",
        group: "batch",
        kind: "Job",
        name: "migration-job-2",
        uid: "job-uid-2",
        status: {
          active: 0,
          conditions: [{ type: "Failed", status: "True" }],
        },
      },
    },
  ])(
    "approves pruning for stateless orphan $label absent from target render",
    async ({ obj }) => {
      const read = makeReader({
        obsolete: [obj],
        pods:
          obj.kind === "Job"
            ? [{ ownerUid: obj.uid ?? "job-uid", phase: "Succeeded" }]
            : [],
      });
      const result = await evaluateStatelessPrune(makeRelease(), read);
      expect(result.allowed).toBe(true);
      expect(result.candidates).toHaveLength(1);
      expect(
        await statelessObjectSyncPrunes(makeRelease(), read, ignoreDecline),
      ).toBe(true);
    },
  );
});

describe("statelessObjectSyncPrunes (AI-855) — stateful and unknown GVK refusal", () => {
  test.each([
    {
      label: "PersistentVolumeClaim",
      obj: {
        apiVersion: "v1",
        group: "",
        kind: "PersistentVolumeClaim",
        name: "data-pvc",
      },
    },
    {
      label: "Secret",
      obj: {
        apiVersion: "v1",
        group: "",
        kind: "Secret",
        name: "app-secret",
      },
    },
    {
      label: "PostgreSQL (acid.zalan.do)",
      obj: {
        apiVersion: "acid.zalan.do/v1",
        group: "acid.zalan.do",
        kind: "postgresql",
        name: "app-postgresql",
      },
    },
    {
      label: "StatefulSet",
      obj: {
        apiVersion: "apps/v1",
        group: "apps",
        kind: "StatefulSet",
        name: "minecraft-tsmc",
      },
    },
    {
      label: "OnePasswordItem",
      obj: {
        apiVersion: "onepassword.com/v1",
        group: "onepassword.com",
        kind: "OnePasswordItem",
        name: "trmnl-archive-reader",
      },
    },
    {
      label: "unknown CRD",
      obj: {
        apiVersion: "example.com/v1",
        group: "example.com",
        kind: "CustomWidget",
        name: "widget-1",
      },
    },
    {
      label: "ServiceAccount",
      obj: {
        apiVersion: "v1",
        group: "",
        kind: "ServiceAccount",
        name: "worker-sa",
      },
    },
  ])("ALWAYS refuses stateful or unknown GVK: $label", async ({ obj }) => {
    const read = makeReader({ obsolete: [obj] });
    const result = await evaluateStatelessPrune(makeRelease(), read);
    expect(result.allowed).toBe(false);
    expect(result.refused).toEqual([
      expect.objectContaining({
        kind: obj.kind,
        name: obj.name,
        reason: "disallowed-gvk",
      }),
    ]);
    expect(
      await statelessObjectSyncPrunes(makeRelease(), read, ignoreDecline),
    ).toBe(false);
  });
});

describe("statelessObjectSyncPrunes (AI-855) — Deployment and Job proofs", () => {
  test("ALWAYS refuses non-zero Deployments (spec.replicas > 0, omitted spec.replicas, or live status.replicas > 0)", async () => {
    for (const deployment of [
      {
        apiVersion: "apps/v1",
        group: "apps",
        kind: "Deployment",
        name: "active-deploy",
        spec: { replicas: 1 },
        status: { replicas: 1 },
      },
      {
        apiVersion: "apps/v1",
        group: "apps",
        kind: "Deployment",
        name: "default-replicas-deploy",
        spec: {},
        status: { replicas: 0 },
      },
      {
        apiVersion: "apps/v1",
        group: "apps",
        kind: "Deployment",
        name: "draining-deploy",
        spec: { replicas: 0 },
        status: { replicas: 1 },
      },
    ]) {
      const read = makeReader({ obsolete: [deployment] });
      const result = await evaluateStatelessPrune(makeRelease(), read);
      expect(result.allowed).toBe(false);
      expect(result.refused[0]?.reason).toBe("non-zero-deployment");
      expect(
        await statelessObjectSyncPrunes(makeRelease(), read, ignoreDecline),
      ).toBe(false);
    }
  });

  test("ALWAYS refuses non-terminal Jobs (active > 0, no terminal condition, or running owned pod)", async () => {
    const runningJob = makeReader({
      obsolete: [
        {
          apiVersion: "batch/v1",
          group: "batch",
          kind: "Job",
          name: "running-job",
          uid: "job-running",
          status: { active: 1, conditions: [] },
        },
      ],
    });
    const runningResult = await evaluateStatelessPrune(
      makeRelease(),
      runningJob,
    );
    expect(runningResult.allowed).toBe(false);

    const runningPodJob = makeReader({
      obsolete: [
        {
          apiVersion: "batch/v1",
          group: "batch",
          kind: "Job",
          name: "pod-still-running",
          uid: "job-pod-running",
          status: {
            active: 0,
            conditions: [{ type: "Complete", status: "True" }],
          },
        },
      ],
      pods: [{ ownerUid: "job-pod-running", phase: "Running" }],
    });
    const podResult = await evaluateStatelessPrune(
      makeRelease(),
      runningPodJob,
    );
    expect(podResult.allowed).toBe(false);
    expect(podResult.refused[0]?.reason).toBe("non-terminal-job");
  });
});

describe("statelessObjectSyncPrunes (AI-855) — lifecycle and target-absence invariants", () => {
  test("ALWAYS refuses a mixed batch containing both a stateless orphan and a stateful or non-zero object", async () => {
    const read = makeReader({
      obsolete: [
        {
          apiVersion: "networking.k8s.io/v1",
          group: "networking.k8s.io",
          kind: "NetworkPolicy",
          name: "old-netpol",
        },
        {
          apiVersion: "v1",
          group: "",
          kind: "PersistentVolumeClaim",
          name: "app-pvc",
        },
      ],
    });
    const result = await evaluateStatelessPrune(makeRelease(), read);
    expect(result.allowed).toBe(false);
    expect(result.refused).toHaveLength(1);
    expect(result.refused[0]?.kind).toBe("PersistentVolumeClaim");
    expect(
      await statelessObjectSyncPrunes(makeRelease(), read, ignoreDecline),
    ).toBe(false);
  });

  test("ALWAYS refuses when an obsolete candidate is still present in the rendered target chart revision", async () => {
    const read = makeReader({
      obsolete: [
        {
          apiVersion: "networking.k8s.io/v1",
          group: "networking.k8s.io",
          kind: "NetworkPolicy",
          name: "still-rendered",
        },
      ],
      desired: [
        {
          apiVersion: "networking.k8s.io/v1",
          kind: "NetworkPolicy",
          name: "still-rendered",
          namespace: NAMESPACE,
        },
      ],
    });
    const result = await evaluateStatelessPrune(makeRelease(), read);
    expect(result.allowed).toBe(false);
    expect(result.refused[0]?.reason).toBe("present-in-target-render");
  });

  test("ALWAYS refuses Prune=false, hook, wrong tracking-id, deletionTimestamp, finalizers, or Application mutation mid-proof", async () => {
    const badCases: FixtureObject[] = [
      {
        apiVersion: "v1",
        group: "",
        kind: "ConfigMap",
        name: "protected-cm",
        annotations: { "argocd.argoproj.io/sync-options": "Prune=false" },
      },
      {
        apiVersion: "v1",
        group: "",
        kind: "ConfigMap",
        name: "hook-cm",
        annotations: { "argocd.argoproj.io/hook": "PreSync" },
      },
      {
        apiVersion: "v1",
        group: "",
        kind: "ConfigMap",
        name: "foreign-cm",
        trackingId: `other-app:/ConfigMap:${NAMESPACE}/foreign-cm`,
      },
      {
        apiVersion: "v1",
        group: "",
        kind: "ConfigMap",
        name: "deleting-cm",
        deletionTimestamp: "2026-12-16T00:00:00Z",
      },
      {
        apiVersion: "v1",
        group: "",
        kind: "ConfigMap",
        name: "finalized-cm",
        finalizers: ["example.com/hold"],
      },
    ];
    for (const obj of badCases) {
      const result = await evaluateStatelessPrune(
        makeRelease(),
        makeReader({ obsolete: [obj] }),
      );
      expect(result.allowed).toBe(false);
      expect(result.refused[0]?.reason).toBe("not-owned-or-unclean-lifecycle");
    }

    const mutated = makeReader({
      obsolete: [
        {
          apiVersion: "v1",
          group: "",
          kind: "ConfigMap",
          name: "old-cm",
        },
      ],
      appAfterOverride: {
        metadata: { uid: "app-uid-changed" },
        spec: { source: SOURCE, destination: { namespace: NAMESPACE } },
        status: { operationState: { phase: "Succeeded" } },
      },
    });
    const mutatedResult = await evaluateStatelessPrune(makeRelease(), mutated);
    expect(mutatedResult.allowed).toBe(false);
    if (!mutatedResult.allowed) {
      expect(mutatedResult.reason).toBe("application-changed-during-proof");
    }
  });
});

async function declines(read: (path: string) => Promise<unknown>) {
  const found: StatelessPruneDecline[] = [];
  await statelessObjectSyncPrunes(makeRelease(), read, (decline) => {
    found.push(decline);
  });
  return found;
}

describe("statelessObjectSyncPrunes — decline reasons", () => {
  const service = {
    apiVersion: "v1",
    group: "",
    kind: "Service",
    name: "retired-svc",
  };
  const account = {
    apiVersion: "v1",
    group: "",
    kind: "ServiceAccount",
    name: "retired-account",
  };

  test("counts what one refused kind holds back", async () => {
    expect(
      await declines(makeReader({ obsolete: [service, account] })),
    ).toEqual([
      {
        reason: "refused-disallowed-gvk",
        proven: 1,
        refused: { "disallowed-gvk /ServiceAccount": 1 },
      },
    ]);
  });

  test("names a proof that failed instead of swallowing it", async () => {
    expect(
      await declines(() => Promise.reject(new Error("Argo is unavailable"))),
    ).toEqual([
      {
        reason: "proof-failed: Argo is unavailable",
        proven: 0,
        refused: {},
      },
    ]);
  });

  test("stays silent when nothing is obsolete or everything is pruned", async () => {
    expect(await declines(makeReader({ obsolete: [] }))).toEqual([]);
    expect(await declines(makeReader({ obsolete: [service] }))).toEqual([]);
  });
});
