import { Chart } from "cdk8s";
import type { App } from "cdk8s";
import { createScoutDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/index.ts";
import { createScoutPostgreSQLDatabase } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/scout-db.ts";
import { Namespace } from "cdk8s-plus-31";
import {
  KubeNetworkPolicy,
  IntOrString,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { createScoutWorkflowWorker } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/workflow-worker.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  blackboxExporterPeer,
  nsPeer,
  prometheusServerPeer,
  tcp,
  flagsEgress,
  otlpEgress,
  seaweedfsEgress,
  prometheusIngressRule,
  postgresEgress,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { SCOUT_GATEWAY_APP_LABEL } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/gateway.ts";
import { SCOUT_ACTIVITY_WORKER_APP_LABEL } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/activity-worker.ts";
import { SCOUT_TEMPORAL_METRICS_PORT } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/temporal-metrics.ts";
import { ANALYTICS_INGEST_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";

export type Stage = "prod" | "beta";

/**
 * Egress every Scout runtime role needs, whichever pod it runs in.
 *
 * Shared rather than cloned per role because the roles' needs turned out to be
 * the same set, not a subset: the gateway role answers `/scout ask` in process,
 * so it reaches Postgres, Temporal, Flags, the OTLP gateway, SeaweedFS (LLM
 * archive) and external HTTPS exactly like the application role does. Cloning
 * the list would be duplicate text that drifts, not a tighter policy.
 *
 * The two places the roles genuinely differ stay per-role: ingress (the gateway
 * serves `httpSurface: "admin"`, so only Prometheus needs it) and Discord voice
 * RTP (see {@link discordVoiceRtpEgressRule}).
 */
function scoutRuntimeEgressRules(stage: Stage) {
  return [
    dnsEgressRule(),
    // OTLP trace gateway (alloy-gateway.alloy-gateway.svc.cluster.local:4318)
    otlpEgress(),
    // SeaweedFS S3 (seaweedfs-s3.seaweedfs.svc.cluster.local:8333)
    seaweedfsEgress(),
    // First-party Flags evaluation (flags.flags.svc.cluster.local:7361)
    flagsEgress(),
    // First-party analytics ingest (analytics-ingest.analytics.svc.cluster.local:7461)
    {
      to: [ANALYTICS_INGEST_ENDPOINT.peer()],
      ports: [ANALYTICS_INGEST_ENDPOINT.tcp()],
    },
    // In-namespace PostgreSQL (scout-<stage>-postgresql:5432)
    postgresEgress(`scout-${stage}-postgresql`),
    // Temporal gRPC for the stage-local competition dispatcher and the
    // embedded Scout workers. Restrict both to the server pod and port.
    {
      to: [
        {
          ...nsPeer("temporal"),
          podSelector: { matchLabels: { app: "temporal-server" } },
        },
      ],
      ports: [tcp(7233)],
    },
    // External HTTPS (Riot API, Discord, OpenAI, Gemini, and Bugsink via its
    // public bugsink.sjer.red DSN host)
    externalHttpsEgressRule(),
  ];
}

/**
 * Discord voice RTP for the Hey Scout assistant, beta only — prod never sets
 * VOICE_ASSISTANT_ENABLED, so it gets no UDP egress at all. The gateway and
 * voice websockets ride the TCP/443 rule above, but the actual media stream is
 * UDP to a per-session Discord voice server; without this, `/scout join`
 * connects and then silently carries no audio in either direction, which reads
 * as a broken wake word rather than a blocked packet. Discord allocates those
 * endpoints from the ephemeral range, so the destination IP cannot be
 * enumerated ahead of time — the port range is the tightest constraint
 * available, and is narrower than the all-UDP rule Eufy P2P needs (see
 * home.ts).
 *
 * This rule follows the shard. Voice is a gateway-role capability, so on a
 * split stage it belongs to the scout-gateway policy and the application pod
 * does not get UDP egress at all; on an unsplit stage the combined pod keeps
 * it.
 */
function discordVoiceRtpEgressRule() {
  return {
    to: [{ ipBlock: { cidr: "0.0.0.0/0" } }],
    ports: [
      {
        port: IntOrString.fromNumber(50_000),
        endPort: 65_535,
        protocol: "UDP",
      },
    ],
  };
}
/**
 * Prometheus to the embedded Temporal Workers' SDK exporter, on the roles
 * that run Workers. Prometheus only: nothing else reads the SDK's metrics.
 */
function prometheusTemporalMetricsIngressRule() {
  return prometheusIngressRule([SCOUT_TEMPORAL_METRICS_PORT]);
}

export function createScoutChart(app: App, stage: Stage) {
  const chart = new Chart(app, `scout-${stage}`, {
    namespace: `scout-${stage}`,
    disableResourceNameHashes: true,
  });

  new Namespace(chart, `scout-${stage}-namespace`, {
    metadata: {
      name: `scout-${stage}`,
    },
  });

  createScoutPostgreSQLDatabase(chart, stage);
  createScoutDeployment(chart, stage);
  // Chart staging expands this source-owned recipe only from the PG worker pool.
  createScoutWorkflowWorker(chart, stage);

  // NetworkPolicy: Allow ingress from Prometheus (scrapes scout-backend
  // metrics on :3000) and the shared s3-static-sites Caddy (reverse-proxies
  // /trpc + /api on scout-for-lol.com to scout-service-{stage}:3000
  // cross-namespace). The Cloudflare Tunnel now terminates at
  // s3-static-sites, not directly at scout-{stage}, and no pod of the
  // namespace calls the backend over HTTP.
  new KubeNetworkPolicy(chart, "scout-ingress-netpol", {
    metadata: { name: "scout-ingress-netpol" },
    spec: {
      // Backend pods only: the Patroni/Spilo postgres pods stay unselected
      // so this policy does not sever their Kubernetes API access.
      podSelector: { matchLabels: { app: "scout-backend" } },
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [
            prometheusServerPeer(),
            blackboxExporterPeer(),
            nsPeer("s3-static-sites"),
            ...(stage === "beta"
              ? [
                  {
                    ...nsPeer("temporal"),
                    podSelector: {
                      matchLabels: { component: "scout-worker" },
                    },
                  },
                ]
              : []),
          ],
          ports: [tcp(3000)],
        },
        prometheusTemporalMetricsIngressRule(),
      ],
    },
  });

  // NetworkPolicy: Allow egress to DNS, the OTLP trace gateway, Flags, SeaweedFS S3, PostgreSQL, and external HTTPS
  new KubeNetworkPolicy(chart, "scout-egress-netpol", {
    metadata: { name: "scout-egress-netpol" },
    spec: {
      // Keep the operator-managed PostgreSQL pods outside this policy.
      podSelector: { matchLabels: { app: "scout-backend" } },
      policyTypes: ["Egress"],
      egress: [...scoutRuntimeEgressRules(stage)],
    },
  });

  // The gateway runtime role runs in its own pod on a split stage, so it needs
  // its own pair of policies: a NetworkPolicy only governs pods its selector
  // matches, and the two above deliberately select `app: scout-backend` alone
  // to keep the operator-managed Patroni/Spilo pods unselected.
  //
  {
    new KubeNetworkPolicy(chart, "scout-gateway-netpol", {
      metadata: { name: "scout-gateway-netpol" },
      spec: {
        podSelector: { matchLabels: { app: SCOUT_GATEWAY_APP_LABEL } },
        policyTypes: ["Ingress", "Egress"],
        // Tighter than the application role's ingress on purpose. This role
        // serves `httpSurface: "admin"` — probes and /metrics — so Prometheus
        // is the only thing that needs to reach it. It is not behind the
        // s3-static-sites reverse proxy and serves no tRPC/OAuth/SSE surface.
        ingress: [
          prometheusTemporalMetricsIngressRule(),
          prometheusIngressRule([3000]),
        ],
        egress: [
          ...scoutRuntimeEgressRules(stage),
          // This is the pod that runs `/scout join`, so the voice media stream
          // egresses from here.
          ...(stage === "beta" ? [discordVoiceRtpEgressRule()] : []),
        ],
      },
    });
  }

  {
    new KubeNetworkPolicy(chart, "scout-activity-worker-netpol", {
      metadata: { name: "scout-activity-worker-netpol" },
      spec: {
        podSelector: {
          matchLabels: { app: SCOUT_ACTIVITY_WORKER_APP_LABEL },
        },
        policyTypes: ["Ingress", "Egress"],
        ingress: [
          prometheusIngressRule([3000]),
          prometheusTemporalMetricsIngressRule(),
        ],
        egress: scoutRuntimeEgressRules(stage),
      },
    });
  }

  new KubeNetworkPolicy(chart, "scout-workflow-worker-netpol", {
    metadata: {
      name: "scout-workflow-worker-netpol",
      annotations: { "argocd.argoproj.io/sync-wave": "-2" },
    },
    spec: {
      podSelector: {
        matchLabels: { "worker-family": `scout-${stage}-workflows` },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9464])],
      egress: [
        dnsEgressRule(),
        {
          to: [
            {
              ...nsPeer("temporal"),
              podSelector: { matchLabels: { app: "temporal-server" } },
            },
          ],
          ports: [tcp(7233)],
        },
      ],
    },
  });
}
