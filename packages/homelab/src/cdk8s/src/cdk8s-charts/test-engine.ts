import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import { singleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  TEST_ENGINE_ACTIVE,
  createTestEngineDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/test-engine/index.ts";

/** First-party Test Engine ops console and PostgreSQL database. */
export function createTestEngineChart(app: App, active = TEST_ENGINE_ACTIVE) {
  const chart = new Chart(app, "test-engine", {
    namespace: "test-engine",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "test-engine-namespace", {
    metadata: { name: "test-engine" },
  });
  const database = singleAppDatabase(chart, {
    app: "test-engine",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
    // test_engine_db is >5 GB and receives continuous CI run ingestion; 512MB
    // shared_buffers keeps hot test_cases and active execution index pages
    // resident between 15-minute checkpoints instead of evicting early to ZFS.
    postgresqlParameters: {
      shared_buffers: "512MB",
      effective_cache_size: "1536MB",
    },
    resources: {
      requests: { memory: "768Mi" },
      limits: { cpu: "1000m", memory: "1536Mi" },
    },
    // Velero snapshots count against the ZFS quota. Random index inserts rewrite
    // about 1.4 GB every six hours, so snapshots held 21 GB beside 3.4 GB of
    // live data and nearly filled 32Gi (AI-2220).
    volumeSize: "96Gi",
  });
  database.createClusterIngressPolicy(
    "test-engine-pg-netpol",
    { app: "test-engine" },
    { name: "test-engine-pg-netpol" },
  );
  createTestEngineDeployment(chart, database);
  return chart;
}
