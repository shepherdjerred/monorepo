import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import { singleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  AGENTS_ACTIVE,
  createAgentsDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/agents/index.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createAgentsChart(app: App, active = AGENTS_ACTIVE) {
  const chart = new Chart(app, "agents", {
    namespace: "agents",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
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
