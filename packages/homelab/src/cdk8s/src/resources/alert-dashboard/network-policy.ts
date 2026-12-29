import { IntOrString } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  AGENTS_ENDPOINT,
  BROWSER_ENDPOINT,
  DELIVERY_ENDPOINT,
  ERRORS_ADMIN_ENDPOINT,
  ERRORS_INGEST_ENDPOINT,
  EXPERIMENTS_INTERNAL_ENDPOINT,
  LLM_GATEWAY_ENDPOINT,
  MAIL_API_ENDPOINT,
  TRACKER_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import type { SingleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  ALERTMANAGER_GATEWAY_PORT,
  PROMETHEUS_GATEWAY_PORT,
} from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";
import {
  alertmanagerPeer,
  blackboxProbeIngressRule,
  dnsEgressRule,
  flagsEgress,
  grafanaPeer,
  homeAssistantEgressRule,
  kubernetesApiEgressRule,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
  prometheusServerPeer,
  seaweedfsEgress,
  tailscaleIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { experimentsHubConfig } from "@shepherdjerred/homelab/cdk8s/src/resources/experiments/index.ts";
import {
  SUPPORT_ACTIVE,
  SUPPORT_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/resources/support/index.ts";
import { mergeCiIngress } from "@shepherdjerred/homelab/cdk8s/src/resources/merge/producers.ts";
import type { hubMergeResources } from "@shepherdjerred/homelab/cdk8s/src/resources/merge/hub.ts";
import type { MergeRelease } from "@shepherdjerred/ops-model/merge-release.ts";

export type AlertDashboardDatabases = {
  readonly hub: SingleAppDatabase;
  readonly incidents: SingleAppDatabase;
  readonly security: SingleAppDatabase;
};

function supportEgress(active: boolean = SUPPORT_ACTIVE) {
  return active
    ? [{ to: [SUPPORT_ENDPOINT.peer()], ports: [SUPPORT_ENDPOINT.tcp()] }]
    : [];
}

/** Builds the app-tier NetworkPolicy spec for Hub's Deployment pods. */
export function buildAlertDashboardNetworkPolicy(
  databases: AlertDashboardDatabases,
  features: {
    readonly agentsEnabled: boolean;
    readonly browserEnabled: boolean;
  },
  merge: ReturnType<typeof hubMergeResources>,
  mergeRelease: MergeRelease,
) {
  const { agentsEnabled, browserEnabled } = features;
  return {
    name: "alert-dashboard-app-netpol",
    selects: "app" as const,
    ingress: [
      tailscaleIngressRule([7341]),
      prometheusIngressRule([7341]),
      blackboxProbeIngressRule(7341),
      ...mergeCiIngress(mergeRelease),
      {
        from: [alertmanagerPeer()],
        ports: [tcp(7341)],
      },
      {
        from: [nsPeer("temporal")],
        ports: [tcp(7341)],
      },
    ],
    egress: [
      {
        to: [
          {
            ...nsPeer("temporal"),
            podSelector: { matchLabels: { component: "promotion-worker" } },
          },
        ],
        ports: [tcp(7343)],
      },
      dnsEgressRule(),
      databases.hub.egress,
      databases.incidents.egress,
      databases.security.egress,
      ...merge.egress,
      // Grafana, Alertmanager, and the ops series presets proxied from
      // Prometheus. NetworkPolicy matches the destination pod port, not
      // the Service's 80, 9090 or 9093: Grafana's named backend and the
      // same-pod authenticated gateways in front of the loopback servers.
      {
        to: [grafanaPeer()],
        ports: [{ port: IntOrString.fromString("grafana"), protocol: "TCP" }],
      },
      {
        to: [prometheusServerPeer()],
        ports: [tcp(PROMETHEUS_GATEWAY_PORT)],
      },
      {
        to: [alertmanagerPeer()],
        ports: [tcp(ALERTMANAGER_GATEWAY_PORT)],
      },
      flagsEgress(),
      {
        to: [ERRORS_INGEST_ENDPOINT.peer()],
        ports: [ERRORS_INGEST_ENDPOINT.tcp()],
      },
      {
        to: [ERRORS_ADMIN_ENDPOINT.peer()],
        ports: [ERRORS_ADMIN_ENDPOINT.tcp()],
      },
      {
        to: [TRACKER_ENDPOINT.peer()],
        ports: [TRACKER_ENDPOINT.tcp()],
      },
      {
        to: [DELIVERY_ENDPOINT.peer()],
        ports: [DELIVERY_ENDPOINT.tcp()],
      },
      {
        to: [MAIL_API_ENDPOINT.peer()],
        ports: [MAIL_API_ENDPOINT.tcp()],
      },
      homeAssistantEgressRule(),
      seaweedfsEgress(),
      {
        to: [nsPeer("tempo")],
        ports: [tcp(3200)],
      },
      otlpEgress(),
      ...(agentsEnabled || experimentsHubConfig.active
        ? [kubernetesApiEgressRule()]
        : []),
      ...(experimentsHubConfig.active
        ? [
            {
              to: [EXPERIMENTS_INTERNAL_ENDPOINT.peer()],
              ports: [EXPERIMENTS_INTERNAL_ENDPOINT.tcp()],
            },
          ]
        : []),
      ...supportEgress(),
      ...(agentsEnabled
        ? [
            {
              to: [AGENTS_ENDPOINT.peer()],
              ports: [AGENTS_ENDPOINT.tcp()],
            },
          ]
        : []),
      ...(browserEnabled
        ? [
            {
              to: [BROWSER_ENDPOINT.peer()],
              ports: [BROWSER_ENDPOINT.tcp()],
            },
          ]
        : []),
      {
        to: [LLM_GATEWAY_ENDPOINT.peer()],
        ports: [LLM_GATEWAY_ENDPOINT.tcp()],
      },
    ],
  };
}
