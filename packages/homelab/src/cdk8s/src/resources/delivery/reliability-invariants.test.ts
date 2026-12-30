import { App, Chart, Size } from "cdk8s";
import { Cpu, DeploymentStrategy, PercentOrAbsolute } from "cdk8s-plus-31";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createTemporalDomainWorker } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/domain-worker.ts";
import {
  chartObjectsOf,
  SynthesizedObjectSchema,
  synthesizedCharts,
  type SynthesizedObject,
} from "@shepherdjerred/homelab/cdk8s/src/testing/synthesized-charts.ts";

const TWO_GIB_BYTES = 2 * 1024 ** 3;

const BINARY_SUFFIX_MULTIPLIERS = new Map<string, number>([
  ["Ki", 1024],
  ["Mi", 1024 ** 2],
  ["Gi", 1024 ** 3],
  ["Ti", 1024 ** 4],
  ["Pi", 1024 ** 5],
  ["Ei", 1024 ** 6],
]);

const DECIMAL_SUFFIX_MULTIPLIERS = new Map<string, number>([
  ["k", 1e3],
  ["K", 1e3],
  ["M", 1e6],
  ["G", 1e9],
  ["T", 1e12],
  ["P", 1e15],
  ["E", 1e18],
]);

function parseKubernetesMemoryBytes(quantity: string): number {
  const match = /^(\d+(?:\.\d+)?)([KMGTPE]i|[kKMGTPE])?$/u.exec(
    quantity.trim(),
  );
  if (match === null) {
    throw new Error(`Unsupported Kubernetes memory quantity: "${quantity}"`);
  }
  const numericValue = Number(match[1]);
  const suffix = match[2];
  if (!Number.isFinite(numericValue) || numericValue < 0) {
    throw new Error(`Invalid Kubernetes memory value: "${quantity}"`);
  }
  if (suffix === undefined) {
    return numericValue;
  }
  const multiplier =
    BINARY_SUFFIX_MULTIPLIERS.get(suffix) ??
    DECIMAL_SUFFIX_MULTIPLIERS.get(suffix);
  if (multiplier === undefined) {
    throw new Error(`Unknown Kubernetes memory suffix: "${suffix}"`);
  }
  return numericValue * multiplier;
}

const ContainerResourcesSchema = z
  .object({
    limits: z.record(z.string(), z.unknown()).optional(),
    requests: z.record(z.string(), z.unknown()).optional(),
  })
  .loose();

const ContainerSchema = z
  .object({
    name: z.string(),
    resources: ContainerResourcesSchema.optional(),
  })
  .loose();

const VolumeSchema = z
  .object({
    name: z.string(),
    persistentVolumeClaim: z
      .object({ claimName: z.string() })
      .loose()
      .optional(),
  })
  .loose();

const PodSpecSchema = z
  .object({
    initContainers: z.array(ContainerSchema).optional(),
    containers: z.array(ContainerSchema).optional(),
    volumes: z.array(VolumeSchema).optional(),
    terminationGracePeriodSeconds: z.number().optional(),
  })
  .loose();

const DeploymentStrategySchema = z
  .object({
    type: z.string(),
    rollingUpdate: z
      .object({
        maxSurge: z.union([z.number(), z.string()]).optional(),
        maxUnavailable: z.union([z.number(), z.string()]).optional(),
      })
      .loose()
      .optional(),
  })
  .loose();

const DeploymentSpecSchema = z
  .object({
    replicas: z.number().optional(),
    strategy: DeploymentStrategySchema.optional(),
    template: z
      .object({
        spec: PodSpecSchema,
      })
      .loose(),
  })
  .loose();

const WorkloadPodSpecSchema = z
  .object({
    template: z
      .object({
        spec: PodSpecSchema,
      })
      .loose()
      .optional(),
    jobTemplate: z
      .object({
        spec: z
          .object({
            template: z
              .object({
                spec: PodSpecSchema,
              })
              .loose(),
          })
          .loose(),
      })
      .loose()
      .optional(),
  })
  .loose();

