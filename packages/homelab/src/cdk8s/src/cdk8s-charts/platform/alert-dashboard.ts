import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { singleAppDatabase } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import { createAlertDashboardDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/alert-dashboard/index.ts";

export function createAlertDashboardChart(app: App) {
  const chart = new Chart(app, "alert-dashboard", {
    namespace: "alert-dashboard",
    disableResourceNameHashes: true,
  });
  new Namespace(chart, "alert-dashboard-namespace", {
    metadata: { name: "alert-dashboard" },
  });
  // Hub's own PostgreSQL 18 cluster (alert ledger, ops snapshots, facets,
  // reports, digests, and the LLM trace archive index). Sized above the
  // default 500m/512Mi so the 2.3 GiB cutover import and steady-state queries
  // do not throttle or OOM.
  const hubDatabase = singleAppDatabase(chart, {
    app: "alert-dashboard",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
    resources: {
      requests: { cpu: "100m", memory: "256Mi" },
      limits: { cpu: "1000m", memory: "1Gi" },
    },
  });
  hubDatabase.createClusterIngressPolicy(
    "alert-dashboard-pg-netpol",
    { app: "alert-dashboard" },
    { name: "alert-dashboard-pg-netpol" },
  );
  // Hub's Incidents module (`@shepherdjerred/incidents`) keeps its own
  // PostgreSQL database.
  const incidentsDatabase = singleAppDatabase(chart, {
    app: "incidents",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
    envPrefix: "INCIDENTS_",
  });
  incidentsDatabase.createClusterIngressPolicy(
    "incidents-pg-netpol",
    { app: "alert-dashboard" },
    { name: "incidents-pg-netpol" },
  );
  // Hub's Security module (`@shepherdjerred/security`) keeps its own
  // PostgreSQL database.
  const securityDatabase = singleAppDatabase(chart, {
    app: "security",
    provision: true,
    userFlags: [PostgresqlSpecUsers.CREATEDB],
    envPrefix: "SECURITY_",
  });
  securityDatabase.createClusterIngressPolicy(
    "security-pg-netpol",
    { app: "alert-dashboard" },
    { name: "security-pg-netpol" },
  );
  createAlertDashboardDeployment(chart, {
    hub: hubDatabase,
    incidents: incidentsDatabase,
    security: securityDatabase,
  });
}
