import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import { singleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  MAIL_ACTIVE,
  createMailDeployment,
} from "@shepherdjerred/homelab/cdk8s/src/resources/mail/index.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function createMailChart(app: App, active = MAIL_ACTIVE) {
  const chart = new Chart(app, "mail", {
    namespace: "mail",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "mail-namespace", { metadata: { name: "mail" } });
  // Mail serves from its own PostgreSQL cluster after a verified one-shot
  // cutover import from the read-only mail-data SQLite PVC.
  const database = singleAppDatabase(chart, {
    app: "mail",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
  });
  database.createClusterIngressPolicy(
    "mail-pg-netpol",
    { app: "mail" },
    { name: "mail-pg-netpol" },
  );
  createMailDeployment(chart, database);
  return chart;
}
