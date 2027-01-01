import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { singleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import { createFeedsDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/feeds/index.ts";

export function createFeedsChart(app: App) {
  const chart = new Chart(app, "feeds", {
    namespace: "feeds",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "feeds-namespace", { metadata: { name: "feeds" } });
  // Feeds serves from its own PostgreSQL cluster.
  const database = singleAppDatabase(chart, {
    app: "feeds",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
  });
  database.createClusterIngressPolicy(
    "feeds-pg-netpol",
    { app: "feeds" },
    { name: "feeds-pg-netpol" },
  );
  createFeedsDeployment(chart, database);
  return chart;
}
