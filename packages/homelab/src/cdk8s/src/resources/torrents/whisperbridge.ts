import {
  Cpu,
  Deployment,
  DeploymentStrategy,
  EnvValue,
  SeccompProfileType,
  Secret,
  Service,
} from "cdk8s-plus-31";
import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { LLM_GATEWAY_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  dnsEgressRule,
  llmGatewayEgress,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import {
  withCommonProps,
  setRevisionHistoryLimit,
  ROOT_UID,
  ROOT_GID,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

export function createWhisperbridgeDeployment(chart: Chart) {
  // OnePassword item holding the Whisperbridge virtual key for llm-gateway (Groq upstream).
  const gatewaySecrets = onePasswordSecret(
    chart,
    "whisperbridge-llm-gateway-1p",
    "y4r7c4cvxmkcejp3stnz6phzl4",
    { name: "whisperbridge-llm-gateway" },
  );

  const deployment = new Deployment(chart, "whisperbridge", {
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    metadata: {
      annotations: {
        "ignore-check.kube-linter.io/run-as-non-root":
          "Whisperbridge requires root for container operations",
        "ignore-check.kube-linter.io/no-read-only-root-fs":
          "Whisperbridge requires writable filesystem for runtime data",
      },
    },
  });

  deployment.addContainer(
    withCommonProps({
      image: `mccloud/bazarr-openai-whisperbridge:${versions["mccloud/bazarr-openai-whisperbridge"]}`,
      portNumber: 9000,
      securityContext: {
        user: ROOT_UID,
        group: ROOT_GID,
        ensureNonRoot: false,
        readOnlyRootFilesystem: false,
        seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
      },
      envVariables: {
        OPENAI_API_KEY: EnvValue.fromSecretValue({
          secret: Secret.fromSecretName(
            chart,
            "whisperbridge-llm-gateway-key",
            gatewaySecrets.name,
          ),
          key: "LLM_GATEWAY_API_KEY",
        }),
        OPENAI_BASE_URL: EnvValue.fromValue(
          `${LLM_GATEWAY_ENDPOINT.url}/groq/openai/v1`,
        ),
        WHISPER_MODEL: EnvValue.fromValue("whisper-large-v3"),
      },
      resources: {
        cpu: {
          request: Cpu.millis(10),
          limit: Cpu.millis(500),
        },
        memory: {
          request: Size.mebibytes(64),
          limit: Size.mebibytes(256),
        },
      },
    }),
  );

  setRevisionHistoryLimit(deployment);

  new Service(chart, "whisperbridge-service", {
    selector: deployment,
    ports: [{ port: 9000 }],
  });

  // Bazarr sends it audio in-namespace; its one outbound call is the in-cluster
  // llm-gateway Groq reverse-proxy route (`OPENAI_BASE_URL`).
  new KubeNetworkPolicy(chart, "whisperbridge-egress-policy", {
    metadata: { name: "whisperbridge-egress-policy" },
    spec: {
      podSelector: { matchLabels: deployment.matchLabels },
      policyTypes: ["Egress"],
      egress: [dnsEgressRule(), llmGatewayEgress()],
    },
  });
}