const WORKLOAD_KINDS = new Set([
  "Deployment",
  "StatefulSet",
  "DaemonSet",
  "Job",
  "CronJob",
]);

function extractPodSpec(
  object: SynthesizedObject,
): z.infer<typeof PodSpecSchema> | undefined {
  if (!WORKLOAD_KINDS.has(object.kind)) {
    return undefined;
  }
  const parsed = WorkloadPodSpecSchema.parse(object.spec);
  return parsed.template?.spec ?? parsed.jobTemplate?.spec.template.spec;
}

type SqliteImportFinding = {
  chart: string;
  workload: string;
  memoryLimit: string | undefined;
};

function findSqliteImportContainers(
  charts: ReadonlyMap<string, SynthesizedObject[]>,
): SqliteImportFinding[] {
  const findings: SqliteImportFinding[] = [];
  for (const [chartName, objects] of charts) {
    for (const object of objects) {
      const podSpec = extractPodSpec(object);
      if (podSpec === undefined) {
        continue;
      }
      const containers = [
        ...(podSpec.initContainers ?? []),
        ...(podSpec.containers ?? []),
      ].filter((container) => container.name === "sqlite-import");
      for (const container of containers) {
        findings.push({
          chart: chartName,
          workload: object.metadata.name,
          memoryLimit: z
            .string()
            .optional()
            .parse(container.resources?.limits?.["memory"]),
        });
      }
    }
  }
  return findings;
}

function deploymentsByName(objects: readonly SynthesizedObject[]) {
  return new Map(
    objects
      .filter((object) => object.kind === "Deployment")
      .map((object) => [
        object.metadata.name,
        DeploymentSpecSchema.parse(object.spec),
      ]),
  );
}

function expectStatelessRollingWorkers(
  deployments: ReadonlyMap<string, z.infer<typeof DeploymentSpecSchema>>,
  workerNames: readonly string[],
) {
  for (const workerName of workerNames) {
    const spec = deployments.get(workerName);
    expect(spec, `${workerName} Deployment missing`).toBeDefined();
    const pvcVolumes = (spec?.template.spec.volumes ?? []).filter(
      (volume) => volume.persistentVolumeClaim !== undefined,
    );
    expect(
      pvcVolumes,
      `${workerName} must mount zero PVCs to use RollingUpdate`,
    ).toEqual([]);
    expect(spec?.strategy, `${workerName} strategy`).toEqual({
      type: "RollingUpdate",
      rollingUpdate: {
        maxSurge: 1,
        maxUnavailable: 0,
      },
    });
  }
}

