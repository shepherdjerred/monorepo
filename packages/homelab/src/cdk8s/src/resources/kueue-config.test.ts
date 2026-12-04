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

const queuedTotal = (resource: "cpu" | "memory") =>
  CLUSTER_QUEUES.reduce((total, name) => total + quantity(name, resource), 0);

/** Every queue but compute: each reserves capacity no other queue can use. */
const reservesTotal = (resource: "cpu" | "memory") =>
  queuedTotal(resource) - quantity(CI_CLUSTER_QUEUE, resource);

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
    kind: z.enum(["Deployment", "StatefulSet"]),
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
 * container if that is larger) times its replicas.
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
    expect(quota(CI_CLUSTER_QUEUE, "memory")).toBe("64Gi");
    expect(quota(CI_CLUSTER_QUEUE, "ephemeral-storage")).toBe("56Gi");
    // The light reserve's CPU and 6Gi of its memory came out of compute; the
    // rest of its memory and its ephemeral storage came from node slack.
    expect(quota(CI_LIGHT_CLUSTER_QUEUE, "cpu")).toBe("2");
    expect(quota(CI_LIGHT_CLUSTER_QUEUE, "memory")).toBe("8Gi");
    expect(quota(CI_LIGHT_CLUSTER_QUEUE, "ephemeral-storage")).toBe("8Gi");
    expect(quota(CI_GATE_CLUSTER_QUEUE, "cpu")).toBe("1");
    expect(quota(CI_GATE_CLUSTER_QUEUE, "memory")).toBe("2Gi");
    expect(quota(CI_GATE_CLUSTER_QUEUE, "ephemeral-storage")).toBe("4Gi");
    expect(CI_ADMISSION_BUDGET.quota).toEqual({
      cpu: "26",
      memory: "74Gi",
      "ephemeral-storage": "68Gi",
    });
  });
});

describe("kueue-config on liskov's allocatable capacity", () => {
  it("keeps every queue's memory plus resident requests and the RAM pool within liskov's allocatable memory", () => {
    // Kueue admits against each queue alone, so an admitted pod can still sit
    // unschedulable when the queues together exceed the node. Memory states
    // no overcommit, so every admitted pod schedules at once.
    const queued = queuedTotal("memory");
    const ramPool = parseQuantity(CI_ADMISSION_BUDGET.ramPool.memory);
    expect(queued + RESIDENT.memory + ramPool).toBeLessThanOrEqual(
      LISKOV_ALLOCATABLE.memory +
        parseQuantity(CI_ADMISSION_BUDGET.nodeOvercommit.memory),
    );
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

  it("keeps every queue's cpu plus resident requests within liskov's allocatable cpu and the stated overcommit", () => {
    // Every queue full at once may exceed allocatable by the stated
    // overcommit: 23 + 2 + 1 + 1 + 2 + 1.93 = 30.93 against 29 + 2.
    expect(queuedTotal("cpu") + RESIDENT.cpu).toBeLessThanOrEqual(
      LISKOV_ALLOCATABLE.cpu +
        parseQuantity(CI_ADMISSION_BUDGET.nodeOvercommit.cpu),
    );
    // The overcommit only bites while every reserve is full at once. At the
    // reserves' measured peak a full compute queue still schedules:
    // 23 + 3.5 + 1.93 = 28.43 against 29.
    expect(
      quantity(CI_CLUSTER_QUEUE, "cpu") + RESERVES_PEAK_CPU + RESIDENT.cpu,
    ).toBeLessThanOrEqual(LISKOV_ALLOCATABLE.cpu);
  });

  /**
   * CPU bounds how many verify pods run at once. Two at a time left ready PRs
   * waiting 25-40 minutes at Kueue in ordinary bursts; five at a time (CPU
   * requests halved) drove liskov to 79-93% busy and timed out unrelated
   * steps. Three fit liskov's measured headroom.
   */
  it("admits three verify pods, never four, beside every reserve within liskov's allocatable", () => {
    const verify = {
      cpu: parseQuantity(TURBO_VERIFY_TIER.cpuRequest),
      memory: parseQuantity(TURBO_VERIFY_TIER.memoryRequest),
    };
    const compute = {
      cpu: quantity(CI_CLUSTER_QUEUE, "cpu"),
      memory: quantity(CI_CLUSTER_QUEUE, "memory"),
    };
    expect(Math.floor(compute.cpu / verify.cpu)).toBe(3);
    expect(Math.floor(compute.memory / verify.memory)).toBeGreaterThanOrEqual(
      3,
    );
    // Three verify pods, every reserve full and the resident requests fit
    // with no overcommit: 21 + 6 + 1.93 = 28.93 CPU against 29, and
    // 60Gi + 20Gi + 6.96Gi (+ the RAM pool) against 91.49Gi.
    expect(
      3 * verify.cpu + reservesTotal("cpu") + RESIDENT.cpu,
    ).toBeLessThanOrEqual(LISKOV_ALLOCATABLE.cpu);
    expect(
      3 * verify.memory +
        reservesTotal("memory") +
        RESIDENT.memory +
        parseQuantity(CI_ADMISSION_BUDGET.ramPool.memory),
    ).toBeLessThanOrEqual(LISKOV_ALLOCATABLE.memory);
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
