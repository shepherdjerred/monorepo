import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { temporalProducerEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/merge/producers.ts";
import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  Cpu,
  Deployment,
  DeploymentStrategy,
  type EnvValue,
  Pods,
  SeccompProfileType,
  Service,
  ServiceAccount,
  Volume,
} from "cdk8s-plus-31";
import {
  setRevisionHistoryLimit,
  setDeploymentPriorityClass,
  withCommonProps,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import { temporalWorkerHealthProbes } from "./worker-health.ts";
import { temporalErrorReportingEnvironment } from "./error-reporting.ts";
import { BATCH_PRIORITY } from "@shepherdjerred/homelab/cdk8s/src/misc/priority-classes.ts";

type GlitterWorkerDefinition = {
  name: "temporal-glitter-context-worker" | "temporal-discord-archive-worker";
  component: "glitter-context-worker" | "discord-archive-worker";
  envVariables: Record<string, EnvValue>;
  cpuRequest: Cpu;
  cpuLimit: Cpu;
  memoryRequest: Size;
  memoryLimit: Size;
};

function createGlitterWorker(
  chart: Chart,
  definition: GlitterWorkerDefinition,
): Deployment {
  const serviceAccount = new ServiceAccount(
    chart,
    `${definition.name}-service-account`,
    { metadata: { name: definition.name } },
  );
  const deployment = new Deployment(chart, definition.name, {
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    metadata: {
      ...(chart.node.id === "temporal-workers"
        ? { name: `temporal-${definition.name}` }
        : {}),
      annotations: { "argocd.argoproj.io/sync-wave": "3" },
    },
    serviceAccount,
    automountServiceAccountToken: false,
    securityContext: { fsGroup: 1000 },
    podMetadata: {
      labels: {
        app: "temporal-worker",
        component: definition.component,
      },
    },
  });

  setRevisionHistoryLimit(deployment, 5);
  setDeploymentPriorityClass(deployment, BATCH_PRIORITY);

  const container = deployment.addContainer(
    withCommonProps({
      name: definition.name,
      image: firstPartyImageRecipe("temporal-worker"),
      ports: [
        { number: 9464, name: "metrics" },
        { number: 9465, name: "app-metrics" },
      ],
      securityContext: {
        user: 1000,
        group: 1000,
        readOnlyRootFilesystem: false,
        seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
      },
      resources: {
        cpu: {
          request: definition.cpuRequest,
          limit: definition.cpuLimit,
        },
        memory: {
          request: definition.memoryRequest,
          limit: definition.memoryLimit,
        },
      },
      ...temporalWorkerHealthProbes(),
      envVariables: {
        ...definition.envVariables,
        ...temporalErrorReportingEnvironment(),
      },
    }),
  );

  const tmpVolume = Volume.fromEmptyDir(
    chart,
    `${definition.name}-tmp`,
    `${definition.component}-tmp`,
  );
  container.mount("/tmp", tmpVolume);

  const selector = Pods.select(chart, `${definition.name}-selector`, {
    labels: { component: definition.component },
  });
  const sdkMetricsComponent = `${definition.component}-sdk-metrics`;
  new Service(chart, `${definition.name}-metrics-service`, {
    selector,
    metadata: {
      ...(chart.node.id === "temporal-workers"
        ? { name: `temporal-${definition.name}-metrics-service` }
        : {}),
      labels: { component: sdkMetricsComponent },
    },
    ports: [{ port: 9464, name: "metrics" }],
  });
  createServiceMonitor(chart, {
    name: `${definition.name}-metrics`,
    matchLabels: { component: sdkMetricsComponent },
  });

  const appMetricsComponent = `${definition.component}-app-metrics`;
  new Service(chart, `${definition.name}-app-metrics-service`, {
    metadata: {
      name: `${definition.name}-app-metrics`,
      labels: { component: appMetricsComponent },
    },
    selector,
    ports: [{ name: "app-metrics", port: 9465, targetPort: 9465 }],
  });
  createServiceMonitor(chart, {
    name: `${definition.name}-app-metrics`,
    port: "app-metrics",
    interval: "30s",
    matchLabels: { component: appMetricsComponent },
  });

  return deployment;
}

export function createTemporalGlitterWorkers(
  chart: Chart,
  props: {
    archiveEnvVariables: Record<string, EnvValue>;
    contextEnvVariables: Record<string, EnvValue>;
  },
): {
  archiveDeployment: Deployment;
  contextDeployment: Deployment;
} {
  return {
    archiveDeployment: createGlitterWorker(chart, {
      name: "temporal-discord-archive-worker",
      component: "discord-archive-worker",
      envVariables: props.archiveEnvVariables,
      cpuRequest: Cpu.millis(250),
      cpuLimit: Cpu.units(1),
      // Measured p95 working set (7d, 2026-10-31) is 326Mi; archive runs
      // burst toward 2.7Gi within the limit.
      memoryRequest: Size.mebibytes(352),
      memoryLimit: Size.gibibytes(4),
    }),
    contextDeployment: createGlitterWorker(chart, {
      name: "temporal-glitter-context-worker",
      component: "glitter-context-worker",
      envVariables: {
        ...props.contextEnvVariables,
        ...temporalProducerEnv(chart, "glitter-context-worker"),
      },
      // 30d CPU p99 0.05 cores, peak 0.12 (5m rate); the 2-core limit covers
      // bursts.
      cpuRequest: Cpu.millis(250),
      cpuLimit: Cpu.units(2),
      // Measured p95 working set (7d, 2026-10-31) is 319Mi, max 1.7Gi.
      memoryRequest: Size.mebibytes(320),
      memoryLimit: Size.gibibytes(6),
    }),
  };
}