describe("CDK8s reliability manifest invariants", () => {
  let charts: ReadonlyMap<string, SynthesizedObject[]>;

  beforeAll(async () => {
    charts = await synthesizedCharts();
  });

  it("parses Kubernetes memory quantities accurately", () => {
    expect(parseKubernetesMemoryBytes("2Gi")).toBe(TWO_GIB_BYTES);
    expect(parseKubernetesMemoryBytes("2048Mi")).toBe(TWO_GIB_BYTES);
    expect(parseKubernetesMemoryBytes("4Gi")).toBe(4 * 1024 ** 3);
    expect(parseKubernetesMemoryBytes("512Mi")).toBe(512 * 1024 ** 2);
    expect(parseKubernetesMemoryBytes("2147483648")).toBe(TWO_GIB_BYTES);
    expect(() => parseKubernetesMemoryBytes("2GB")).toThrow();
  });

  it("uses zero-downtime RollingUpdate for stateless Delivery workers and keeps Recreate for the single-executor platform worker", () => {
    const deployments = deploymentsByName(
      chartObjectsOf(charts, "delivery-control-plane"),
    );

    expectStatelessRollingWorkers(deployments, [
      "temporal-delivery-worker",
      "temporal-delivery-workflows",
    ]);

    const platformWorker = deployments.get("temporal-delivery-platform-worker");
    expect(
      platformWorker,
      "temporal-delivery-platform-worker Deployment missing",
    ).toBeDefined();
    expect(platformWorker?.strategy).toEqual({ type: "Recreate" });
  });

  it("uses zero-downtime RollingUpdate for stateless Temporal activity workers and keeps Recreate for RWO PVC and singleton event-bridge workers", () => {
    const deployments = deploymentsByName(
      chartObjectsOf(charts, "temporal-workers"),
    );

    expectStatelessRollingWorkers(deployments, [
      "temporal-temporal-gateway",
      "temporal-temporal-infra-worker",
      "temporal-temporal-billing-worker",
      "temporal-temporal-reports-worker",
      "temporal-temporal-merge-worker",
    ]);

    // RWO PVC workers (repo, scout) and the singleton Home Assistant WebSocket
    // event-bridge worker (home) must stay on Recreate so two pods never
    // overlap on shared claims or duplicate live home-automation actions.
    for (const recreateWorker of [
      "temporal-temporal-repo-worker",
      "temporal-temporal-scout-worker",
      "temporal-temporal-home-worker",
    ]) {
      const spec = deployments.get(recreateWorker);
      expect(spec, `${recreateWorker} Deployment missing`).toBeDefined();
      expect(spec?.strategy, `${recreateWorker} strategy`).toEqual({
        type: "Recreate",
      });
    }
  });

  it("defaults Temporal domain workers to Recreate and honors explicit strategy and terminationGracePeriodSeconds", () => {
    const app = new App();
    const chart = new Chart(app, "domain-worker-strategy-test", {
      namespace: "temporal",
    });
    createTemporalDomainWorker(chart, {
      name: "default-worker",
      deploymentName: "default-worker",
      component: "default-worker",
      cpuRequest: Cpu.millis(100),
      memoryRequest: Size.mebibytes(256),
      envVariables: {},
    });
    createTemporalDomainWorker(chart, {
      name: "rolling-worker",
      deploymentName: "rolling-worker",
      component: "rolling-worker",
      cpuRequest: Cpu.millis(100),
      memoryRequest: Size.mebibytes(256),
      envVariables: {},
      strategy: DeploymentStrategy.rollingUpdate({
        maxSurge: PercentOrAbsolute.absolute(1),
        maxUnavailable: PercentOrAbsolute.absolute(0),
      }),
      terminationGracePeriodSeconds: 60,
    });
    app.synthYaml();

    const deployments = new Map(
      z
        .array(SynthesizedObjectSchema)
        .parse(chart.toJson())
        .filter((object) => object.kind === "Deployment")
        .map((object) => [
          object.metadata.name,
          DeploymentSpecSchema.parse(object.spec),
        ]),
    );

    expect(deployments.get("default-worker")?.strategy).toEqual({
      type: "Recreate",
    });
    expect(deployments.get("rolling-worker")?.strategy).toEqual({
      type: "RollingUpdate",
      rollingUpdate: { maxSurge: 1, maxUnavailable: 0 },
    });
    expect(
      deployments.get("rolling-worker")?.template.spec
        .terminationGracePeriodSeconds,
    ).toBe(60);
  });

  it("gives every sqlite-import container across all synthesized charts at least a 2Gi memory limit", () => {
    const discovered = findSqliteImportContainers(charts);

    expect(discovered.map((entry) => entry.chart).sort()).toEqual(
      expect.arrayContaining(["alert-dashboard", "flags", "mail"]),
    );
    for (const entry of discovered) {
      expect(
        entry.memoryLimit,
        `${entry.chart}/${entry.workload} sqlite-import must declare resources.limits.memory`,
      ).toBeDefined();
      if (entry.memoryLimit === undefined) {
        continue;
      }
      const memoryLimitBytes = parseKubernetesMemoryBytes(entry.memoryLimit);
      expect(
        memoryLimitBytes,
        `${entry.chart}/${entry.workload} sqlite-import memory limit (${entry.memoryLimit}) must be >= 2Gi`,
      ).toBeGreaterThanOrEqual(TWO_GIB_BYTES);
    }
  });
});
