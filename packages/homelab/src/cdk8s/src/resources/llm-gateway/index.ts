import { ApiObject, Duration, JsonPatch, Size, type Chart } from "cdk8s";
import {
  Cpu,
  type Deployment,
  DeploymentStrategy,
  EnvValue,
  PercentOrAbsolute,
  Secret,
  Volume,
} from "cdk8s-plus-31";
import {
  IntOrString,
  KubeService,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { LLM_GATEWAY_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import type { SingleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  otelEnv,
  seaweedfsS3,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import { geminiApiKeyEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import {
  blackboxExporterPeer,
  dnsEgressRule,
  externalHttpsEgressRule,
  nsPeer,
  otlpEgress,
  prometheusServerPeer,
  seaweedfsEgress,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { llmGatewayServerTokens } from "@shepherdjerred/homelab/cdk8s/src/misc/llm/gateway-tokens.ts";
import { tailnetService } from "homelab/src/platform-model.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/** Activation gate for llm-gateway chart and Argo Application. */
export const LLM_GATEWAY_ACTIVE = true;

/**
 * 1Password item in Homelab (Kubernetes) holding ca.pem and ca-key.pem. The key signs certificates
 * that workstations trust, so only this Deployment may mount the item.
 */
const CA_VAULT_ITEM_ID = "7kw3hhk64c5dwsmzgb2yf6usbi";

const ANTHROPIC_VAULT_ITEM_ID = "2c3nainwkqofvd2s2dkg5xmpje";
const OPENAI_VAULT_ITEM_ID = "3fb4jqdzw2mhnqx63xs6wc5pga";
const GROQ_VAULT_ITEM_ID = "uaem4aeb4divtzkgtn3azu2wna";
const LLM_GATEWAY_CA_MOUNT_PATH = "/etc/llm-gateway/ca";

const LLM_PROXY_PORT = 8080;
const LLM_GATEWAY_REPLICAS = 2;
const LLM_GATEWAY_ROLLOUT = {
  // The old Pod keeps serving until a new one is ready.
  strategy: DeploymentStrategy.rollingUpdate({
    maxSurge: PercentOrAbsolute.absolute(1),
    maxUnavailable: PercentOrAbsolute.absolute(0),
  }),
  // A stopping gateway ends the requests it has and records them. It takes at most 895 s,
  // and about 5 s when it has none. `src/lifecycle` in packages/llm-gateway checks its
  // limits against this value, so change `GRACE_PERIOD` there too.
  terminationGracePeriod: Duration.seconds(900),
};

const LLM_GATEWAY_RESOURCES = {
  cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
  memory: { request: Size.mebibytes(128), limit: Size.mebibytes(512) },
};

export function createLlmGatewayDeployment(
  chart: Chart,
  database: SingleAppDatabase,
) {
  let caVolume: Volume | undefined;

  const webService = new FirstPartyWebService(
    chart,
    "llm-gateway-web-service",
    {
      name: "llm-gateway",
      port: LLM_GATEWAY_ENDPOINT.port,
      probes: {
        live: "/healthz",
        ready: "/readyz",
        startup: { failureThreshold: 18 },
      },
      deployment: {
        ...LLM_GATEWAY_ROLLOUT,
        automountServiceAccountToken: false,
        securityContext: {
          fsGroup: 1000,
          ensureNonRoot: true,
        },
      },
      containers: () => {
        const caItem = onePasswordSecret(
          chart,
          "llm-gateway-1p",
          CA_VAULT_ITEM_ID,
        );
        const caSecret = Secret.fromSecretName(
          chart,
          "llm-gateway-secret",
          caItem.name,
        );
        caVolume = Volume.fromSecret(chart, "llm-gateway-ca-volume", caSecret, {
          name: "llm-gateway-ca",
          items: {
            "ca.pem": { path: "ca.pem" },
            "ca-key.pem": { path: "ca-key.pem" },
          },
          defaultMode: 0o440,
        });

        const s3Secret = Secret.fromSecretName(
          chart,
          "llm-gateway-s3-secret",
          seaweedfsS3.item(chart, "llm-gateway-s3-1p").name,
        );
        const anthropicItem = onePasswordSecret(
          chart,
          "llm-gateway-anthropic-1p",
          ANTHROPIC_VAULT_ITEM_ID,
        );
        const anthropicSecret = Secret.fromSecretName(
          chart,
          "llm-gateway-anthropic-secret",
          anthropicItem.name,
        );
        const openaiItem = onePasswordSecret(
          chart,
          "llm-gateway-openai-1p",
          OPENAI_VAULT_ITEM_ID,
        );
        const openaiSecret = Secret.fromSecretName(
          chart,
          "llm-gateway-openai-secret",
          openaiItem.name,
        );
        const groqItem = onePasswordSecret(
          chart,
          "llm-gateway-groq-1p",
          GROQ_VAULT_ITEM_ID,
        );
        const groqSecret = Secret.fromSecretName(
          chart,
          "llm-gateway-groq-secret",
          groqItem.name,
        );

        return {
          server: {
            image: firstPartyImageRecipe("llm-gateway"),
            securityContext: restrictedContainer(1000),
            resources: LLM_GATEWAY_RESOURCES,
            envVariables: {
              ...database.env,
              ...llmGatewayServerTokens(chart),
              HOME: EnvValue.fromValue("/tmp"),
              HOST: EnvValue.fromValue("0.0.0.0"),
              PORT: EnvValue.fromValue(String(LLM_GATEWAY_ENDPOINT.port)),
              PROXY_PORT: EnvValue.fromValue(String(LLM_PROXY_PORT)),
              CATALOG_PATH: EnvValue.fromValue("/etc/llm-gateway/catalog.json"),
              CA_CERT_PATH: EnvValue.fromValue(
                `${LLM_GATEWAY_CA_MOUNT_PATH}/ca.pem`,
              ),
              CA_KEY_PATH: EnvValue.fromValue(
                `${LLM_GATEWAY_CA_MOUNT_PATH}/ca-key.pem`,
              ),
              ...otelEnv("llm-gateway"),
              SEAWEEDFS_ENDPOINT: EnvValue.fromValue(seaweedfsS3.endpoint),
              ...seaweedfsS3.bucketEnv("SEAWEEDFS_BUCKET", "llm-gateway"),
              SEAWEEDFS_REGION: EnvValue.fromValue("us-east-1"),
              SEAWEEDFS_ACCESS_KEY: EnvValue.fromSecretValue({
                secret: s3Secret,
                key: "SEAWEEDFS_ACCESS_KEY_ID",
              }),
              SEAWEEDFS_SECRET_KEY: EnvValue.fromSecretValue({
                secret: s3Secret,
                key: "SEAWEEDFS_SECRET_ACCESS_KEY",
              }),
              ANTHROPIC_API_KEY: EnvValue.fromSecretValue({
                secret: anthropicSecret,
                key: "ANTHROPIC_API_KEY",
              }),
              OPENAI_API_KEY: EnvValue.fromSecretValue({
                secret: openaiSecret,
                key: "OPENAI_API_KEY",
              }),
              GEMINI_API_KEY: geminiApiKeyEnv(chart, "llm-gateway-prod"),
              GROQ_API_KEY: EnvValue.fromSecretValue({
                secret: groqSecret,
                key: "credential",
              }),
            },
          },
        };
      },
      serviceName: "llm-gateway",
      tailscale: {
        probePath: "/readyz",
        hosts: [
          {
            id: "llm-gateway-ingress",
            host: tailnetService("llm-gateway"),
          },
        ],
      },
      policies: [
        {
          name: "llm-gateway-app-netpol",
          selects: "app",
          ingress: [
            {
              from: [
                nsPeer("tailscale"),
                prometheusServerPeer(),
                blackboxExporterPeer(),
                nsPeer("agents"),
                nsPeer("alert-dashboard"),
                nsPeer("finance"),
                nsPeer("storm-brain"),
                nsPeer("tasknotes"),
                nsPeer("media"),
                nsPeer("orange"),
                nsPeer("scout-prod"),
                nsPeer("scout-beta"),
                nsPeer("temporal"),
                {
                  ...nsPeer("support"),
                  podSelector: { matchLabels: { app: "support" } },
                },
                {
                  ...nsPeer("antispam"),
                  podSelector: { matchLabels: { app: "antispam" } },
                },
              ],
              ports: [LLM_GATEWAY_ENDPOINT.tcp()],
            },
            {
              from: [nsPeer("tailscale"), nsPeer("arcade")],
              ports: [tcp(LLM_PROXY_PORT)],
            },
          ],
          egress: [
            dnsEgressRule(),
            database.egress,
            externalHttpsEgressRule(),
            otlpEgress(),
            seaweedfsEgress(),
          ],
        },
      ],
    },
  );

  applyLlmGatewayScaling(webService.deployment);

  const serverContainer = webService.deployment.containers[0];
  if (serverContainer === undefined || caVolume === undefined) {
    throw new Error(
      "Expected server container and CA volume on llm-gateway Deployment",
    );
  }
  serverContainer.addPort({ name: "proxy", number: LLM_PROXY_PORT });
  serverContainer.mount(LLM_GATEWAY_CA_MOUNT_PATH, caVolume, {
    readOnly: true,
  });

  createLlmGatewayPdb(chart);
  createLlmProxyService(chart);

  return webService;
}

function applyLlmGatewayScaling(deployment: Deployment) {
  ApiObject.of(deployment).addJsonPatch(
    JsonPatch.replace("/spec/replicas", LLM_GATEWAY_REPLICAS),
    JsonPatch.add("/spec/template/spec/affinity", {
      podAntiAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [
          {
            weight: 100,
            podAffinityTerm: {
              labelSelector: { matchLabels: { app: "llm-gateway" } },
              topologyKey: "kubernetes.io/hostname",
            },
          },
        ],
      },
    }),
  );
}

function createLlmGatewayPdb(chart: Chart) {
  new ApiObject(chart, "llm-gateway-pdb", {
    apiVersion: "policy/v1",
    kind: "PodDisruptionBudget",
    metadata: { name: "llm-gateway" },
    spec: {
      minAvailable: 1,
      selector: { matchLabels: { app: "llm-gateway" } },
      unhealthyPodEvictionPolicy: "AlwaysAllow",
    },
  });
}

function createLlmProxyService(chart: Chart) {
  new KubeService(chart, "llm-proxy-service", {
    metadata: {
      name: "llm-proxy",
      annotations: {
        "tailscale.com/hostname": tailnetService("llm-proxy").host,
      },
    },
    spec: {
      type: "LoadBalancer",
      loadBalancerClass: "tailscale",
      selector: { app: "llm-gateway" },
      ports: [
        {
          name: "proxy",
          port: LLM_PROXY_PORT,
          targetPort: IntOrString.fromNumber(LLM_PROXY_PORT),
          protocol: "TCP",
        },
      ],
    },
  });
}
