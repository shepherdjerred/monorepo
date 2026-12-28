import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, type Deployment, EnvValue } from "cdk8s-plus-31";
import { createTemporalDomainWorker } from "./domain-worker.ts";
import { telemetryEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";

const DEPLOYMENT_NAME = "monorepo-central-workflows";

function createWorkflowWorker(
  chart: Chart,
  props: {
    serverServiceName: string;
    track: "candidate";
  },
): Deployment {
  return createTemporalDomainWorker(chart, {
    name: `temporal-workflows-${props.track}`,
    component: `central-workflows-${props.track}`,
    podLabels: { "worker-family": "central-workflows" },
    cpuRequest: Cpu.millis(250),
    cpuLimit: Cpu.millis(1000),
    // Delivery clones this candidate host into every retained
    // `delivery-wf-retained-*` host, most of which idle once drained. Their
    // measured working set (7d, 2026-12-25) is p50 776Mi and p95 993Mi. An
    // understated request let 29 of them overfill torvalds that week.
    memoryRequest: Size.mebibytes(1024),
    memoryLimit: Size.gibibytes(2),
    automountServiceAccountToken: false,
    // Unlike application secrets, Flags evaluation reachability is not a
    // credential — port 7361 is credentialless (see worker-network-policies.ts).
    // This role's worker.ts main() calls initializeCallGraphTracing()
    // unconditionally, and it is the only role that actually hosts workflow
    // code, so it must resolve temporal-call-graph-tracing itself.
    envVariables: {
      // SWC's native addon rejects /tmp on Kubernetes emptyDir (mode 2777, no
      // sticky bit) with ERR_SWC_NATIVE_CACHE. Pin HOME to bun's 0700 home dir
      // so both current and already-published retained images (which baked
      // ENV HOME=/tmp in #7387) bundle Temporal workflows cleanly.
      HOME: EnvValue.fromValue("/home/bun"),
      ...temporalAddressEnv(props.serverServiceName),
      TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
      ...temporalMetricsAddressEnv(),
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("workflows"),
      TEMPORAL_WORKER_DEPLOYMENT_NAME: EnvValue.fromValue(DEPLOYMENT_NAME),
      ENVIRONMENT: EnvValue.fromValue("production"),
      ...telemetryEnv({ serviceName: "temporal-central-workflows" }),
    },
  });
}

export function createTemporalWorkflowWorkers(
  chart: Chart,
  props: { serverServiceName: string },
): { candidate: Deployment } {
  return {
    candidate: createWorkflowWorker(chart, { ...props, track: "candidate" }),
  };
}
