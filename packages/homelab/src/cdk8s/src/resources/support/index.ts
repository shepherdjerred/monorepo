import type { Chart } from "cdk8s";
import { EnvValue, Secret, Service } from "cdk8s-plus-31";
import {
  tsmcProdSurvival,
  tsmcProdSurvivalOperations,
} from "@shepherdjerred/ops-model/support/tsmc.ts";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { smallConsoleResources } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/console-resources.ts";
import {
  ERRORS_INGEST_ENDPOINT,
  LLM_GATEWAY_ENDPOINT,
  SUPPORT_ENDPOINT as SUPPORT_SERVICE_ENDPOINT,
  TRACKER_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  prismaMigrateInitContainer,
  singleAppDatabase,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import { tsmcSupportItems } from "@shepherdjerred/homelab/cdk8s/src/misc/minecraft/tsmc-support-credentials.ts";
import {
  bunServerEnv,
  errorsEnv,
  flagsEnv,
  telemetryEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  blackboxProbeIngressRule,
  cloudflareTunnelIngressRule,
  dnsEgressRule,
  flagsEgress,
  kubernetesApiEgressRule,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { createTailscaleIngressObserver } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale-ingress-observer.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { scoutSupportReceiverEnvironment } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/scout-support.ts";
import { supportTrackerIssuesToken } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/support-tracker.ts";
import {
  moderationWorkerPeer,
  scoutImageReaderEgress,
  supportModerationEnvironment,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/support-moderation.ts";
import {
  publicHostnameOfService,
  tailnetService,
} from "homelab/src/platform-model.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { llmDedicatedKeyEnvVars } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import {
  SUPPORT_GITHUB_WORKER_COMPONENT,
  supportGitHubBridgeCredentials,
} from "./github-credentials.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: run `toolkit service activate support`.
 */
export const SUPPORT_ACTIVE = true;
const ingressName = "support-ingress";
const ingressIdentityDir = "/var/run/support-ingress";
const scoutRuntimePeers = ["scout-beta", "scout-prod"].flatMap((namespace) =>
  ["scout-backend", "scout-gateway", "scout-activity-worker"].map((app) => ({
    ...nsPeer(namespace),
    podSelector: { matchLabels: { app } },
  })),
);

export const SUPPORT_ENDPOINT = { ...SUPPORT_SERVICE_ENDPOINT };
const feedbackService = "support-bsk-feedback";
const feedbackPort = 7491;

export function supportAdapterEgress(enabled: boolean = SUPPORT_ACTIVE) {
  return enabled
    ? [{ to: [SUPPORT_ENDPOINT.peer()], ports: [SUPPORT_ENDPOINT.tcp()] }]
    : [];
}

function supportPassword(chart: Chart, name: string, itemId: string): EnvValue {
  const item = onePasswordSecret(chart, name, itemId);
  return EnvValue.fromSecretValue({
    secret: Secret.fromSecretName(chart, `${name}-secret`, item.name),
    key: "password",
  });
}

function supportTsmcCredentials(chart: Chart) {
  return Object.fromEntries(
    tsmcProdSurvivalOperations.map((operation) => [
      tsmcProdSurvival.credentialEnv[operation],
      supportPassword(
        chart,
        `tsmc-support-survival-prod-${operation}`,
        tsmcSupportItems[operation],
      ),
    ]),
  );
}

/** The same counts-only credential is projected separately into Support and Hub. */
export function supportHubToken(chart: Chart): EnvValue {
  return supportPassword(chart, "support-hub", "jddrtotkmqtc3kaavdgs4drtni");
}

function supportEgress(
  databaseEgress: ReturnType<typeof singleAppDatabase>["egress"],
) {
  return [
    dnsEgressRule(),
    databaseEgress,
    kubernetesApiEgressRule(),
    flagsEgress(),
    otlpEgress(),
    { to: [TRACKER_ENDPOINT.peer()], ports: [TRACKER_ENDPOINT.tcp()] },
    ...scoutImageReaderEgress(),
    { to: [LLM_GATEWAY_ENDPOINT.peer()], ports: [LLM_GATEWAY_ENDPOINT.tcp()] },
    {
      to: [ERRORS_INGEST_ENDPOINT.peer()],
      ports: [ERRORS_INGEST_ENDPOINT.tcp()],
    },
  ];
}

export function createSupportDeployment(
  chart: Chart,
  supportGitHubActive: boolean,
) {
  const feedback = publicHostnameOfService(feedbackService);
  const database = singleAppDatabase(chart, {
    app: "support",
    provision: true,
    userFlags: [],
  });
  const service = new FirstPartyWebService(chart, "support-web-service", {
    name: "support",
    port: SUPPORT_ENDPOINT.port,
    probes: {
      live: "/healthz",
      ready: "/readyz",
      startup: { failureThreshold: 18 },
    },
    deployment: {
      automountServiceAccountToken: false,
      securityContext: { fsGroup: 1000 },
      dns: { options: [{ name: "ndots", value: "2" }] },
    },
    containers: () => ({
      init: [
        prismaMigrateInitContainer({
          image: firstPartyImageRecipe("support"),
          securityContext: restrictedContainer(1000),
          dbEnv: database.env,
        }),
      ],
      server: {
        image: firstPartyImageRecipe("support"),
        securityContext: restrictedContainer(1000),
        resources: smallConsoleResources(),
        envVariables: {
          ...database.env,
          ...bunServerEnv(7486),
          ENVIRONMENT: EnvValue.fromValue("production"),
          SUPPORT_INGRESS_IDENTITY_DIR: EnvValue.fromValue(ingressIdentityDir),
          SUPPORT_BSK_PUBLIC_ORIGIN: EnvValue.fromValue(
            `https://${feedback.hostname}`,
          ),
          SUPPORT_BSK_PORT: EnvValue.fromValue(String(feedbackPort)),
          SUPPORT_CODE_CHECKOUT_DIR: EnvValue.fromValue("/opt/support-code"),
          SUPPORT_TRACKER_URL: EnvValue.fromValue(TRACKER_ENDPOINT.url),
          SUPPORT_TRACKER_ISSUES_TOKEN: supportTrackerIssuesToken(chart),
          ...llmDedicatedKeyEnvVars(chart, "support-drafting"),
          SUPPORT_AGENT_TOKEN: supportPassword(
            chart,
            "support-toolkit",
            "suu3ajzokypztrvdrhd5knlpwy",
          ),
          SUPPORT_HUB_TOKEN: supportHubToken(chart),
          SUPPORT_MEDIA_TOKEN: supportPassword(
            chart,
            "media-support",
            "mmyllbczdnfb4ltsxmav52og7u",
          ),
          SUPPORT_STREAMBOT_TOKEN: supportPassword(
            chart,
            "streambot-support",
            "o3vuu6wqvzdw7tulqsdpfv4efa",
          ),
          ...supportTsmcCredentials(chart),
          ...(supportGitHubActive
            ? supportGitHubBridgeCredentials(chart, [
                "SUPPORT_GITHUB_INGEST_TOKEN",
                "SUPPORT_GITHUB_DELIVERY_TOKEN",
              ])
            : {}),
          ...scoutSupportReceiverEnvironment(chart),
          ...supportModerationEnvironment(chart),
          ...flagsEnv({ deployment: "support/prod" }),
          ...telemetryEnv({ serviceName: "support" }),
          ...errorsEnv({
            projectId: 55,
            publicKey: "132bc1a97f86ed47f37e7f4a59711515",
          }),
        },
      },
    }),
    serviceName: "support",
    tailscale: {
      probePath: "/readyz",
      hosts: [
        {
          id: "support-ingress",
          ingressName,
          host: tailnetService("support"),
        },
      ],
    },
    policies: [
      {
        name: "support-app-netpol",
        selects: "app",
        ingress: [
          prometheusIngressRule([SUPPORT_ENDPOINT.port]),
          blackboxProbeIngressRule(SUPPORT_ENDPOINT.port),
          blackboxProbeIngressRule(feedbackPort),
          cloudflareTunnelIngressRule([feedbackPort]),
          {
            from: [
              {
                ...nsPeer("media"),
                podSelector: { matchLabels: { app: "media-api" } },
              },
            ],
            ports: [SUPPORT_ENDPOINT.tcp()],
          },
          {
            from: [
              {
                ...nsPeer("minecraft-tsmc"),
                podSelector: {
                  matchLabels: {
                    "app.kubernetes.io/instance": "minecraft-tsmc",
                    "app.kubernetes.io/name": "minecraft",
                  },
                },
              },
            ],
            ports: [SUPPORT_ENDPOINT.tcp()],
          },
          {
            from: [
              nsPeer("tailscale"),
              ...scoutRuntimePeers,
              {
                ...nsPeer("alert-dashboard"),
                podSelector: { matchLabels: { app: "alert-dashboard" } },
              },
              {
                ...nsPeer("media"),
                podSelector: { matchLabels: { app: "streambot" } },
              },
              ...(supportGitHubActive
                ? ["gateway", SUPPORT_GITHUB_WORKER_COMPONENT].map(
                    (component) => ({
                      ...nsPeer("temporal"),
                      podSelector: { matchLabels: { component } },
                    }),
                  )
                : []),
              moderationWorkerPeer(),
            ],
            ports: [tcp(SUPPORT_ENDPOINT.port)],
          },
        ],
        egress: supportEgress(database.egress),
      },
    ],
  });
  new Service(chart, "support-bsk-feedback-service", {
    metadata: { name: feedbackService },
    selector: service.deployment,
    ports: [{ name: "http", port: feedbackPort }],
  });
  createCloudflareTunnelBinding(chart, "support-bsk-tunnel", {
    hostname: feedback,
    serviceName: feedbackService,
    port: feedbackPort,
  });
  if (supportGitHubActive) {
    service.deployment.metadata.addAnnotation(
      "operator.1password.io/auto-restart",
      "true",
    );
  }
  createTailscaleIngressObserver(service.deployment, {
    accountConstructId: "support-ingress-observer-account",
    accountName: "support-ingress-observer",
    roleName: "support-ingress-observer",
    constructSuffix: "support-ingress-observer",
    ingressNamespace: "support",
    ingressName,
    proxyNamespace: "tailscale",
    mountPath: ingressIdentityDir,
  });
  database.createClusterIngressPolicy(
    "support-postgresql-netpol",
    { app: "support" },
    { name: "support-postgresql-netpol" },
  );
  return service;
}
