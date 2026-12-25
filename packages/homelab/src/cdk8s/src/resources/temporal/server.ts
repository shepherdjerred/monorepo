import versions, {
  firstPartyImageRecipe,
} from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { tailnetService } from "homelab/src/platform-model.ts";
import type { Chart } from "cdk8s";
import { Duration, Size } from "cdk8s";
import type { ConfigMap, ISecret } from "cdk8s-plus-31";
import {
  Cpu,
  Deployment,
  EnvValue,
  DeploymentStrategy,
  Probe,
  SeccompProfileType,
  Secret,
  Service,
  Volume,
} from "cdk8s-plus-31";
import {
  withCommonProps,
  setRevisionHistoryLimit,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { authenticatedGatewayContainerDefaults } from "@shepherdjerred/homelab/cdk8s/src/misc/authenticated-gateway-container.ts";
import { ServiceMonitorSpecEndpointsMetricRelabelingsAction } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import { TailscaleIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import { homelabCaBundleVolume } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";
import {
  TEMPORAL_SERVER_CONFIG_DIRECTORY,
  TEMPORAL_SERVER_CONFIG_PATH,
  TEMPORAL_SERVER_DYNAMIC_CONFIG_DIRECTORY,
  TEMPORAL_SERVER_POSTGRES_TLS_DIRECTORY,
  addConfigRenderInitContainer,
} from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/server-config.ts";
import {
  TEMPORAL_EXTERNAL_GATEWAY_PORT,
  TEMPORAL_GRPC_GATEWAY_CONFIG,
} from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/external-auth.ts";

/**
 * Metrics that carry a series per task queue, worker version or operation and
 * that no dashboard or rule reads: about half of the server's series. The
 * schedule-to-start, backlog, service and persistence metrics that alerts,
 * dashboards and incident diagnosis use are kept.
 */
export const TEMPORAL_SERVER_DROPPED_METRICS =
  "((pri_)?(poll_latency|task_write_latency)|task_dispatch_latency|syncmatch_latency|asyncmatch_latency|activity_end_to_end_latency|activity_schedule_to_close_latency|workflow_schedule_to_close_latency|client_latency|service_latency_(nouserlatency|userlatency))_(bucket|sum|count)|tasks_added|task_queue_started|(pri_|fair_)?lease_requests";

export type CreateTemporalServerDeploymentProps = {
  dynamicConfigMap: ConfigMap;
  externalAuthSecret: ISecret;
};

export function createTemporalServerDeployment(
  chart: Chart,
  props: CreateTemporalServerDeploymentProps,
) {
  const UID = 1000;
  const GID = 1000;
  const serverImage = `temporalio/server:${versions["temporalio/server"]}`;

  // PostgreSQL credentials from postgres-operator.
  const postgresSecretName =
    "temporal.temporal-postgresql.credentials.postgresql.acid.zalan.do";
  const postgresSecret = Secret.fromSecretName(
    chart,
    "temporal-server-postgres-secret",
    postgresSecretName,
  );

  const deployment = new Deployment(chart, "temporal-server", {
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    securityContext: {
      fsGroup: GID,
    },
    podMetadata: {
      labels: {
        app: "temporal-server",
      },
    },
  });

  const postgresTlsVolume = homelabCaBundleVolume(
    chart,
    "temporal-server-homelab-ca-volume",
    "postgres-ca",
  );
  const configVolume = Volume.fromEmptyDir(
    chart,
    "temporal-server-config-volume",
    "config",
  );
  const tmpVolume = Volume.fromEmptyDir(
    chart,
    "temporal-server-tmp-volume",
    "tmp",
  );

  // Mount dynamic config as volume
  const dynamicConfigVolume = Volume.fromConfigMap(
    chart,
    "temporal-dynamic-config-volume",
    props.dynamicConfigMap,
    {
      name: "dynamic-config",
    },
  );

  addConfigRenderInitContainer(chart, deployment, {
    serverImage,
    postgresSecret,
    configVolume,
    uid: UID,
    gid: GID,
  });

  deployment.addContainer(
    withCommonProps({
      name: "temporal-server",
      image: serverImage,
      ports: [
        { name: "grpc", number: 7233 },
        { name: "metrics", number: 9090 },
      ],
      envVariables: {
        // `temporal-server start` does NOT look for config files by default.
        // Absent an explicit path it logs "Loading configuration from
        // environment variables only", renders its own embedded template, and
        // dies on Cassandra defaults -- with the rendered config sitting
        // unread beside it. Note `render-config` DOES default to discovering
        // files, so validating with that subcommand hides this entirely.
        //
        // Everything else that used to be here (DB_*, POSTGRES_*, SQL_*,
        // SERVICES, NUM_HISTORY_SHARDS, PROMETHEUS_ENDPOINT) was a dockerize
        // template input consumed by the auto-setup image and configured
        // nothing once the template was gone. The password is deliberately
        // absent too: only the init container needs it.
        TEMPORAL_SERVER_CONFIG_FILE_PATH: EnvValue.fromValue(
          TEMPORAL_SERVER_CONFIG_PATH,
        ),
        // Go's GC otherwise ignores the container limit: the server sat at
        // 3.9 GiB of its 4 GiB for days before an OOM kill. A soft limit at
        // 80% makes the runtime collect harder instead of crossing the limit.
        GOMEMLIMIT: EnvValue.fromValue("3200MiB"),
        // Pin the runtime to two threads. An unset GOMAXPROCS follows the
        // cgroup limit when the image's Go is container-aware, and the host
        // CPU count otherwise. Two threads cover frontend, history, and
        // matching for the current long-poll load without taking the node.
        GOMAXPROCS: EnvValue.fromValue("2"),
      },
      securityContext: {
        user: UID,
        group: GID,
        ensureNonRoot: true,
        readOnlyRootFilesystem: true,
        seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
      },
      volumeMounts: [
        {
          path: TEMPORAL_SERVER_POSTGRES_TLS_DIRECTORY,
          volume: postgresTlsVolume,
          readOnly: true,
        },
        {
          path: TEMPORAL_SERVER_DYNAMIC_CONFIG_DIRECTORY,
          volume: dynamicConfigVolume,
          readOnly: true,
        },
        { path: TEMPORAL_SERVER_CONFIG_DIRECTORY, volume: configVolume },
        { path: "/tmp", volume: tmpVolume },
      ],
      resources: {
        // Measured 2026-11-15 on torvalds (3.2 of 27 allocatable cores in
        // use): the container sat at its 1 CPU limit for six hours and 99.9%
        // of CFS periods were throttled. The alert has been open since
        // 2026-11-10. Request the core it already consumes. The limit is 4x
        // that so two GOMAXPROCS threads plus GC fit under the quota instead
        // of tripping it every period.
        cpu: {
          request: Cpu.millis(1000),
          limit: Cpu.millis(4000),
        },
        // Measured working set (7d, 2026-10-31): p95 3.16Gi, max 3.5Gi.
        // Request p95 plus a margin; the limit leaves room above the max.
        memory: {
          request: Size.mebibytes(3584),
          limit: Size.gibibytes(5),
        },
      },
      liveness: Probe.fromTcpSocket({
        port: 7233,
        initialDelaySeconds: Duration.seconds(30),
        periodSeconds: Duration.seconds(30),
      }),
      readiness: Probe.fromTcpSocket({
        port: 7233,
        initialDelaySeconds: Duration.seconds(15),
        periodSeconds: Duration.seconds(10),
      }),
      startup: Probe.fromTcpSocket({
        port: 7233,
        failureThreshold: 18,
        periodSeconds: Duration.seconds(10),
      }),
    }),
  );

  deployment.addContainer(
    withCommonProps({
      name: "authenticated-external-gateway",
      image: firstPartyImageRecipe("caddy-s3proxy"),
      command: ["/bin/sh", "-c"],
      args: [
        'printf "%s" "$CADDY_CONFIG" > /tmp/temporal.Caddyfile && exec caddy run --config /tmp/temporal.Caddyfile --adapter caddyfile',
      ],
      ports: [
        { name: "external-grpc", number: TEMPORAL_EXTERNAL_GATEWAY_PORT },
      ],
      envVariables: {
        CADDY_CONFIG: EnvValue.fromValue(TEMPORAL_GRPC_GATEWAY_CONFIG),
        TEMPORAL_AUTH_TOKEN: EnvValue.fromSecretValue({
          secret: props.externalAuthSecret,
          key: "api-token",
        }),
      },
      volumeMounts: [{ path: "/tmp", volume: tmpVolume }],
      ...authenticatedGatewayContainerDefaults(UID, GID),
      liveness: Probe.fromTcpSocket({
        port: TEMPORAL_EXTERNAL_GATEWAY_PORT,
        periodSeconds: Duration.seconds(30),
      }),
      readiness: Probe.fromTcpSocket({
        port: TEMPORAL_EXTERNAL_GATEWAY_PORT,
        periodSeconds: Duration.seconds(10),
      }),
    }),
  );

  setRevisionHistoryLimit(deployment);

  // Separate services: one for gRPC (used by clients/workers/UI/ingress)
  // and one for metrics (used by Prometheus scraping)
  const service = new Service(chart, "temporal-server-service", {
    selector: deployment,
    metadata: {
      labels: { app: "temporal-server" },
    },
    ports: [{ port: 7233, name: "grpc" }],
  });

  const externalService = new Service(
    chart,
    "temporal-external-server-service",
    {
      selector: deployment,
      metadata: { labels: { app: "temporal-external-server" } },
      ports: [
        {
          port: 7233,
          targetPort: TEMPORAL_EXTERNAL_GATEWAY_PORT,
          name: "grpc",
        },
      ],
    },
  );

  new Service(chart, "temporal-server-metrics-service", {
    selector: deployment,
    metadata: {
      labels: { app: "temporal-server-metrics" },
    },
    ports: [{ port: 9090, name: "metrics" }],
  });

  createServiceMonitor(chart, {
    name: "temporal-server-metrics",
    matchLabels: { app: "temporal-server-metrics" },
    metricRelabelings: [
      {
        sourceLabels: ["__name__"],
        regex: TEMPORAL_SERVER_DROPPED_METRICS,
        action: ServiceMonitorSpecEndpointsMetricRelabelingsAction.DROP,
      },
    ],
  });

  new TailscaleIngress(chart, "temporal-tailscale-ingress", {
    service: externalService,
    host: tailnetService("temporal"),
    // Temporal's frontend speaks gRPC, not HTTP — an HTTP probe would
    // misreport it as down even when healthy.
    probeModule: "tcp_connect",
  });

  return { deployment, service, externalService };
}
