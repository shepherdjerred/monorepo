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
  GOLINK_ENDPOINT,
  MAIL_API_ENDPOINT,
  MAIL_SMTP_ENDPOINT,
  SUPPORT_ENDPOINT,
  TEST_ENGINE_ENDPOINT,
  TRACKER_ENDPOINT,
  EXPERIMENTS_INTERNAL_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { postgresClusterPodLabels } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/cluster-label.ts";
import { AGENTS_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/agents/index.ts";
import { ANTISPAM_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/resources/antispam/index.ts";
import { experimentsHubConfig } from "@shepherdjerred/homelab/cdk8s/src/resources/experiments/index.ts";
import {
  REPORTING_WORKER_COMPONENTS,
  errorsIngestEgressRule,
} from "./error-reporting.ts";
import { createTemporalRepoWorkerNetworkPolicies } from "./repo-network-policies.ts";

/**
 * The gateway's public webhook listeners (GitHub, Xcode Cloud, sleep), each
 * behind its own Service and TunnelBinding in `http-services.ts`.
 */
const GATEWAY_WEBHOOK_PORTS = [9466, 9468, 9469] as const;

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

function endpointEgress(endpoint: {
  readonly peer: () => ReturnType<typeof ANTISPAM_ENDPOINT.peer>;
  readonly tcp: () => ReturnType<typeof ANTISPAM_ENDPOINT.tcp>;
}) {
  return { to: [endpoint.peer()], ports: [endpoint.tcp()] };
}

// Most domain workers boot with temporalFeatureFlagEnvironment() (port 7361).
// `repo-worker` uses port 7360 via `temporal-repo-flags-netpol`;
// `central-workflows` uses `temporal-central-workflows-netpol`.
const FLAGS_CONSUMER_COMPONENTS = [
  "gateway",
  "home-worker",
  "reports-worker",
  "infra-worker",
  "scout-worker",
  "discord-archive-worker",
  "glitter-context-worker",
  "promotion-worker",
] as const;

function createComponentEgressPolicy(
  chart: Chart,
  name: string,
  components: readonly string[],
  egress: ReturnType<typeof flagsEgress>[],
): void {
  new KubeNetworkPolicy(chart, name, {
    metadata: { name },
    spec: {
      podSelector: {
        matchExpressions: [
          { key: "component", operator: "In", values: [...components] },
        ],
      },
      policyTypes: ["Egress"],
      egress,
    },
  });
}

const SEAWEEDFS_CONSUMER_COMPONENTS = [
  "reports-worker",
  "repo-worker",
  "scout-worker",
  "discord-archive-worker",
  "glitter-context-worker",
  "infra-worker",
] as const;

const LLM_GATEWAY_CONSUMER_COMPONENTS = [
  "billing-worker",
  "infra-worker",
  "repo-worker",
  "scout-worker",
  "glitter-context-worker",
  "promotion-worker",
  "renovate-proposal-worker",
] as const;

const BASE_WORKER_COMPONENTS = [
  "gateway",
  "home-worker",
  "reports-worker",
  "infra-worker",
  "repo-worker",
  "scout-worker",
  "discord-archive-worker",
  "glitter-context-worker",
  "billing-worker",
  "finance-worker",
] as const;

function createSharedComponentEgressPolicies(chart: Chart): void {
  createComponentEgressPolicy(
    chart,
    "temporal-workers-flags-egress",
    FLAGS_CONSUMER_COMPONENTS,
    [flagsEgress()],
  );
  createComponentEgressPolicy(
    chart,
    "temporal-workers-llm-gateway-egress",
    LLM_GATEWAY_CONSUMER_COMPONENTS,
    [llmGatewayEgress()],
  );
  createComponentEgressPolicy(
    chart,
    "temporal-workers-seaweedfs-netpol",
    SEAWEEDFS_CONSUMER_COMPONENTS,
    [seaweedfsEgress()],
  );
  createComponentEgressPolicy(
    chart,
    "temporal-support-moderation-egress",
    ["infra-worker"],
    [endpointEgress(SUPPORT_ENDPOINT)],
  );
}

export function createTemporalWorkerNetworkPolicies(
  chart: Chart,
  agentsEnabled = AGENTS_ACTIVE,
): void {
  createSharedComponentEgressPolicies(chart);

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
      egress: [errorsIngestEgressRule()],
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
        errorsIngestEgressRule(), // retained builds' components are not in the shared list
      ],
    },
  });

  for (const component of BASE_WORKER_COMPONENTS) {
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
        endpointEgress(MAIL_API_ENDPOINT),
        monitoringEgress(ALERTMANAGER_GATEWAY_PORT),
        { to: [nsPeer("alert-dashboard")], ports: [tcp(7341)] },
      ],
    },
  });

  createTemporalRepoWorkerNetworkPolicies(chart, agentsEnabled);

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
        endpointEgress(ANTISPAM_ENDPOINT),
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
