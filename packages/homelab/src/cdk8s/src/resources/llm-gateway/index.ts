import { ApiObject, JsonPatch, Size, type Chart } from "cdk8s";
import { Cpu, EnvValue } from "cdk8s-plus-31";
import {
  IntOrString,
  KubePodDisruptionBudget,
  KubeService,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  nsPeer,
  seaweedfsEgress,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: see the wiki how-to "Add a hosted
 * service".
 */
export const LLM_GATEWAY_ACTIVE = false;

const LLM_GATEWAY_PORT = 7480;
const LLM_PROXY_PORT = 8080;
const LLM_GATEWAY_REPLICAS = 2;

const LLM_GATEWAY_RESOURCES = {
  cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
  memory: { request: Size.mebibytes(128), limit: Size.mebibytes(512) },
};

function buildLlmGatewayEnv(): Record<string, EnvValue> {
  return {
    HOME: EnvValue.fromValue("/tmp"),
    HOST: EnvValue.fromValue("0.0.0.0"),
    PORT: EnvValue.fromValue(String(LLM_GATEWAY_PORT)),
    PROXY_PORT: EnvValue.fromValue(String(LLM_PROXY_PORT)),
    CATALOG_PATH: EnvValue.fromValue("/etc/llm-gateway/catalog.json"),
    OTLP_ENDPOINT: EnvValue.fromValue(
      "http://alloy-gateway.observability.svc.cluster.local:4318",
    ),
    SEAWEEDFS_ENDPOINT: EnvValue.fromValue(
      "http://seaweedfs-s3.seaweedfs.svc.cluster.local:8333",
    ),
    SEAWEEDFS_BUCKET: EnvValue.fromValue("llm-archive"),
    OTEL_SERVICE_NAME: EnvValue.fromValue("llm-gateway"),
  };
}

export function createLlmGatewayDeployment(chart: Chart) {
  const webService = new FirstPartyWebService(
    chart,
    "llm-gateway-web-service",
    {
      name: "llm-gateway",
      port: LLM_GATEWAY_PORT,
      probes: { live: "/healthz", ready: "/healthz" },
      deployment: {
        automountServiceAccountToken: false,
      },
      containers: () => ({
        server: {
          image: firstPartyImageRecipe("llm-gateway"),
          securityContext: restrictedContainer(1000),
          resources: LLM_GATEWAY_RESOURCES,
          envVariables: buildLlmGatewayEnv(),
        },
      }),
      serviceName: "llm-gateway",
      tailscale: {
        probePath: "/healthz",
        hosts: [
          {
            id: "llm-gateway-ingress",
            // A prepared service renders nothing, so the platform model cannot
            // declare its tailnet name yet. Activation declares "llm-gateway" in
            // platform-model.json and replaces this with tailnetService("llm-gateway").
            host: {
              host: "llm-gateway",
              namespace: "llm-gateway",
              exposure: "ingress",
            },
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
                nsPeer("prometheus"),
                nsPeer("alert-dashboard"),
              ],
              ports: [tcp(LLM_GATEWAY_PORT)],
            },
            {
              from: [nsPeer("tailscale")],
              ports: [tcp(LLM_PROXY_PORT)],
            },
          ],
          egress: [
            dnsEgressRule(),
            externalHttpsEgressRule(),
            {
              to: [nsPeer("observability")],
              ports: [tcp(4318)],
            },
            seaweedfsEgress(),
          ],
        },
      ],
    },
  );

  ApiObject.of(webService.deployment).addJsonPatch(
    JsonPatch.replace("/spec/replicas", LLM_GATEWAY_REPLICAS),
  );

  const serverContainer = webService.deployment.containers[0];
  if (serverContainer === undefined) {
    throw new Error("Expected server container on llm-gateway Deployment");
  }
  serverContainer.addPort({ name: "proxy", number: LLM_PROXY_PORT });

  new KubePodDisruptionBudget(chart, "llm-gateway-pdb", {
    metadata: { name: "llm-gateway" },
    spec: {
      minAvailable: IntOrString.fromNumber(1),
      selector: { matchLabels: { app: "llm-gateway" } },
    },
  });

  new KubeService(chart, "llm-proxy-service", {
    metadata: {
      name: "llm-proxy",
      annotations: {
        // A prepared service renders nothing, so the platform model cannot
        // declare its tailnet name yet. Activation declares "llm-proxy" in
        // platform-model.json and replaces this with tailnetService("llm-proxy").host.
        "tailscale.com/hostname": "llm-proxy",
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

  return webService;
}
