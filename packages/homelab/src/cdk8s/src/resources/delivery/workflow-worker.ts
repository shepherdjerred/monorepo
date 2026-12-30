import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { Size, type Chart } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  PercentOrAbsolute,
} from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  dnsEgressRule,
  prometheusIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { createTemporalDomainWorker } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/domain-worker.ts";
import { ERRORS_INGEST_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { errorsEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";

/** Deterministic orchestration has no provider, vault, API or Kubernetes authority. */
export function createDeliveryWorkflowWorker(
  chart: Chart,
  serverServiceName: string,
) {
  const deployment = createTemporalDomainWorker(chart, {
    name: "temporal-delivery-workflows",
    deploymentName: "temporal-delivery-workflows",
    component: "delivery-workflows",
    // Stateless deterministic workflow worker (no PVCs): RollingUpdate prevents
    // poller gaps during delivery-control-plane rollouts.
    strategy: DeploymentStrategy.rollingUpdate({
      maxSurge: PercentOrAbsolute.absolute(1),
      maxUnavailable: PercentOrAbsolute.absolute(0),
    }),
    featureFlagsEnabled: false,
    cpuRequest: Cpu.millis(100),
    cpuLimit: Cpu.millis(1000),
    // 14d working set to 2026-11-08: p95 0.95Gi, max 1.18Gi, and a 1Gi limit
    // OOM-killed it. Request the p95 and leave headroom above max.
    memoryRequest: Size.mebibytes(1024),
    memoryLimit: Size.mebibytes(1536),
    envVariables: {
      // SWC's native addon rejects /tmp on Kubernetes emptyDir (mode 2777, no
      // sticky bit) with ERR_SWC_NATIVE_CACHE. Pin HOME to bun's 0700 home dir
      // so workflow bundling never falls back to /tmp.
      HOME: EnvValue.fromValue("/home/bun"),
      ...temporalAddressEnv(serverServiceName),
      TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("delivery-workflows"),
      ...temporalMetricsAddressEnv(),
      ENVIRONMENT: EnvValue.fromValue("production"),
      ...errorsEnv({
        projectId: 12,
        publicKey: "5631d27e8c23446cb988ff1c653fdb1c",
      }),
    },
  });
  new KubeNetworkPolicy(chart, "delivery-workflows-network", {
    spec: {
      podSelector: { matchLabels: { component: "delivery-workflows" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9464, 9465])],
      egress: [
        dnsEgressRule(),
        {
          to: [ERRORS_INGEST_ENDPOINT.peer()],
          ports: [ERRORS_INGEST_ENDPOINT.tcp()],
        },
        {
          to: [{ podSelector: { matchLabels: { app: "temporal-server" } } }],
          ports: [tcp(7233)],
        },
      ],
    },
  });
  return deployment;
}
