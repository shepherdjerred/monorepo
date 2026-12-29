import { ApiObject, JsonPatch, type Chart } from "cdk8s";
import { EnvValue, ServiceAccount, type ISecret } from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  FLAGS_EVALUATION_ENDPOINT,
  OTLP_GATEWAY_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { telemetryEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  codexApiKeyEnvVars,
  llmGatewayEnvVars,
  llmWorkloadKeyEnvVars,
} from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import {
  dnsEgressRule,
  flagsEgress,
  lokiOtlpEgress,
  otlpEgress,
  prometheusIngressRule,
  publicAddressPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { PROD_NODE_HOSTNAME } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { temporalFeatureFlagEnvironment } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/feature-flags.ts";
import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import promotionPolicy from "homelab/src/talos/seccomp/promotion-policy.json" with { type: "json" };
import { createTemporalAgentWorker } from "./agent-worker.ts";
import { temporalWorkloadOpenAiEnv } from "./openai-workload-env.ts";

export const RENOVATE_PROPOSAL_COMPONENT = "renovate-proposal-worker";
const WORKER_NAME = `temporal-${RENOVATE_PROPOSAL_COMPONENT}`;

export function createTemporalRenovateProposalWorker(
  chart: Chart,
  props: { serverServiceName: string; temporalSecret: ISecret },
): void {
  const serviceAccount = new ServiceAccount(chart, `${WORKER_NAME}-sa`, {
    metadata: { name: WORKER_NAME },
    automountToken: false,
  });
  const deployment = createTemporalAgentWorker(chart, {
    name: WORKER_NAME,
    component: RENOVATE_PROPOSAL_COMPONENT,
    sandboxSeccompProfile: `profiles/${promotionPolicy.selected}`,
    initializeStickyTmpDirectory: true,
    mountKubernetesAuditAccess: false,
    // The provider reaches the LLM gateway with its own virtual key; the
    // poller's flag and telemetry endpoints stay closed to it.
    additionalProviderBlockedTcpPorts: [
      FLAGS_EVALUATION_ENDPOINT.port,
      OTLP_GATEWAY_ENDPOINT.port,
    ],
    serviceAccount,
    envVariables: {
      ...temporalFeatureFlagEnvironment(),
      ...temporalAddressEnv(props.serverServiceName),
      ...temporalMetricsAddressEnv(),
      ...telemetryEnv({ serviceName: WORKER_NAME }),
      ...codexApiKeyEnvVars(props.temporalSecret),
      ...llmGatewayEnvVars(
        props.temporalSecret,
        "temporal-renovate-proposal-worker",
      ),
      ...llmWorkloadKeyEnvVars(chart, ["temporal-renovate-proposal"]),
      ...temporalWorkloadOpenAiEnv(props.temporalSecret, ["renovate-proposal"]),
      TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("renovate-proposal"),
      AGENT_PROVIDER_UID: EnvValue.fromValue("1001"),
      ENVIRONMENT: EnvValue.fromValue("production"),
    },
  });

  // The reviewed Localhost profile is installed on the production node only.
  ApiObject.of(deployment).addJsonPatch(
    JsonPatch.add("/spec/template/spec/nodeSelector", {
      "kubernetes.io/hostname": PROD_NODE_HOSTNAME,
      "kubernetes.io/os": "linux",
      "kubernetes.io/arch": "amd64",
    }),
    JsonPatch.add(
      "/spec/template/spec/initContainers/0/securityContext/seccompProfile",
      { type: "RuntimeDefault" },
    ),
  );

  new KubeNetworkPolicy(chart, `${WORKER_NAME}-netpol`, {
    metadata: { name: `${WORKER_NAME}-netpol` },
    spec: {
      podSelector: { matchLabels: { component: RENOVATE_PROPOSAL_COMPONENT } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9464, 9465])],
      egress: [
        dnsEgressRule(),
        {
          // The UID firewall reserves this route for the trusted poller.
          to: [{ podSelector: { matchLabels: { app: "temporal-server" } } }],
          ports: [tcp(7233)],
        },
        flagsEgress(),
        otlpEgress(),
        lokiOtlpEgress(),
        // GitHub, OpenAI and public package registries use dynamic addresses.
        { to: [publicAddressPeer()], ports: [tcp(443)] },
      ],
    },
  });
}
