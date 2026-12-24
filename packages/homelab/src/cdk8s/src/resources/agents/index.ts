import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  type ISecret,
  Secret,
} from "cdk8s-plus-31";
import { tailnetService } from "homelab/src/platform-model.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import {
  AGENTS_ENDPOINT,
  LLM_GATEWAY_ENDPOINT,
  TRACKER_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  prismaMigrateInitContainer,
  type SingleAppDatabase,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  bunServerEnv,
  errorsEnv,
  otelEnv,
  seaweedfsS3,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import { userspaceTailscaleSidecar } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/tailscale-sidecar.ts";
import {
  blackboxProbeIngressRule,
  dnsEgressRule,
  errorsEgress,
  externalHttpsEgressRule,
  kubernetesApiEgressRule,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
  seaweedfsEgress,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { tailnetTags } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import { LLM_GATEWAY_VAULT_ITEM_ID } from "@shepherdjerred/homelab/cdk8s/src/resources/llm-gateway/index.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { AGENTS_TAILSCALE_STATE_SECRET, createAgentsRbac } from "./rbac.ts";
import { HERDR_RUNTIME_WORKERS, mountWorkerSsh } from "./workers.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: see the wiki how-to "Add a hosted
 * service".
 */
export const AGENTS_ACTIVE = true;

const AGENTS_UID = 1000;
const INGRESS_ID = "agents-ingress";
const TAILSCALE_SOCKS5_ADDR = "127.0.0.1:1055";

/**
 * Database environment with `DB_USER` and `DB_PASSWORD` declared ahead of
 * `AGENTS_DATABASE_URL` so kubelet expands `$(DB_USER)` and `$(DB_PASSWORD)`.
 */
function agentsDatabaseEnv(
  database: SingleAppDatabase,
): Record<string, EnvValue> {
  const { DATABASE_URL: url, ...credentials } = database.env;
  if (url === undefined) {
    throw new Error("singleAppDatabase must provide DATABASE_URL");
  }
  return { ...credentials, AGENTS_DATABASE_URL: url };
}

function buildTailscaleSidecarContainer(
  authSecret: ISecret,
  expectedHost: string,
  tags: string,
) {
  return userspaceTailscaleSidecar({
    uid: AGENTS_UID,
    authSecret,
    hostname: expectedHost,
    kubeSecretName: AGENTS_TAILSCALE_STATE_SECRET,
    tags,
    extraArgs: `--advertise-tags=${tags} --accept-routes=false`,
    extraEnv: {
      TS_SOCKS5_SERVER: EnvValue.fromValue(TAILSCALE_SOCKS5_ADDR),
    },
  });
}

function agentsAppEgress(database: SingleAppDatabase) {
  return [
    dnsEgressRule(),
    database.egress,
    otlpEgress(),
    errorsEgress(),
    seaweedfsEgress(),
    {
      to: [nsPeer("llm-gateway")],
      ports: [LLM_GATEWAY_ENDPOINT.tcp()],
    },
    {
      to: [
        {
          ...nsPeer("tracker"),
          podSelector: { matchLabels: { app: "tracker" } },
        },
      ],
      ports: [TRACKER_ENDPOINT.tcp()],
    },
    kubernetesApiEgressRule(),
    externalHttpsEgressRule(),
    { to: [{ ipBlock: { cidr: "0.0.0.0/0" } }], ports: [tcp(80)] },
    { to: [{ ipBlock: { cidr: "0.0.0.0/0" } }], ports: [{ protocol: "UDP" }] },
  ];
}

export function createAgentsDeployment(
  chart: Chart,
  database: SingleAppDatabase,
) {
  const agentsHost = tailnetService("agents");
  const dispatcherHost = tailnetService("agents-dispatcher");
  const dispatcherTags = tailnetTags(dispatcherHost);
  const serviceAccount = createAgentsRbac(chart);
  const securityContext = restrictedContainer(AGENTS_UID);
  const dbEnv = agentsDatabaseEnv(database);
  const service = new FirstPartyWebService(chart, "agents-web-service", {
    name: AGENTS_ENDPOINT.app,
    port: AGENTS_ENDPOINT.port,
    probes: {
      live: "/healthz",
      ready: "/readyz",
      startup: { failureThreshold: 18 },
    },
    deployment: {
      metadata: { labels: { app: AGENTS_ENDPOINT.app } },
      strategy: DeploymentStrategy.recreate(),
      securityContext: { fsGroup: AGENTS_UID },
      serviceAccount,
      automountServiceAccountToken: true,
    },
    containers: () => {
      const item = onePasswordSecret(chart, "agents-1p", "agents");
      const secret = Secret.fromSecretName(chart, "agents-secret", item.name);
      const gatewayItem = onePasswordSecret(
        chart,
        "agents-llm-gateway-1p",
        LLM_GATEWAY_VAULT_ITEM_ID,
      );
      const gatewaySecret = Secret.fromSecretName(
        chart,
        "agents-llm-gateway-secret",
        gatewayItem.name,
      );
      const s3Item = seaweedfsS3.item(chart, "agents-s3-1p");
      const s3Secret = Secret.fromSecretName(
        chart,
        "agents-s3-secret",
        s3Item.name,
      );
      const tsAuthItem = onePasswordSecret(
        chart,
        "tailscale-auth-key-onepassword",
        "mboftvs4fyptyqvg3anrfjy6vu",
        { name: "tailscale-auth-key" },
      );
      const tsAuthSecret = Secret.fromSecretName(
        chart,
        "tailscale-auth-key",
        tsAuthItem.name,
      );
      const credential = (key: string) =>
        EnvValue.fromSecretValue({ secret, key });
      return {
        init: [
          prismaMigrateInitContainer({
            image: firstPartyImageRecipe("agents"),
            securityContext,
            dbEnv,
          }),
        ],
        server: {
          image: firstPartyImageRecipe("agents"),
          securityContext,
          resources: {
            cpu: { request: Cpu.millis(250), limit: Cpu.millis(1500) },
            memory: { request: Size.mebibytes(256), limit: Size.gibibytes(1) },
          },
          envVariables: {
            ...dbEnv,
            ...bunServerEnv(AGENTS_ENDPOINT.port),
            ENVIRONMENT: EnvValue.fromValue("production"),
            ...errorsEnv({
              projectId: 30,
              publicKey: "8f7335cd64e1416bbdfdc2ec6fa1b671",
            }),
            TRUSTED_PROXIES: EnvValue.fromValue("10.244.0.0/16"),
            OPERATOR_LOGINS: EnvValue.fromValue("shepherdjerred@gmail.com"),
            PUBLIC_ORIGIN: EnvValue.fromValue(agentsHost.origin),
            AGENTS_HUB_TOKEN: credential("AGENTS_HUB_TOKEN"),
            AGENTS_DEVICE_TOKEN: credential("AGENTS_DEVICE_TOKEN"),
            AGENTS_SERVICE_TOKEN: credential("AGENTS_SERVICE_TOKEN"),
            AGENTS_SCHEDULER_TOKEN: credential("AGENTS_SCHEDULER_TOKEN"),
            TRACKER_API_URL: EnvValue.fromValue(TRACKER_ENDPOINT.url),
            HERDR_RUNTIME_WORKERS: EnvValue.fromValue(HERDR_RUNTIME_WORKERS),
            TAILSCALE_SOCKS5_PROXY: EnvValue.fromValue(TAILSCALE_SOCKS5_ADDR),
            LLM_GATEWAY_ADMIN_URL: EnvValue.fromValue(LLM_GATEWAY_ENDPOINT.url),
            LLM_GATEWAY_ADMIN_TOKEN: EnvValue.fromSecretValue({
              secret: gatewaySecret,
              key: "ADMIN_TOKEN",
            }),
            S3_ENDPOINT: EnvValue.fromValue(seaweedfsS3.endpoint),
            ...seaweedfsS3.bucketEnv("LLM_ARCHIVE_S3_BUCKET", "agents"),
            ...seaweedfsS3.credentialsEnv(s3Secret),
            ...otelEnv("agents"),
          },
        },
        sidecars: [
          buildTailscaleSidecarContainer(
            tsAuthSecret,
            dispatcherHost.host,
            dispatcherTags,
          ),
        ],
      };
    },
    serviceName: AGENTS_ENDPOINT.service,
    tailscale: {
      probePath: "/readyz",
      hosts: [
        {
          id: INGRESS_ID,
          host: agentsHost,
        },
      ],
    },
    policies: [
      {
        name: "agents-app-netpol",
        selects: "app",
        ingress: [
          prometheusIngressRule([AGENTS_ENDPOINT.port]),
          blackboxProbeIngressRule(AGENTS_ENDPOINT.port),
          {
            from: [
              {
                ...nsPeer("tailscale"),
                podSelector: {
                  matchLabels: {
                    "tailscale.com/managed": "true",
                    "tailscale.com/parent-resource-type": "ingress",
                    "tailscale.com/parent-resource-ns": "agents",
                    "tailscale.com/parent-resource": `agents-${INGRESS_ID}-ingress`,
                  },
                },
              },
              {
                ...nsPeer("alert-dashboard"),
                podSelector: { matchLabels: { app: "alert-dashboard" } },
              },
              {
                ...nsPeer("tracker"),
                podSelector: { matchLabels: { app: "tracker" } },
              },
              {
                ...nsPeer("artifacts"),
                podSelector: { matchLabels: { app: "artifacts" } },
              },
              {
                ...nsPeer("temporal"),
                podSelector: { matchLabels: { component: "infra-worker" } },
              },
              {
                ...nsPeer("temporal"),
                podSelector: { matchLabels: { component: "repo-worker" } },
              },
            ],
            ports: [AGENTS_ENDPOINT.tcp()],
          },
        ],
        egress: agentsAppEgress(database),
      },
    ],
  });
  const [server] = service.deployment.containers;
  if (server === undefined) {
    throw new Error("Expected the agents server container");
  }
  mountWorkerSsh(chart, server);
  return service;
}
