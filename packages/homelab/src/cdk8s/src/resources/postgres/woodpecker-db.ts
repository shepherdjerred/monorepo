import type { Chart } from "cdk8s";
import {
  Postgresql,
  PostgresqlSpecPostgresqlVersion,
  PostgresqlSpecUsers,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import {
  backedUpPostgresMetadata,
  singleInstancePostgresParameters,
} from "@shepherdjerred/homelab/cdk8s/src/misc/postgres/single-instance-defaults.ts";
import { provisionSpiloServerTls } from "./spilo-server-tls.ts";

export const WOODPECKER_POSTGRES_SERVER_NAME =
  "woodpecker-postgresql.woodpecker.svc.cluster.local";

/**
 * Backing store for the Woodpecker CI server.
 *
 * Woodpecker keeps pipeline history, step logs, repo registrations, and forge
 * OAuth sessions here. Losing it does not lose any build input — those live in
 * Git and the registries — but it does lose the record of what ran, which the
 * release lanes read back when deciding the last green main commit. It is
 * therefore backed up, unlike the CI caches in this namespace.
 *
 * The operator generates the password and publishes it as
 * `woodpecker.woodpecker-postgresql.credentials.postgresql.acid.zalan.do`.
 */
export function createWoodpeckerPostgreSQLDatabase(chart: Chart) {
  return new Postgresql(chart, "woodpecker-postgresql", {
    metadata: backedUpPostgresMetadata("woodpecker-postgresql"),
    spec: {
      numberOfInstances: 1,
      teamId: "homelab",
      ...provisionSpiloServerTls(
        chart,
        "woodpecker-postgresql",
        "woodpecker",
        WOODPECKER_POSTGRES_SERVER_NAME,
      ),
      postgresql: {
        version: PostgresqlSpecPostgresqlVersion.VALUE_18,
        // Woodpecker's write pattern is step-log append plus small pipeline
        // row updates, with one connection per in-flight workflow and a
        // handful for the web UI. Sized against WOODPECKER_MAX_WORKFLOWS
        // rather than a general-purpose profile.
        parameters: singleInstancePostgresParameters("128MB"),
      },
      volume: {
        // CI log history grows alongside retained Velero snapshot blocks.
        // Expand the existing claim for headroom without deleting history or
        // snapshots; recheck both dataset quota and growth before any resize.
        size: "256Gi",
        storageClass: "zfs-ssd",
      },
      users: {
        woodpecker: [PostgresqlSpecUsers.CREATEDB],
      },
      databases: {
        woodpecker_db: "woodpecker",
      },
      resources: {
        // Measured p95 working set (7d, 2026-10-31) is 237Mi.
        requests: {
          cpu: "50m",
          memory: "256Mi",
        },
        limits: {
          cpu: "500m",
          memory: "1Gi",
        },
      },
      patroni: {
        initdb: {
          encoding: "utf8",
          locale: "en_US.utf8",
          "data-checksums": "true",
        },
        pgHba: [
          // Local connections for postgres superuser (required for Patroni management)
          "local all postgres peer",
          "local all all peer",
          // Use SCRAM-SHA-256 authentication for remote connections
          "hostssl all postgres all scram-sha-256",
          "hostssl woodpecker_db woodpecker all scram-sha-256",
          "hostssl replication standby all scram-sha-256",
          "host all postgres all scram-sha-256",
          "host woodpecker_db woodpecker all scram-sha-256",
          "host replication standby all scram-sha-256",
        ],
        slots: {},
      },
      enableShmVolume: true,
    },
  });
}
