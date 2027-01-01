import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { singleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import { createAnalyticsDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/analytics/index.ts";

export function createAnalyticsChart(app: App) {
  const chart = new Chart(app, "analytics", {
    namespace: "analytics",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "analytics-namespace", {
    metadata: { name: "analytics" },
  });
  const database = singleAppDatabase(chart, {
    app: "analytics",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB, PostgresqlSpecUsers.CREATEROLE],
  });
  database.createClusterIngressPolicy(
    "analytics-pg-netpol",
    { app: "analytics" },
    { name: "analytics-pg-netpol" },
  );
  createAnalyticsDeployment(chart, database);
  return chart;
}
