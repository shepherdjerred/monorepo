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
import {
  dnsEgressRule,
  externalHttpsEgressRule,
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
  // OnePassword item for Groq API key
  const groqSecrets = onePasswordSecret(
    chart,
    "groq-secrets",
    "uaem4aeb4divtzkgtn3azu2wna",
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
            "groq-api-key",
            groqSecrets.name,
          ),
          key: "credential",
        }),
        OPENAI_BASE_URL: EnvValue.fromValue("https://api.groq.com/openai/v1"),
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

  // Bazarr sends it audio in-namespace; its one outbound call is Groq's
  // OpenAI-compatible API (`OPENAI_BASE_URL`).
  new KubeNetworkPolicy(chart, "whisperbridge-egress-policy", {
    metadata: { name: "whisperbridge-egress-policy" },
    spec: {
      podSelector: { matchLabels: deployment.matchLabels },
      policyTypes: ["Egress"],
      egress: [dnsEgressRule(), externalHttpsEgressRule()],
    },
  });
}
