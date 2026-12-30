import { Size, type Chart } from "cdk8s";
import { Cpu, EnvValue, Secret } from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { telemetryEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  dnsEgressRule,
  flagsEgress,
  lokiOtlpEgress,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
  publicAddressPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import {
  createTemporalDomainWorker,
  statelessWorkerRollingUpdate,
} from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/domain-worker.ts";
import { MERGE_COMPONENT, mergeWorkerAuth } from "./release.ts";
import {
  MERGE_RELEASE,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";

const providerFields = [
  "MERGE_GITHUB_APP_ID",
  "MERGE_GITHUB_APP_INSTALLATION_ID",
  "MERGE_GITHUB_APP_PRIVATE_KEY",
  "MERGE_WOODPECKER_TOKEN",
] as const;

export function createMergeWorker(
  chart: Chart,
  serverServiceName: string,
  release: MergeRelease = MERGE_RELEASE,
): void {
  if (release.stage === "prepared") return;
  const item = onePasswordSecret(
    chart,
    "merge-provider-1p",
    release.providerItem,
    { name: "merge-provider" },
  );
  const secret = Secret.fromSecretName(
    chart,
    "merge-provider-secret",
    item.name,
  );
  const name = "temporal-merge-worker";
  createTemporalDomainWorker(chart, {
    name,
    component: MERGE_COMPONENT,
    // Stateless activity worker (zero PVCs; Hub serializes single-use leases).
    strategy: statelessWorkerRollingUpdate(),
    automountServiceAccountToken: false,
    cpuRequest: Cpu.millis(100),
    cpuLimit: Cpu.millis(500),
    memoryRequest: Size.mebibytes(256),
    memoryLimit: Size.mebibytes(768),
    envVariables: {
      ...temporalAddressEnv(serverServiceName),
      ...temporalMetricsAddressEnv(),
      TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("merge"),
      ENVIRONMENT: EnvValue.fromValue("production"),
      ...telemetryEnv({ serviceName: name }),
      ...mergeWorkerAuth(chart, release),
      ...Object.fromEntries(
        providerFields.map((key) => [
          key,
          EnvValue.fromSecretValue({ secret, key }),
        ]),
      ),
    },
  });
  new KubeNetworkPolicy(chart, "merge-worker-netpol", {
    metadata: { name: "temporal-merge-worker-netpol" },
    spec: {
      podSelector: { matchLabels: { component: MERGE_COMPONENT } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9464, 9465])],
      egress: [
        dnsEgressRule(),
        flagsEgress(),
        otlpEgress(),
        lokiOtlpEgress(),
        {
          to: [{ podSelector: { matchLabels: { app: "temporal-server" } } }],
          ports: [tcp(7233)],
        },
        {
          to: [
            {
              ...nsPeer("alert-dashboard"),
              podSelector: { matchLabels: { app: "alert-dashboard" } },
            },
          ],
          ports: [tcp(7341)],
        },
        { to: [publicAddressPeer()], ports: [tcp(443)] },
      ],
    },
  });
}
