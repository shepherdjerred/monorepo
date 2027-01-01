import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { singleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import { createAgentsDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/agents/index.ts";

export function createAgentsChart(app: App) {
  const chart = new Chart(app, "agents", {
    namespace: "agents",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "agents-namespace", { metadata: { name: "agents" } });
  const database = singleAppDatabase(chart, {
    app: "agents",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
  });
  database.createClusterIngressPolicy(
    "agents-pg-netpol",
    { app: "agents" },
    { name: "agents-pg-netpol" },
  );
  createAgentsDeployment(chart, database);
  return chart;
}
