import type { App } from "cdk8s";
import { Chart, Size } from "cdk8s";
import {
  ConfigMap,
  Cpu,
  DeploymentStrategy,
  Namespace,
  Secret,
  Service,
} from "cdk8s-plus-31";
import { IntOrString } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  PrometheusRule,
  PrometheusRuleSpecGroupsRulesExpr as Expr,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com.ts";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  blackboxExporterPeer,
  prometheusServerPeer,
  cloudflareTunnelPeer,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { FirstPartyWorker } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/worker.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  firstPartyImageRecipe,
  requireFirstPartyImage,
} from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import {
  launcherRelease,
  LauncherReleaseSchema,
} from "@shepherdjerred/homelab/cdk8s/src/resources/glitter-boys-launcher/release.ts";
import { bugsinkEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { httpProbes } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/kubelet-probes.ts";

export function createGlitterBoysLauncherChart(
  app: App,
  releaseState: unknown = launcherRelease,
  image = firstPartyImageRecipe("glitter-boys-launcher"),
) {
  const name = "glitter-boys-launcher";
  const chart = new Chart(app, name, {
    namespace: name,
    disableResourceNameHashes: true,
  });
  const releaseStateParsed = LauncherReleaseSchema.parse(releaseState);
  // Like storm-forum's release inventory, preparation renders no live workload.
  // Activate only after a real image and the Bugsink project grant exist.
  if (releaseStateParsed.stage === "prepared")
    return closeActivationGate(chart);
  requireFirstPartyImage(name, image);
  new Namespace(chart, "namespace", { metadata: { name } });
  const item = onePasswordSecret(
    chart,
    "credentials",
    "glitter-boys-launcher-credentials",
  );
  const secret = Secret.fromSecretName(chart, "secret", item.name);
  const worker = new FirstPartyWorker(chart, "launcher-workload", {
    name: "service",
    deployment: {
      strategy: DeploymentStrategy.rollingUpdate(),
      podMetadata: { labels: { app: name } },
    },
    revisionHistoryLimit: 5,
    containers: () => ({
      main: {
        name,
        image,
        ports: [
          { number: 8080, name: "http" },
          { number: 9091, name: "metrics" },
        ],
        envVariables: {
          ...bugsinkEnv(secret),
        },
        securityContext: restrictedContainer(1000),
        resources: {
          cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
          memory: { request: Size.mebibytes(32), limit: Size.mebibytes(128) },
        },
        ...httpProbes(8080, { live: "/healthz", ready: "/healthz" }),
      },
    }),
    policies: [
      {
        name: "glitter-boys-launcher-network",
        selects: "namespace",
        ingress: [
          {
            from: [cloudflareTunnelPeer()],
            ports: [{ port: IntOrString.fromNumber(8080) }],
          },
          {
            from: [blackboxExporterPeer()],
            ports: [{ port: IntOrString.fromNumber(8080) }],
          },
          {
            from: [prometheusServerPeer()],
            ports: [{ port: IntOrString.fromNumber(9091) }],
          },
        ],
        egress: [dnsEgressRule(), externalHttpsEgressRule()],
      },
    ],
  });
  const service = new Service(chart, "http", {
    selector: worker.deployment,
    ports: [{ name: "http", port: 8080 }],
  });
  new Service(chart, "metrics", {
    selector: worker.deployment,
    metadata: { labels: { app: name, component: "metrics" } },
    ports: [{ name: "metrics", port: 9091 }],
  });
  createCloudflareTunnelBinding(chart, "public", {
    serviceName: service.name,
    port: 8080,
    probePath: "/healthz",
    publicProbePath: "/healthz",
  });
  createServiceMonitor(chart, {
    name,
    namespace: name,
    matchLabels: { app: name, component: "metrics" },
    port: "metrics",
  });
  new PrometheusRule(chart, "alerts", {
    metadata: { labels: { release: "prometheus" } },
    spec: {
      groups: [
        {
          name,
          rules: [
            {
              alert: "GlitterLauncherFailures",
              for: "10m",
              labels: { severity: "warning" },
              annotations: {
                summary: "Launcher operations are failing repeatedly",
              },
              expr: Expr.fromString(
                'sum(increase(glitter_launcher_events_total{outcome="failed"}[1h])) >= 3 and sum(increase(glitter_launcher_events_total{outcome="failed"}[1h])) / clamp_min(sum(increase(glitter_launcher_events_total{outcome=~"failed|succeeded"}[1h])), 1) > 0.2',
              ),
            },
            {
              alert: "GlitterLauncherTelemetryDown",
              for: "10m",
              labels: { severity: "warning" },
              annotations: {
                summary: "Launcher telemetry ingestion is unavailable",
              },
              expr: Expr.fromString(
                'up{namespace="glitter-boys-launcher"} == 0 or absent(up{namespace="glitter-boys-launcher"})',
              ),
            },
            {
              alert: "GlitterLauncherErrorReporting",
              for: "5m",
              labels: { severity: "warning" },
              annotations: {
                summary: "Launcher errors could not reach Bugsink",
              },
              expr: Expr.fromString(
                "increase(glitter_launcher_reporting_failures_total[15m]) >= 3",
              ),
            },
          ],
        },
      ],
    },
  });
  const panels = [
    [
      "Operation outcomes",
      "sum by (operation, outcome) (increase(glitter_launcher_events_total[1h]))",
    ],
    [
      "Stage duration p95",
      'histogram_quantile(0.95, sum by (le, operation) (rate(glitter_launcher_duration_seconds_bucket{outcome="succeeded"}[1h])))',
    ],
    [
      "Processed bytes",
      "sum by (operation) (increase(glitter_launcher_bytes_total[1h]))",
    ],
    [
      "Launches by release",
      'sum by (release) (increase(glitter_launcher_events_total{operation="startup",outcome="succeeded"}[24h]))',
    ],
  ].map(([title, expr], i) => ({
    id: i + 1,
    type: "timeseries",
    title,
    gridPos: { x: (i % 2) * 12, y: Math.floor(i / 2) * 8, w: 12, h: 8 },
    datasource: { type: "prometheus", uid: "prometheus" },
    targets: [{ refId: "A", expr }],
  }));
  new ConfigMap(chart, "dashboard", {
    metadata: {
      namespace: "prometheus",
      labels: { homelab_grafana_dashboard: "1" },
    },
    data: {
      "glitter-boys-launcher.json": JSON.stringify({
        uid: name,
        title: "Glitter Boys launcher",
        schemaVersion: 39,
        version: 1,
        panels,
      }),
    },
  });
  return chart;
}
