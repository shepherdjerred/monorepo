import type { Chart } from "cdk8s";
import {
  IntOrString,
  KubeNetworkPolicy,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { createTemporalScoutBetaNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/scout-beta-network.ts";
import {
  alertmanagerPeer,
  dnsEgressRule,
  grafanaPeer,
  nsPeer,
  prometheusServerPeer,
  tcp,
  cloudflareTunnelIngressRule,
  blackboxProbeIngressRule,
  flagsEgress,
  flagsManagementEgress,
  llmGatewayEgress,
  lokiOtlpEgress,
  otlpEgress,
  prometheusIngressRule,
  seaweedfsEgress,
  talosApiEgressRule,
  talosCiNodeApiProbeEgressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import {
  ALERTMANAGER_GATEWAY_PORT,
  PROMETHEUS_GATEWAY_PORT,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";
import {
  AGENTS_ENDPOINT,
  ANALYTICS_ADMIN_ENDPOINT,
  ARTIFACTS_ENDPOINT,
  DELIVERY_ENDPOINT,
  ERRORS_ADMIN_ENDPOINT,
  ERRORS_INGEST_ENDPOINT,
  FEEDS_ENDPOINT,
  GOLINK_ENDPOINT,
  MAIL_API_ENDPOINT,
  MAIL_SMTP_ENDPOINT,
  TEST_ENGINE_ENDPOINT,
  TRACKER_ENDPOINT,
  EXPERIMENTS_INTERNAL_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { postgresClusterPodLabels } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/cluster-label.ts";
import { AGENTS_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/agents/index.ts";
import { experimentsHubConfig } from "@shepherdjerred/homelab/cdk8s/src/resources/experiments/index.ts";
import { REPORTING_WORKER_COMPONENTS } from "./error-reporting.ts";

/**
 * The gateway's public webhook listeners (GitHub, agent tasks, Xcode Cloud,
 * sleep), each behind its own Service and TunnelBinding in `http-services.ts`.
 */
const GATEWAY_WEBHOOK_PORTS = [9466, 9467, 9468, 9469] as const;

/**
 * Prometheus and Alertmanager listen on loopback behind a same-pod
 * authenticated gateway, and their Services map 9090 and 9093 onto the
 * gateway's pod ports. NetworkPolicy matches the destination pod port, so a
 * rule naming a Service port admits nothing once a controller enforces it.
 */
export function monitoringEgress(
  port: typeof PROMETHEUS_GATEWAY_PORT | typeof ALERTMANAGER_GATEWAY_PORT,
) {
  return {
    to: [
      port === PROMETHEUS_GATEWAY_PORT
        ? prometheusServerPeer()
        : alertmanagerPeer(),
    ],
    ports: [tcp(port)],
  };
}

export function metricsIngress(ports: readonly number[]) {
  return [prometheusIngressRule(ports)];
}

function temporalServerEgress() {
  return {
    to: [{ podSelector: { matchLabels: { app: "temporal-server" } } }],
    ports: [tcp(7233)],
  };
}

// Every domain worker built on createTemporalDomainWorker() with
// featureFlagsEnabled left at its default boots with
// temporalFeatureFlagEnvironment() so it can read the
// temporal-call-graph-tracing flag over the credentialless Flags evaluation
// port (7361). `repo-worker` instead connects to port 7360 (which serves both
// credentialless snapshots and authenticated inventory reconciliation) via
// `temporal-repo-flags-netpol`, and the credentialless central-workflows track
// keeps its own narrower NetworkPolicy (`temporal-central-workflows-netpol`).
const FLAGS_CONSUMER_COMPONENTS = [
  "gateway",
  "home-worker",
  "reports-worker",
  "infra-worker",
  "scout-worker",
  "discord-archive-worker",
  "glitter-context-worker",
  "agent-worker",
  "promotion-worker",
] as const;

function createTemporalWorkersFlagsEgressPolicy(chart: Chart): void {
  new KubeNetworkPolicy(chart, "temporal-workers-flags-egress", {
    metadata: { name: "temporal-workers-flags-egress" },
    spec: {
      podSelector: {
        matchExpressions: [
          {
            key: "component",
            operator: "In",
            values: [...FLAGS_CONSUMER_COMPONENTS],
          },
        ],
      },
      policyTypes: ["Egress"],
      egress: [flagsEgress()],
    },
  });
}

function createTemporalWorkersSeaweedfsEgressPolicy(chart: Chart): void {
  new KubeNetworkPolicy(chart, "temporal-workers-seaweedfs-netpol", {
    metadata: { name: "temporal-workers-seaweedfs-netpol" },
    spec: {
      podSelector: {
        matchExpressions: [
          {
            key: "component",
            operator: "In",
            values: [
              "reports-worker",
              "repo-worker",
              "scout-worker",
              "discord-archive-worker",
              // Reads the Glitter corpus the archive worker writes
              // (`DISCORD_ARCHIVE_S3_ENDPOINT`).
              "glitter-context-worker",
              // The Red Warfare recording archive on the mining-reset queue.
              "infra-worker",
            ],
          },
        ],
      },
      policyTypes: ["Egress"],
      egress: [seaweedfsEgress()],
    },
  });
}

const LLM_GATEWAY_CONSUMER_COMPONENTS = [
  "infra-worker",
  "repo-worker",
  "scout-worker",
  "glitter-context-worker",
  "agent-worker",
  "promotion-worker",
  "renovate-proposal-worker",
] as const;

function createTemporalWorkersLlmGatewayEgressPolicy(chart: Chart): void {
  new KubeNetworkPolicy(chart, "temporal-workers-llm-gateway-egress", {
    metadata: { name: "temporal-workers-llm-gateway-egress" },
    spec: {
      podSelector: {
        matchExpressions: [
          {
            key: "component",
            operator: "In",
            values: [...LLM_GATEWAY_CONSUMER_COMPONENTS],
          },
        ],
      },
      policyTypes: ["Egress"],
      egress: [llmGatewayEgress()],
    },
  });
}

export function createTemporalWorkerNetworkPolicies(
  chart: Chart,
  agentsEnabled = AGENTS_ACTIVE,
): void {
  createTemporalWorkersFlagsEgressPolicy(chart);
  createTemporalWorkersLlmGatewayEgressPolicy(chart);
  createTemporalWorkersSeaweedfsEgressPolicy(chart);

  new KubeNetworkPolicy(chart, "temporal-errors-egress", {
    spec: {
      podSelector: {
        matchExpressions: [
          {
            key: "component",
            operator: "In",
            values: [...REPORTING_WORKER_COMPONENTS],
          },
        ],
      },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [ERRORS_INGEST_ENDPOINT.peer()],
          ports: [ERRORS_INGEST_ENDPOINT.tcp()],
        },
      ],
    },
  });

  new KubeNetworkPolicy(chart, "temporal-central-workflows-netpol", {
    metadata: { name: "temporal-central-workflows-netpol" },
    spec: {
      podSelector: { matchLabels: { "worker-family": "central-workflows" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: metricsIngress([9464, 9465]),
      egress: [
        dnsEgressRule(),
        temporalServerEgress(),
        flagsEgress(),
        otlpEgress(),
        lokiOtlpEgress(),
        // Delivery's retained workers carry `component: central-workflows-retained-<build>`, which
        // the component list in temporal-errors-egress cannot name, so the family grants Errors.
        {
          to: [ERRORS_INGEST_ENDPOINT.peer()],
          ports: [ERRORS_INGEST_ENDPOINT.tcp()],
        },
      ],
    },
  });

  for (const component of [
    "gateway",
    "home-worker",
    "reports-worker",
    "infra-worker",
    "repo-worker",
    "scout-worker",
    "discord-archive-worker",
    "glitter-context-worker",
    "billing-worker",
  ]) {
    new KubeNetworkPolicy(chart, `${component}-network-policy`, {
      metadata: { name: `temporal-${component}-netpol` },
      spec: {
        podSelector: { matchLabels: { component } },
        policyTypes: ["Ingress", "Egress"],
        ingress: metricsIngress([9464, 9465]),
        egress: [
          dnsEgressRule(),
          temporalServerEgress(),
          { ports: [tcp(443)] },
          { ports: [tcp(4318)] },
          lokiOtlpEgress(),
        ],
      },
    });
  }

  new KubeNetworkPolicy(chart, "temporal-gateway-ingress-netpol", {
    metadata: { name: "temporal-gateway-ingress-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "gateway" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [
        cloudflareTunnelIngressRule(GATEWAY_WEBHOOK_PORTS),
        // Each webhook Service is a registered probe target, so
        // blackbox-exporter connects to the same ports in-cluster.
        ...GATEWAY_WEBHOOK_PORTS.map((port) => blackboxProbeIngressRule(port)),
      ],
      egress: [monitoringEgress(ALERTMANAGER_GATEWAY_PORT)],
    },
  });

  new KubeNetworkPolicy(chart, "temporal-reports-internal-netpol", {
    metadata: { name: "temporal-reports-internal-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "reports-worker" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [MAIL_API_ENDPOINT.peer()],
          ports: [MAIL_API_ENDPOINT.tcp()],
        },
        monitoringEgress(ALERTMANAGER_GATEWAY_PORT),
        {
          to: [nsPeer("alert-dashboard")],
          ports: [tcp(7341)],
        },
      ],
    },
  });

  new KubeNetworkPolicy(chart, "temporal-repo-alertmanager-netpol", {
    metadata: { name: "temporal-repo-alertmanager-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "repo-worker" } },
      policyTypes: ["Egress"],
      egress: [monitoringEgress(ALERTMANAGER_GATEWAY_PORT)],
    },
  });

  new KubeNetworkPolicy(chart, "temporal-repo-flags-netpol", {
    metadata: { name: "temporal-repo-flags-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "repo-worker" } },
      policyTypes: ["Egress"],
      egress: [flagsManagementEgress()],
    },
  });

  // Kubernetes API, Prometheus, and the alert/ops dashboard for the audit
  // collectors; Alertmanager, Tracker and Loki for the ops-snapshot collector;
  // the Talos API for both, which run talosctl. GitHub, Woodpecker, and
  // Bugsink ride the shared 443 rule.
  new KubeNetworkPolicy(chart, "temporal-infra-api-netpol", {
    metadata: { name: "temporal-infra-api-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "infra-worker" } },
      policyTypes: ["Egress"],
      egress: [
        { ports: [tcp(6443)] },
        talosApiEgressRule(),
        monitoringEgress(PROMETHEUS_GATEWAY_PORT),
        { ports: [tcp(7341)] },
        { to: [TRACKER_ENDPOINT.peer()], ports: [TRACKER_ENDPOINT.tcp()] },
        {
          to: [ANALYTICS_ADMIN_ENDPOINT.peer()],
          ports: [ANALYTICS_ADMIN_ENDPOINT.tcp()],
        },
        ...(experimentsHubConfig.active
          ? [
              {
                to: [EXPERIMENTS_INTERNAL_ENDPOINT.peer()],
                ports: [EXPERIMENTS_INTERNAL_ENDPOINT.tcp()],
              },
            ]
          : []),
        { to: [GOLINK_ENDPOINT.peer()], ports: [GOLINK_ENDPOINT.tcp()] },
        ...(agentsEnabled
          ? [
              { to: [AGENTS_ENDPOINT.peer()], ports: [AGENTS_ENDPOINT.tcp()] },
              {
                to: [DELIVERY_ENDPOINT.peer()],
                ports: [DELIVERY_ENDPOINT.tcp()],
              },
            ]
          : []),
        {
          to: [ERRORS_ADMIN_ENDPOINT.peer()],
          ports: [ERRORS_ADMIN_ENDPOINT.tcp()],
        },
        {
          to: [nsPeer("starlight-karma-bot-prod")],
          ports: [tcp(8000)],
        },
        {
          to: [grafanaPeer()],
          // The HTTP service targets Grafana's named backend port (3000).
          ports: [{ port: IntOrString.fromString("grafana"), protocol: "TCP" }],
        },
        monitoringEgress(ALERTMANAGER_GATEWAY_PORT),
        {
          to: [nsPeer("loki")],
          ports: [tcp(3100)],
        },
        {
          to: [nsPeer("tempo")],
          ports: [tcp(3200)],
        },
      ],
    },
  });

  // The `pq-key-exchange-probe` Schedule completes one TLS handshake with each
  // endpoint it audits and sends no request. Beyond the open 6443 and 443 rules
  // that reach the API server and public hosts, that is liskov's Talos API
  // (talosctl itself dials only torvalds, above), the mail broker's STARTTLS
  // listener and one Spilo PostgreSQL cluster (all Spilo clusters share one
  // image). The matching ingress rules live with mail and artifacts.
  new KubeNetworkPolicy(chart, "temporal-infra-pq-probe-netpol", {
    metadata: { name: "temporal-infra-pq-probe-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "infra-worker" } },
      policyTypes: ["Egress"],
      egress: [
        talosCiNodeApiProbeEgressRule(),
        {
          to: [MAIL_SMTP_ENDPOINT.peer()],
          ports: [MAIL_SMTP_ENDPOINT.tcp()],
        },
        {
          to: [
            {
              ...nsPeer("artifacts"),
              podSelector: {
                matchLabels: postgresClusterPodLabels("artifacts-postgresql"),
              },
            },
          ],
          ports: [tcp(5432)],
        },
      ],
    },
  });

  new KubeNetworkPolicy(chart, "temporal-worker-feeds-netpol", {
    metadata: { name: "temporal-worker-feeds-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "repo-worker" } },
      policyTypes: ["Egress"],
      egress: [{ to: [FEEDS_ENDPOINT.peer()], ports: [FEEDS_ENDPOINT.tcp()] }],
    },
  });

  // The hourly artifacts-cleanup Activity runs on the infra queue and calls
  // the Service's internal host class. The matching ingress rule is in
  // `resources/artifacts`.
  new KubeNetworkPolicy(chart, "temporal-worker-artifacts-netpol", {
    metadata: { name: "temporal-worker-artifacts-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "infra-worker" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [ARTIFACTS_ENDPOINT.peer()],
          ports: [ARTIFACTS_ENDPOINT.tcp()],
        },
      ],
    },
  });

  // The weekly lane-prior refresh Activity runs on the scout queue and reports
  // its eval scorecard to Test Engine over cluster DNS. Matching ingress is in
  // `resources/test-engine`.
  new KubeNetworkPolicy(chart, "temporal-worker-test-engine-netpol", {
    metadata: { name: "temporal-worker-test-engine-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "scout-worker" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [TEST_ENGINE_ENDPOINT.peer()],
          ports: [TEST_ENGINE_ENDPOINT.tcp()],
        },
      ],
    },
  });

  // The daily Discord Archive posts its TSMC stats and member list to
  // Analytics' internal ingest after the snapshot is finalized. The matching
  // ingress rule is in `resources/analytics`.
  new KubeNetworkPolicy(chart, "temporal-discord-archive-analytics-netpol", {
    metadata: { name: "temporal-discord-archive-analytics-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "discord-archive-worker" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [ANALYTICS_ADMIN_ENDPOINT.peer()],
          ports: [ANALYTICS_ADMIN_ENDPOINT.tcp()],
        },
      ],
    },
  });

  createTemporalScoutBetaNetworkPolicy(chart);
}
