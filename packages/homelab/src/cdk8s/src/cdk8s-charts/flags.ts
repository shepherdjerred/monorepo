import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import { singleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  FLAGS_ACTIVE,
  createFlagsDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/flags/index.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createFlagsChart(app: App, active = FLAGS_ACTIVE) {
  const chart = new Chart(app, "flags", {
    namespace: "flags",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "flags-namespace", { metadata: { name: "flags" } });
  // Flags serves from its own PostgreSQL cluster. Its data comes from the
  // SQLite file on flags-data through the verified cutover import that runs
  // before the server (packages/flags/src/migration).
  const database = singleAppDatabase(chart, {
    app: "flags",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
  });
  database.createClusterIngressPolicy(
    "flags-pg-netpol",
    { app: "flags" },
    { name: "flags-pg-netpol" },
  );
  createFlagsDeployment(chart, database);
  return chart;
}
