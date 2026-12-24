import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { createMergeWorker } from "@shepherdjerred/homelab/cdk8s/src/resources/merge/worker.ts";
import { adoptChartAddresses } from "@shepherdjerred/homelab/cdk8s/src/resources/cluster-baseline/root-addresses.ts";
import { createRenovateVerification } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/renovate-verification/index.ts";
import { createTemporalEtcdBackupWorker } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/etcd-backup-worker.ts";
import { createTemporalWorkerDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/worker.ts";
import { createStreambotWorker } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/streambot-worker.ts";
import { createTemporalAgentWorkerNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/agent-worker-network-policy.ts";
import { createTemporalWorkerNetworkPolicies } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/worker-network-policies.ts";

const TEMPORAL_SERVER_SERVICE_NAME = "temporal-temporal-server-service";

export function createTemporalWorkersChart(app: App): Chart {
  const chart = new Chart(app, "temporal-workers", {
    namespace: "temporal",
    disableResourceNameHashes: true,
  });

  createTemporalWorkerDeployment(chart, {
    serverServiceName: TEMPORAL_SERVER_SERVICE_NAME,
  });
  createTemporalEtcdBackupWorker(chart, {
    serverServiceName: TEMPORAL_SERVER_SERVICE_NAME,
  });
  createRenovateVerification(chart);
  createMergeWorker(chart, TEMPORAL_SERVER_SERVICE_NAME);
  createTemporalAgentWorkerNetworkPolicy(chart);
  createStreambotWorker(chart, TEMPORAL_SERVER_SERVICE_NAME);
  createTemporalWorkerNetworkPolicies(chart);
  // Adopt `temporal`'s `cdk8s.io/metadata.addr` selectors so every split worker
  // Deployment (including retained central workflow hosts cloned from the
  // candidate prototype) updates in place without immutable /spec/selector drift.
  adoptChartAddresses(chart, "temporal");

  return chart;
}
