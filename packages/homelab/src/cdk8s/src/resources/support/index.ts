import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { smallConsoleResources } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/console-resources.ts";
import {
  defineEndpoint,
  ERRORS_INGEST_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  prismaMigrateInitContainer,
  singleAppDatabase,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  bunServerEnv,
  errorsEnv,
  flagsEnv,
  telemetryEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  dnsEgressRule,
  flagsEgress,
  kubernetesApiEgressRule,
  nsPeer,
  otlpEgress,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { createTailscaleIngressObserver } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale-ingress-observer.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: run `toolkit service activate support`.
 */
export const SUPPORT_ACTIVE = false;
const ingressName = "support-ingress";
const ingressIdentityDir = "/var/run/support-ingress";

export const SUPPORT_ENDPOINT = defineEndpoint({
  namespace: "support",
  app: "support",
  port: 7486,
  portName: "http",
});

function supportPassword(chart: Chart, name: string, itemId: string): EnvValue {
  const item = onePasswordSecret(chart, name, itemId);
  return EnvValue.fromSecretValue({
    secret: Secret.fromSecretName(chart, `${name}-secret`, item.name),
    key: "password",
  });
}

/** The same counts-only credential is projected separately into Support and Hub. */
export function supportHubToken(chart: Chart): EnvValue {
  return supportPassword(chart, "support-hub", "jddrtotkmqtc3kaavdgs4drtni");
}

export function createSupportDeployment(chart: Chart) {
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
          SUPPORT_AGENT_TOKEN: supportPassword(
            chart,
            "support-toolkit",
            "suu3ajzokypztrvdrhd5knlpwy",
          ),
          SUPPORT_HUB_TOKEN: supportHubToken(chart),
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
          // Prepared service: activation declares "support" in
          // platform-model.json and replaces this with tailnetService("support").
          host: {
            host: "support",
            namespace: "support",
            exposure: "ingress",
          },
        },
      ],
    },
    policies: [
      {
        name: "support-app-netpol",
        selects: "app",
        ingress: [
          {
            from: [
              nsPeer("tailscale"),
              nsPeer("prometheus"),
              {
                ...nsPeer("alert-dashboard"),
                podSelector: { matchLabels: { app: "alert-dashboard" } },
              },
            ],
            ports: [tcp(SUPPORT_ENDPOINT.port)],
          },
        ],
        egress: [
          dnsEgressRule(),
          database.egress,
          kubernetesApiEgressRule(),
          flagsEgress(),
          otlpEgress(),
          {
            to: [ERRORS_INGEST_ENDPOINT.peer()],
            ports: [ERRORS_INGEST_ENDPOINT.tcp()],
          },
        ],
      },
    ],
  });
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
