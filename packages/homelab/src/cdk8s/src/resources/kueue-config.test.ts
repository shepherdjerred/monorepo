import { describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  CI_CLUSTER_QUEUE,
  CI_GATE_CLUSTER_QUEUE,
  CI_GATE_LOCAL_QUEUE,
  CI_LIGHT_CLUSTER_QUEUE,
  CI_LIGHT_LOCAL_QUEUE,
  CI_MAINTENANCE_CLUSTER_QUEUE,
  CI_MAINTENANCE_LOCAL_QUEUE,
  DELIVERY_CLUSTER_QUEUE,
  createKueueConfig,
} from "@shepherdjerred/homelab/cdk8s/src/resources/kueue-config.ts";
import { createKueueApp } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/kueue.ts";
import { DELIVERY_STAGE_REQUESTS } from "homelab/src/delivery-stage-admission.ts";
import {
  CI_ADMISSION_BUDGET,
  CI_COMPUTE_WORKFLOWS,
  CI_GATE_WORKFLOWS,
  CI_LIGHT_WORKFLOWS,
} from "@shepherdjerred/homelab/cdk8s/src/misc/woodpecker.ts";
import { transitionRendering } from "@shepherdjerred/homelab/cdk8s/src/release-configuration.ts";
import { createBuildkitdDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/buildkitd.ts";
import { createCiRamPool } from "@shepherdjerred/homelab/cdk8s/src/resources/ci-ram-pool.ts";
import { createWoodpeckerAgent } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/agent.ts";
import { parseQuantity } from "@shepherdjerred/root-scripts/lib/ci/admission-budget.ts";
import { TURBO_VERIFY_TIER } from "@shepherdjerred/woodpecker-config-extension/src/pipeline/tiers.ts";

const ClusterQueueSchema = z.object({
  apiVersion: z.literal("kueue.x-k8s.io/v1beta2"),
  kind: z.literal("ClusterQueue"),
  metadata: z.object({ name: z.string() }).loose(),
  spec: z
    .object({
      namespaceSelector: z.object({
        matchLabels: z.record(z.string(), z.string()).optional(),
        matchExpressions: z
          .array(
            z.object({
              key: z.string(),
              operator: z.string(),
              values: z.array(z.string()),
            }),
          )
          .optional(),
      }),
      preemption: z.object({
        withinClusterQueue: z.string(),
        reclaimWithinCohort: z.string(),
      }),
      resourceGroups: z.array(
        z
          .object({
            coveredResources: z.array(z.string()),
            flavors: z.array(
              z
                .object({
                  resources: z.array(
                    z
                      .object({ name: z.string(), nominalQuota: z.string() })
                      .loose(),
                  ),
                })
                .loose(),
            ),
          })
          .loose(),
      ),
    })
    .loose(),
});

const CLUSTER_QUEUES = [
  CI_CLUSTER_QUEUE,
  CI_LIGHT_CLUSTER_QUEUE,
  CI_GATE_CLUSTER_QUEUE,
  CI_MAINTENANCE_CLUSTER_QUEUE,
  DELIVERY_CLUSTER_QUEUE,
];

const LocalQueueSchema = z.object({
  apiVersion: z.literal("kueue.x-k8s.io/v1beta2"),
  kind: z.literal("LocalQueue"),
  metadata: z.object({ name: z.string(), namespace: z.string() }).loose(),
  spec: z.object({ clusterQueue: z.string() }),
});

function synthDocuments(create: (chart: Chart) => unknown): unknown[] {
  const app = new App();
  const chart = new Chart(app, "test", {});
  create(chart);
  return app
    .synthYaml()
    .split(/^---$/m)
    .map((doc) => doc.trim())
    .filter((doc) => doc.length > 0)
    .map((document): unknown => parseYaml(document));
}

function clusterQueue(name: string): z.infer<typeof ClusterQueueSchema> {
  for (const document of synthDocuments(createKueueConfig)) {
    const result = ClusterQueueSchema.safeParse(document);
    if (result.success && result.data.metadata.name === name) {
      return result.data;
    }
  }
  throw new Error(`ClusterQueue ${name} was not synthesized`);
}

function quota(name: string, resource: string): string | undefined {
  return clusterQueue(name).spec.resourceGroups[0]?.flavors[0]?.resources.find(
    (entry) => entry.name === resource,
  )?.nominalQuota;
}

/** A queue's quota as a plain number of cores or bytes. */
function quantity(name: string, resource: "cpu" | "memory"): number {
  const value = quota(name, resource);
  if (value === undefined) throw new Error(`${name} has no ${resource} quota`);
  return parseQuantity(value);
}

const GIB = 2 ** 30;
const MIB = 2 ** 20;

type Requests = { readonly cpu: number; readonly memory: number };

/** What liskov must hold: every Kueue queue, and what runs beside them. */
type NodeBudget = {
  readonly compute: Requests;
  /** Every other queue: each reserves capacity no other queue can use. */
  readonly reserves: readonly Requests[];
  /** Requests of the pods resident on liskov outside Kueue. */
  readonly resident: Requests;
  /** Memory a RAM workspace pool holds outside every container. */
  readonly ramPool: number;
  /** The budget's stated `nodeOvercommit`. */
  readonly overcommit: Requests;
};

const requestsOf = (name: string): Requests => ({
  cpu: quantity(name, "cpu"),
  memory: quantity(name, "memory"),
});

/**
 * liskov's allocatable capacity, read 2026-12-04: 32 threads and 123.49 GiB,
 * less the kubelet's systemReserved (2 CPU, 24Gi: 16 GiB of ZFS ARC and the
 * kernel), kubeReserved (1 CPU, 4Gi) and the 4Gi hard eviction threshold
 * (`src/talos/liskov/patches/kubelet.yaml`).
 */
const LISKOV_ALLOCATABLE = { cpu: 29, memory: 95_939_924 * 2 ** 10 };

/**
 * Requests of the node daemons on liskov that this repository renders
 * elsewhere or not at all, read 2026-12-04: kube-system (flannel and
 * kube-proxy) 300m and 150Mi, the OpenEBS ZFS node plugin 100m and 256Mi,
 * node-exporter and the four disk and ZFS collectors 210m and 320Mi, promtail
 * 100m and 256Mi, ci-cache 100m and 128Mi, loki-canary 10m and 64Mi, and
 * node-feature-discovery 5m and 64Mi.
 */
const NODE_DAEMON_REQUESTS = { cpu: 0.825, memory: 1238 * 2 ** 20 };

/**
 * The most the four reserves (light, gates, maintenance worker and Delivery)
 * held at once: 7-day maximum to 2026-12-04T04:00Z of their summed Kueue CPU
 * reservations, 5-minute samples. Their nominal total is 6.
 */
const RESERVES_PEAK_CPU = 3.5;

/**
 * How far a stated overcommit may exceed the real overage. Any more is room
 * a queue could grow into without the budget saying so.
 */
const OVERCOMMIT_SLACK: Requests = { cpu: 0.5, memory: 0.5 * GIB };

const VERIFY: Requests = {
  cpu: parseQuantity(TURBO_VERIFY_TIER.cpuRequest),
  memory: parseQuantity(TURBO_VERIFY_TIER.memoryRequest),
};

const shown = (resource: keyof Requests, value: number) =>
  resource === "cpu"
    ? `${value.toFixed(3)} CPU`
    : `${(value / GIB).toFixed(3)}Gi`;

/**
 * Every queue full at once, plus the resident requests and the RAM pool, must
 * fit liskov's allocatable capacity plus the stated overcommit, and the
 * stated overcommit must be no larger than that need. A pod admitted past
 * allocatable waits in the scheduler; CI pods run at `batch-low`, which never
 * preempts.
 */
function overcommitViolations(budget: NodeBudget): string[] {
  return (["cpu", "memory"] as const).flatMap((resource) => {
    const everyQueue =
      budget.compute[resource] +
      budget.reserves.reduce((sum, queue) => sum + queue[resource], 0) +
      budget.resident[resource] +
      (resource === "memory" ? budget.ramPool : 0);
    const overage = Math.max(0, everyQueue - LISKOV_ALLOCATABLE[resource]);
    const stated = budget.overcommit[resource];
    if (overage > stated) {
      return [
        `${resource}: every queue full needs ${shown(resource, overage)} over allocatable; nodeOvercommit states ${shown(resource, stated)}`,
      ];
    }
    if (stated - overage > OVERCOMMIT_SLACK[resource]) {
      return [
        `${resource}: nodeOvercommit states ${shown(resource, stated)}, but every queue full needs only ${shown(resource, overage)} over allocatable`,
      ];
    }
    return [];
  });
}

/**
 * CPU bounds how many verify pods run at once. Two at a time left ready PRs
 * waiting 25-40 minutes at Kueue in ordinary bursts; five at a time (CPU
 * requests halved) drove liskov to 79-93% busy and timed out unrelated steps.
 * Three fit liskov's measured headroom: beside every reserve full they need
 * no CPU overcommit, and the full compute queue fits beside the reserves'
 * measured peak.
 */
function verifySlotViolations(
  budget: NodeBudget,
  verify: Requests = VERIFY,
): string[] {
  const reserved = (resource: keyof Requests) =>
    budget.reserves.reduce((sum, queue) => sum + queue[resource], 0);
  const violations: string[] = [];
  if (Math.floor(budget.compute.cpu / verify.cpu) !== 3) {
    violations.push(
      "cpu: the compute queue must hold exactly three verify pods",
    );
  }
  if (Math.floor(budget.compute.memory / verify.memory) < 3) {
    violations.push("memory: the compute queue must hold three verify pods");
  }
  if (
    3 * verify.cpu + reserved("cpu") + budget.resident.cpu >
    LISKOV_ALLOCATABLE.cpu
  ) {
    violations.push(
      "cpu: three verify pods beside every reserve exceed allocatable",
    );
  }
  if (
    3 * verify.memory +
      reserved("memory") +
      budget.resident.memory +
      budget.ramPool >
    LISKOV_ALLOCATABLE.memory + budget.overcommit.memory
  ) {
    violations.push(
      "memory: three verify pods beside every reserve exceed allocatable plus the stated overcommit",
    );
  }
  if (
    budget.compute.cpu + RESERVES_PEAK_CPU + budget.resident.cpu >
    LISKOV_ALLOCATABLE.cpu
  ) {
    violations.push(
      "cpu: a full compute queue beside the reserves' measured peak exceeds allocatable",
    );
  }
  return violations;
}

/** The same budget with a larger compute queue. */
const grow = (budget: NodeBudget, by: Partial<Requests>): NodeBudget => ({
  ...budget,
  compute: {
    cpu: budget.compute.cpu + (by.cpu ?? 0),
    memory: budget.compute.memory + (by.memory ?? 0),
  },
});

const nodeFitViolations = (budget: NodeBudget) => [
  ...overcommitViolations(budget),
  ...verifySlotViolations(budget),
];

const RequestingContainerSchema = z
  .object({
    resources: z
      .object({ requests: z.record(z.string(), z.string()).optional() })
      .loose()
      .optional(),
  })
  .loose();

const WorkloadSchema = z
  .object({
    kind: z.enum(["Deployment", "StatefulSet", "DaemonSet"]),
    spec: z
      .object({
        replicas: z.number().int().nonnegative().optional(),
        template: z.object({
          spec: z
            .object({
              containers: z.array(RequestingContainerSchema),
              initContainers: z.array(RequestingContainerSchema).optional(),
            })
            .loose(),
        }),
      })
      .loose(),
  })
  .loose();

/**
 * Requests of the long-running workloads a chart renders onto liskov: each
 * pod's effective request (its containers together, or its largest init
 * container if that is larger) times its replicas. A DaemonSet here runs on
 * liskov alone, so it counts once.
 */
function renderedRequests(create: (chart: Chart) => unknown): {
  cpu: number;
  memory: number;
} {
  const total = { cpu: 0, memory: 0 };
  for (const document of synthDocuments(create)) {
    const workload = WorkloadSchema.safeParse(document);
    if (!workload.success) continue;
    const { replicas = 1, template } = workload.data.spec;
    for (const resource of ["cpu", "memory"] as const) {
      const request = (container: z.infer<typeof RequestingContainerSchema>) =>
        parseQuantity(container.resources?.requests?.[resource] ?? "0");
      const containers = template.spec.containers.reduce(
        (sum, container) => sum + request(container),
        0,
      );
      const init = Math.max(
        0,
        ...(template.spec.initContainers ?? []).map((container) =>
          request(container),
        ),
      );
      total[resource] += replicas * Math.max(containers, init);
    }
  }
  return total;
}

/**
 * Requests resident on liskov outside Kueue, derived rather than measured so
 * a new agent or a larger buildkitd counts against the node at once: the
 * Woodpecker agents and buildkitd as rendered, plus the node daemons.
 */
const RESIDENT = [
  renderedRequests(createWoodpeckerAgent),
  renderedRequests(createBuildkitdDeployment),
  NODE_DAEMON_REQUESTS,
].reduce((sum, part) => ({
  cpu: sum.cpu + part.cpu,
  memory: sum.memory + part.memory,
}));

const RAM_POOL = parseQuantity(CI_ADMISSION_BUDGET.ramPool.memory);

/**
 * The RAM workspace pool's pod. Its pool container requests `ramPool`, which
 * the budget charges on its own; the pod's CPU and any other container's
 * memory are resident like any other pod's.
 */
const RAM_POOL_POD = renderedRequests(createCiRamPool);

/** The budget as this repository renders it. */
function renderedNodeBudget(): NodeBudget {
  return {
    compute: requestsOf(CI_CLUSTER_QUEUE),
    reserves: CLUSTER_QUEUES.filter((name) => name !== CI_CLUSTER_QUEUE).map(
      (name) => requestsOf(name),
    ),
    resident: {
      cpu: RESIDENT.cpu + RAM_POOL_POD.cpu,
      memory: RESIDENT.memory + RAM_POOL_POD.memory - RAM_POOL,
    },
    ramPool: RAM_POOL,
    overcommit: {
      cpu: parseQuantity(CI_ADMISSION_BUDGET.nodeOvercommit.cpu),
      memory: parseQuantity(CI_ADMISSION_BUDGET.nodeOvercommit.memory),
    },
  };
}

/**
 * The budget chosen on 2026-12-04 for a 13Gi RAM workspace pool beside three
 * verify slots. Memory cannot fit both outright: the third slot needs about
 * 62Gi of compute memory, and the pool leaves room for 51.25Gi. So the
 * maintenance and gate reserves shrink to their pods' requests (500m and 1Gi;
 * four 128Mi gate pods) and the budget states the remaining 8.25Gi as
 * overcommit. Its resident requests are the rendered ones, which include the
 * pool's two agents (100m and 128Mi each), its route publisher (10m, 32Mi) and
 * the pool pod's own 10m.
 */
const RAM_POOL_NODE_BUDGET: NodeBudget = {
  compute: { cpu: 23, memory: 62 * GIB },
  reserves: [
    { cpu: 2, memory: 8 * GIB }, // light
    { cpu: 1, memory: 512 * MIB }, // gates
    { cpu: 0.5, memory: 1 * GIB }, // maintenance worker
    { cpu: 2, memory: 8 * GIB }, // one Delivery stage Job
  ],
  // The rendered requests now include the pool's two agents and its pod.
  resident: renderedNodeBudget().resident,
  ramPool: 13 * GIB,
  overcommit: { cpu: 2, memory: 8448 * MIB },
};

function localQueues(): z.infer<typeof LocalQueueSchema>[] {
  return synthDocuments(createKueueConfig)
    .map((document) => LocalQueueSchema.safeParse(document))
    .filter((result) => result.success)
    .map((result) => result.data);
}

function synthKueueAppDocuments(): unknown[] {
  return synthDocuments(createKueueApp);
}

describe("kueue-config", () => {
  it("disables Kueue readiness eviction for long-running CI", () => {
    const documents = synthKueueAppDocuments();
    const application = documents.find(
      (document) =>
        z
          .object({
            kind: z.literal("Application"),
            metadata: z.object({ name: z.literal("kueue") }).loose(),
          })
          .loose()
          .safeParse(document).success,
    );
    const config = z
      .object({
        spec: z.object({
          source: z.object({
            helm: z.object({
              valuesObject: z.object({
                managerConfig: z.object({
                  controllerManagerConfigYaml: z.string(),
                }),
              }),
            }),
          }),
        }),
      })
      .parse(application);
    const kueueConfig: unknown = parseYaml(
      config.spec.source.helm.valuesObject.managerConfig
        .controllerManagerConfigYaml,
    );
    expect(
      z
        .object({
          managedJobsNamespaceSelector: z.object({
            matchLabels: z.object({
              "kueue.x-k8s.io/managed-namespace": z.literal("true"),
            }),
          }),
          featureGates: z.object({
            DisableWaitForPodsReady: z.literal(true),
          }),
          objectRetentionPolicies: z.object({
            workloads: z.object({
              afterFinished: z.literal("24h"),
              afterDeactivatedByKueue: z.literal("24h"),
            }),
          }),
        })
        .parse(kueueConfig),
    ).toBeDefined();
  });

  it("covers pods and ephemeral-storage alongside cpu and memory", () => {
    // Every CI container requests ephemeral-storage, and Kueue refuses a
    // workload requesting a resource its ClusterQueue does not cover: if this
    // drifts, every build sits gated forever. Regression guard for the
    // 2026-07-24 freeze.
    for (const name of CLUSTER_QUEUES) {
      expect(
        clusterQueue(name).spec.resourceGroups[0]?.coveredResources,
      ).toEqual(["cpu", "memory", "pods", "ephemeral-storage"]);
    }
  });

  it("takes the CI budget from its language-neutral source", () => {
    expect(quota(CI_CLUSTER_QUEUE, "cpu")).toBe("23");
    expect(quota(CI_CLUSTER_QUEUE, "memory")).toBe("62Gi");
    expect(quota(CI_CLUSTER_QUEUE, "ephemeral-storage")).toBe("56Gi");
    // The light reserve's CPU and 6Gi of its memory came out of compute; the
    // rest of its memory and its ephemeral storage came from node slack.
    expect(quota(CI_LIGHT_CLUSTER_QUEUE, "cpu")).toBe("2");
    expect(quota(CI_LIGHT_CLUSTER_QUEUE, "memory")).toBe("8Gi");
    expect(quota(CI_LIGHT_CLUSTER_QUEUE, "ephemeral-storage")).toBe("8Gi");
    expect(quota(CI_GATE_CLUSTER_QUEUE, "cpu")).toBe("1");
    expect(quota(CI_GATE_CLUSTER_QUEUE, "memory")).toBe("512Mi");
    expect(quota(CI_GATE_CLUSTER_QUEUE, "ephemeral-storage")).toBe("4Gi");
    expect(CI_ADMISSION_BUDGET.quota).toEqual({
      cpu: "26",
      memory: "72192Mi",
      "ephemeral-storage": "68Gi",
    });
    expect(CI_ADMISSION_BUDGET.ramPool).toEqual({ memory: "13Gi" });
  });
});

describe("kueue-config on liskov's allocatable capacity", () => {
  it("charges the RAM pool pod's reservation once, as ramPool", () => {
    // The pod requests at least the reservation, so the rest of its requests
    // count as resident without charging the reservation twice.
    expect(RAM_POOL).toBe(13 * GIB);
    expect(RAM_POOL_POD.memory).toBeGreaterThanOrEqual(RAM_POOL);
  });

  it("fits the rendered budget on liskov within its stated overcommit, with three verify slots", () => {
    // Kueue admits against each queue alone, so an admitted pod can still sit
    // unschedulable when the queues together exceed the node. CPU states
    // 1.75: 23 + 2 + 1 + 0.5 + 2 + 1.94 = 30.44 against 29, and 30.65 once
    // the RAM workspace agents render. Memory states 8.25Gi: 79.5Gi + 6.95Gi
    // + 13Gi = 99.45Gi against 91.49Gi, and 99.74Gi with the RAM agents.
    expect(nodeFitViolations(renderedNodeBudget())).toEqual([]);
  });

  it("accepts the chosen RAM-pool budget only with its stated memory overcommit", () => {
    // 62 + 8 + 0.5 + 1 + 8 + 7.24 + 13 = 99.74Gi against 91.49Gi: 8.25Gi over.
    expect(nodeFitViolations(RAM_POOL_NODE_BUDGET)).toEqual([]);
    const unstated = {
      ...RAM_POOL_NODE_BUDGET,
      overcommit: { ...RAM_POOL_NODE_BUDGET.overcommit, memory: 0 },
    };
    expect(nodeFitViolations(unstated)).toContainEqual(
      expect.stringMatching(/^memory: every queue full needs 8\.24\dGi/u),
    );
  });

  it("fails when a queue grows without raising the stated overcommit", () => {
    const rendered = renderedNodeBudget();
    expect(nodeFitViolations(grow(rendered, { memory: GIB }))).toContainEqual(
      expect.stringMatching(/^memory: every queue full needs/u),
    );
    expect(nodeFitViolations(grow(rendered, { cpu: 1 }))).toContainEqual(
      expect.stringMatching(/^cpu: every queue full needs/u),
    );
    expect(
      nodeFitViolations(grow(RAM_POOL_NODE_BUDGET, { memory: GIB })),
    ).toContainEqual(expect.stringMatching(/^memory: every queue full needs/u));
    // A light reserve that grows counts the same as compute.
    const [light, ...others] = RAM_POOL_NODE_BUDGET.reserves;
    expect(
      nodeFitViolations({
        ...RAM_POOL_NODE_BUDGET,
        reserves: [
          { cpu: light?.cpu ?? 0, memory: (light?.memory ?? 0) + GIB },
          ...others,
        ],
      }),
    ).toContainEqual(expect.stringMatching(/^memory: every queue full needs/u));
  });

  it("rejects a stated overcommit larger than the need, which a queue could grow into unstated", () => {
    expect(
      nodeFitViolations({
        ...RAM_POOL_NODE_BUDGET,
        overcommit: { ...RAM_POOL_NODE_BUDGET.overcommit, memory: 10 * GIB },
      }),
    ).toEqual([
      expect.stringMatching(/^memory: nodeOvercommit states 10\.000Gi/u),
    ]);
  });

  it("keeps every queue's ephemeral storage within liskov's allocatable ephemeral storage", () => {
    // Measured 2026-11-27: liskov reports 897,666,186,597 bytes (about 836
    // GiB) of allocatable ephemeral storage.
    const LISKOV_ALLOCATABLE_EPHEMERAL_GIB = 836;
    const queuedGib = CLUSTER_QUEUES.map((name) => {
      const storage = quota(name, "ephemeral-storage") ?? "";
      if (!/^\d+Gi$/u.test(storage)) {
        throw new Error(
          `${name} ephemeral-storage quota is not whole Gi: ${storage}`,
        );
      }
      return Number.parseInt(storage, 10);
    }).reduce((total, gib) => total + gib, 0);
    expect(queuedGib).toBeLessThanOrEqual(LISKOV_ALLOCATABLE_EPHEMERAL_GIB);
  });

  it("admits three verify pods, never four or two, beside every reserve within liskov's allocatable", () => {
    // 3 x 7 + 5.5 + 1.94 = 28.44 CPU against 29, and 60 + 17.5 + 6.95 + 13 =
    // 97.45Gi against 91.49Gi plus the stated 8.25Gi; a full compute queue at
    // the reserves' measured peak needs 23 + 3.5 + 1.94 = 28.44 CPU.
    const rendered = renderedNodeBudget();
    expect(verifySlotViolations(rendered)).toEqual([]);
    // At 5 CPU four would fit; at 8, two.
    for (const cpu of [5, 8]) {
      expect(verifySlotViolations(rendered, { ...VERIFY, cpu })).toContain(
        "cpu: the compute queue must hold exactly three verify pods",
      );
    }
  });
});

describe("kueue-config queue wiring", () => {
  /**
   * Counted in pods, not workflows: a workflow has its step and each of its
   * services admitted at once. Sized so the pods quota never binds before the
   * agent's workflow cap does.
   */
  it("sizes the pods backstop from the workflow cap and services", () => {
    const perWorkflow = 1 + CI_ADMISSION_BUDGET.maxServicesPerWorkflow;
    expect(quota(CI_CLUSTER_QUEUE, "pods")).toBe(
      String(CI_COMPUTE_WORKFLOWS * perWorkflow),
    );
    expect(quota(CI_GATE_CLUSTER_QUEUE, "pods")).toBe(
      String(CI_GATE_WORKFLOWS),
    );
    // A light workflow has no services and runs one pod at a time.
    expect(quota(CI_LIGHT_CLUSTER_QUEUE, "pods")).toBe(
      String(CI_LIGHT_WORKFLOWS),
    );
    // PR 12, main 10 and maintenance 1.
    expect(CI_COMPUTE_WORKFLOWS).toBe(23);
    expect(CI_LIGHT_WORKFLOWS).toBe(4);
    expect(CI_GATE_WORKFLOWS).toBe(4);
  });

  it("admits declared executor namespaces only on the compute queue, and never preempts", () => {
    for (const name of [
      CI_CLUSTER_QUEUE,
      CI_LIGHT_CLUSTER_QUEUE,
      CI_GATE_CLUSTER_QUEUE,
      CI_MAINTENANCE_CLUSTER_QUEUE,
    ]) {
      const { spec } = clusterQueue(name);
      expect(spec.namespaceSelector).toEqual(
        name === CI_CLUSTER_QUEUE
          ? {
              matchExpressions: [
                {
                  key: "kubernetes.io/metadata.name",
                  operator: "In",
                  values: [
                    "woodpecker-ci",
                    "delivery-worker-jobs",
                    "delivery-platform-jobs",
                    "delivery-image-refresh-jobs",
                    // Qualification runs join under transition rendering.
                    ...(transitionRendering() ? ["mc-sandbox"] : []),
                  ],
                },
              ],
            }
          : { matchLabels: { "kubernetes.io/metadata.name": "woodpecker-ci" } },
      );
      // Kueue stops a plain pod by deleting it, which Woodpecker would read
      // as a step that succeeded.
      expect(spec.preemption).toEqual({
        withinClusterQueue: "Never",
        reclaimWithinCohort: "Never",
      });
    }
  });

  /**
   * `default` is what makes Kueue queue a pod that names no queue, which is
   * every pod Woodpecker creates. The maintenance worker names its own queue
   * so it never holds CI quota.
   */
  it("queues unlabelled CI pods by default and the maintenance worker apart", () => {
    expect(
      localQueues().map(({ metadata, spec }) => [
        metadata.namespace,
        metadata.name,
        spec.clusterQueue,
      ]),
    ).toEqual([
      ["woodpecker-ci", "default", CI_CLUSTER_QUEUE],
      ["woodpecker-ci", CI_LIGHT_LOCAL_QUEUE, CI_LIGHT_CLUSTER_QUEUE],
      ["woodpecker-ci", CI_GATE_LOCAL_QUEUE, CI_GATE_CLUSTER_QUEUE],
      [
        "woodpecker-ci",
        CI_MAINTENANCE_LOCAL_QUEUE,
        CI_MAINTENANCE_CLUSTER_QUEUE,
      ],
    ]);
  });

  /**
   * A waiting Delivery Job already outranked every CI pod, yet Kueue admits
   * smaller CI pods past a head that does not fit. Only quota CI cannot borrow
   * gives it precedence, and only quota outside CI's leaves CI's intact.
   */
  it("reserves exactly one Delivery stage Job beside the CI budget", () => {
    const { spec } = clusterQueue(DELIVERY_CLUSTER_QUEUE);
    expect(spec.namespaceSelector).toEqual({
      matchExpressions: [
        {
          key: "kubernetes.io/metadata.name",
          operator: "In",
          values: ["delivery-worker-jobs", "delivery-platform-jobs"],
        },
      ],
    });
    expect(spec.preemption).toEqual({
      withinClusterQueue: "Never",
      reclaimWithinCohort: "Never",
    });
    for (const [resource, request] of Object.entries({
      ...DELIVERY_STAGE_REQUESTS,
      pods: "1",
    })) {
      expect(quota(DELIVERY_CLUSTER_QUEUE, resource)).toBe(request);
    }
    // In a cohort, idle quota is lent away and, without preemption, is only
    // returned as the borrower finishes.
    for (const name of CLUSTER_QUEUES) {
      expect(clusterQueue(name).spec).not.toHaveProperty("cohortName");
    }
  });
});

describe("Kueue priority and controller integration", () => {
  it("defines independent admission priorities for main, ready PRs and drafts", () => {
    const PrioritySchema = z.object({
      kind: z.literal("WorkloadPriorityClass"),
      apiVersion: z.literal("kueue.x-k8s.io/v1beta2"),
      metadata: z.object({ name: z.string() }),
      value: z.number(),
    });
    const priorities = synthDocuments(createKueueConfig)
      .map((document) => PrioritySchema.safeParse(document))
      .filter((result) => result.success)
      .map((result) => [result.data.metadata.name, result.data.value]);
    expect(priorities).toEqual([
      ["ci-main", 300],
      ["ci-ready", 200],
      ["ci-draft", 100],
    ]);
  });

  /** Woodpecker creates bare pods; without `pod`, Kueue admits nothing. */
  it("integrates plain pods as well as Jobs", () => {
    const application = synthKueueAppDocuments()
      .map((document) =>
        z
          .object({
            kind: z.literal("Application"),
            spec: z.object({
              source: z.object({
                helm: z.object({
                  valuesObject: z.object({
                    managerConfig: z.object({
                      controllerManagerConfigYaml: z.string(),
                    }),
                  }),
                }),
              }),
            }),
          })
          .safeParse(document),
      )
      .find((result) => result.success);
    if (application?.success !== true) {
      throw new Error("Kueue Application was not synthesized");
    }
    const config = z
      .object({ integrations: z.object({ frameworks: z.array(z.string()) }) })
      .parse(
        parseYaml(
          application.data.spec.source.helm.valuesObject.managerConfig
            .controllerManagerConfigYaml,
        ),
      );
    expect(config.integrations.frameworks).toEqual(["batch/job", "pod"]);
  });

  it("scrapes Kueue through the one selected ServiceMonitor", () => {
    const documents = synthKueueAppDocuments();
    const application = documents.find(
      (document) =>
        z
          .object({
            kind: z.literal("Application"),
            metadata: z.object({ name: z.literal("kueue") }).loose(),
            spec: z
              .object({
                source: z
                  .object({
                    helm: z
                      .object({
                        valuesObject: z
                          .object({
                            enablePrometheus: z.literal(false),
                          })
                          .loose(),
                      })
                      .loose(),
                  })
                  .loose(),
              })
              .loose(),
          })
          .loose()
          .safeParse(document).success,
    );
    expect(application).toBeDefined();

    const serviceMonitor = documents.find(
      (document) =>
        z
          .object({
            kind: z.literal("ServiceMonitor"),
            metadata: z
              .object({
                name: z.literal("kueue-controller-manager-metrics"),
                namespace: z.literal("kueue-system"),
                labels: z.object({ release: z.literal("prometheus") }).loose(),
              })
              .loose(),
            spec: z
              .object({
                selector: z.object({
                  matchLabels: z.object({
                    "app.kubernetes.io/instance": z.literal("kueue"),
                    "app.kubernetes.io/name": z.literal("kueue"),
                    "control-plane": z.literal("controller-manager"),
                  }),
                }),
              })
              .loose(),
          })
          .loose()
          .safeParse(document).success,
    );
    expect(serviceMonitor).toBeDefined();
  });
});
