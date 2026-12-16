import type { Chart, Size } from "cdk8s";
import {
  Capability,
  type Cpu,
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
  DEFAULT_POD_DNS,
  setRevisionHistoryLimit,
  withCommonProps,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import { ServiceMonitorSpecEndpointsMetricRelabelingsAction } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com.ts";
import { temporalWorkerHealthProbes } from "./worker-health.ts";
import {
  REPORTING_WORKER_COMPONENTS,
  temporalErrorReportingEnvironment,
} from "./error-reporting.ts";
import { temporalFeatureFlagEnvironment } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/feature-flags.ts";
import { TEMPORAL_SDK_METRICS_PORT } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";

export type TemporalDomainWorkerProps = {
  name: string;
  /** Stable native identity for a reviewed resource API contract; other workers retain CDK names. */
  deploymentName?: string;
  component: string;
  syncWave?: number;
  podLabels?: Record<string, string>;
  envVariables: Record<string, EnvValue>;
  ports?: { number: number; name: string }[];
  cpuRequest: Cpu;
  memoryRequest: Size;
  cpuLimit?: Cpu;
  memoryLimit?: Size;
  automountServiceAccountToken?: boolean;
  serviceAccount?: ServiceAccount;
  volumeMounts?: readonly {
    path: string;
    volume: Volume;
    readOnly?: boolean;
  }[];
  /**
   * Every domain worker except billing reads the `temporal-call-graph-tracing`
   * flag via the credentialless Flags snapshot endpoint and defaults to true.
   */
  featureFlagsEnabled?: boolean;
  /**
   * Reviewed node-installed Localhost seccomp profile (for example the Talos
   * Bubblewrap profile on `torvalds`) applied to the container only while
   * keeping the worker non-root (UID/GID 1000) and dropping `ALL` capabilities.
   */
  sandboxSeccompProfile?: string;
};

export function createTemporalDomainWorker(
  chart: Chart,
  props: TemporalDomainWorkerProps,
): Deployment {
  const selection =
    chart.node.id === "delivery-control-plane"
      ? "delivery-control-plane"
      : "temporal-worker";
  const field = ["temporal-workers", "delivery-control-plane"].includes(
    chart.node.id,
  )
    ? "images"
    : "dependencies";
  const serviceAccount =
    props.serviceAccount ??
    new ServiceAccount(chart, `${props.name}-service-account`, {
      metadata: {
        name: props.name,
        ...(props.syncWave === undefined
          ? {}
          : {
              annotations: {
                "argocd.argoproj.io/sync-wave": String(props.syncWave),
              },
            }),
      },
    });
  const deploymentName =
    props.deploymentName ??
    (chart.node.id === "temporal-workers"
      ? `temporal-${props.name}`
      : undefined);
  const deployment = new Deployment(chart, props.name, {
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    dns: DEFAULT_POD_DNS,
    metadata: {
      ...(deploymentName === undefined ? {} : { name: deploymentName }),
      annotations: {
        "argocd.argoproj.io/sync-wave": String(props.syncWave ?? 3),
      },
    },
    serviceAccount,
    automountServiceAccountToken: props.automountServiceAccountToken ?? false,
    securityContext: { fsGroup: 1000 },
    podMetadata: {
      labels: {
        app: "temporal-worker",
        component: props.component,
        ...props.podLabels,
      },
    },
  });
  setRevisionHistoryLimit(deployment, 5);

  const container = deployment.addContainer(
    withCommonProps({
      name: props.name,
      image: `{{ required \`Delivery requires image:${selection}\` (get (get (.Values.delivery | default dict) "${field}" | default dict) "${selection}") }}`,
      ports: [
        { number: TEMPORAL_SDK_METRICS_PORT, name: "metrics" },
        { number: 9465, name: "app-metrics" },
        ...(props.ports ?? []),
      ],
      securityContext: {
        user: 1000,
        group: 1000,
        readOnlyRootFilesystem: false,
        ...(props.sandboxSeccompProfile === undefined
          ? { seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT } }
          : {
              capabilities: { drop: [Capability.ALL] },
              seccompProfile: {
                type: SeccompProfileType.LOCALHOST,
                localhostProfile: props.sandboxSeccompProfile,
              },
            }),
      },
      resources: {
        cpu: {
          request: props.cpuRequest,
          ...(props.cpuLimit === undefined ? {} : { limit: props.cpuLimit }),
        },
        memory: {
          request: props.memoryRequest,
          ...(props.memoryLimit === undefined
            ? {}
            : { limit: props.memoryLimit }),
        },
      },
      ...temporalWorkerHealthProbes(),
      envVariables: {
        ...(props.featureFlagsEnabled === false
          ? {}
          : temporalFeatureFlagEnvironment()),
        ...props.envVariables,
        ...(chart.node.id === "temporal-workers" &&
        REPORTING_WORKER_COMPONENTS.includes(props.component)
          ? temporalErrorReportingEnvironment()
          : {}),
      },
    }),
  );
  container.mount(
    "/tmp",
    Volume.fromEmptyDir(chart, `${props.name}-tmp`, `${props.component}-tmp`),
  );
  for (const mount of props.volumeMounts ?? []) {
    container.mount(mount.path, mount.volume, { readOnly: mount.readOnly });
  }

  const selector = Pods.select(chart, `${props.name}-selector`, {
    labels: { component: props.component },
  });
  const sdkMetricsComponent = `${props.component}-sdk-metrics`;
  new Service(chart, `${props.name}-metrics-service`, {
    selector,
    metadata: {
      ...(chart.node.id === "temporal-workers"
        ? { name: `temporal-${props.name}-metrics-service` }
        : {}),
      labels: { component: sdkMetricsComponent },
    },
    ports: [{ port: TEMPORAL_SDK_METRICS_PORT, name: "metrics" }],
  });
  createServiceMonitor(chart, {
    name: `${props.name}-metrics`,
    matchLabels: { component: sdkMetricsComponent },
    // One process can poll multiple Temporal namespaces. The SDK's per-metric
    // namespace survives the Kubernetes scrape-label collision under this name.
    metricRelabelings: [
      {
        action: ServiceMonitorSpecEndpointsMetricRelabelingsAction.REPLACE,
        sourceLabels: ["exported_namespace"],
        regex: "(.+)",
        targetLabel: "temporal_namespace",
        replacement: "$1",
      },
    ],
  });

  const appMetricsComponent = `${props.component}-app-metrics`;
  new Service(chart, `${props.name}-app-metrics-service`, {
    selector,
    metadata: {
      name: `${props.name}-app-metrics`,
      labels: { component: appMetricsComponent },
    },
    ports: [{ name: "app-metrics", port: 9465, targetPort: 9465 }],
  });
  createServiceMonitor(chart, {
    name: `${props.name}-app-metrics`,
    port: "app-metrics",
    interval: "30s",
    matchLabels: { component: appMetricsComponent },
  });

  return deployment;
}
