import { Size, type Chart } from "cdk8s";
import { Cpu, EnvValue } from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { SUPPORT_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/resources/support/index.ts";
import {
  SUPPORT_GITHUB_WORKER_COMPONENT,
  supportGitHubAppCredentials,
  supportGitHubBridgeCredentials,
} from "@shepherdjerred/homelab/cdk8s/src/resources/support/github-credentials.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import {
  temporalMetricsAddressEnv,
  temporalTelemetryEgressRules,
  temporalTelemetryEnvironment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { createTemporalDomainWorker } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/domain-worker.ts";
import { metricsIngress } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/worker-network-policies.ts";

export function createSupportGitHubWorker(
  chart: Chart,
  serverServiceName: string,
) {
  const workerName = "temporal-support-github-worker";
  const deployment = createTemporalDomainWorker(chart, {
    name: workerName,
    component: SUPPORT_GITHUB_WORKER_COMPONENT,
    featureFlagsEnabled: false,
    automountServiceAccountToken: false,
    cpuRequest: Cpu.millis(100),
    cpuLimit: Cpu.millis(500),
    memoryRequest: Size.mebibytes(256),
    memoryLimit: Size.mebibytes(512),
    envVariables: {
      ...temporalAddressEnv(serverServiceName),
      ...temporalMetricsAddressEnv(),
      ...temporalTelemetryEnvironment(workerName),
      ...supportGitHubBridgeCredentials(chart, [
        "SUPPORT_GITHUB_DELIVERY_TOKEN",
      ]),
      ...supportGitHubAppCredentials(chart),
      TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("support-github"),
      ENVIRONMENT: EnvValue.fromValue("production"),
      FEATURE_FLAGS_MODE: EnvValue.fromValue("disabled"),
    },
  });
  deployment.metadata.addAnnotation(
    "operator.1password.io/auto-restart",
    "true",
  );
  new KubeNetworkPolicy(chart, `${workerName}-server-ingress`, {
    metadata: { name: `${workerName}-server-ingress` },
    spec: {
      podSelector: { matchLabels: { app: "temporal-server" } },
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [
            {
              podSelector: {
                matchLabels: { component: SUPPORT_GITHUB_WORKER_COMPONENT },
              },
            },
          ],
          ports: [tcp(7233)],
        },
      ],
    },
  });
  new KubeNetworkPolicy(chart, `${workerName}-netpol`, {
    metadata: { name: `${workerName}-netpol` },
    spec: {
      podSelector: {
        matchLabels: { component: SUPPORT_GITHUB_WORKER_COMPONENT },
      },
      policyTypes: ["Ingress", "Egress"],
      ingress: metricsIngress([9464, 9465]),
      egress: [
        dnsEgressRule(),
        ...temporalTelemetryEgressRules(),
        externalHttpsEgressRule(),
        {
          to: [{ podSelector: { matchLabels: { app: "temporal-server" } } }],
          ports: [tcp(7233)],
        },
        { to: [SUPPORT_ENDPOINT.peer()], ports: [SUPPORT_ENDPOINT.tcp()] },
      ],
    },
  });
}
