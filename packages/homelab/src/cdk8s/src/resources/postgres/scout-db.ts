import {
  Postgresql,
  PostgresqlSpecPostgresqlVersion,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do.ts";
import type { Chart } from "cdk8s";
import type { Stage } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/scout.ts";
import { createHomelabIssuedCertificate } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";
import {
  backedUpPostgresMetadata,
  singleInstancePostgresParameters,
} from "./single-instance-defaults.ts";

export function scoutPostgreSQLServerName(stage: Stage): string {
  return `scout-${stage}-postgresql.scout-${stage}.svc.cluster.local`;
}

/**
 * Per-stage Scout application database (the backend migrated off SQLite).
 * One cluster per scout namespace; the backend composes DATABASE_URL from
 * the operator-generated `scout.<cluster>.credentials...` secret.
 */
export function createScoutPostgreSQLDatabase(chart: Chart, stage: Stage) {
  const name = `scout-${stage}-postgresql`;
  const serverName = scoutPostgreSQLServerName(stage);
  const tlsSecret = `${name}-tls`;
  createHomelabIssuedCertificate(chart, "scout-postgresql-certificate", {
    name,
    namespace: `scout-${stage}`,
    secretName: tlsSecret,
    commonName: serverName,
    dnsNames: [serverName],
  });
  return new Postgresql(chart, name, {
    metadata: backedUpPostgresMetadata(name),
    spec: {
      numberOfInstances: 1,
      teamId: "homelab",
      // Let the Spilo postgres group read the projected private key.
      spiloFsGroup: 103,
      tls: {
        secretName: tlsSecret,
        certificateFile: "tls.crt",
        privateKeyFile: "tls.key",
      },
      postgresql: {
        version: PostgresqlSpecPostgresqlVersion.VALUE_18,
        parameters: singleInstancePostgresParameters("512MB"),
      },
      volume: {
        // The whole legacy SQLite DB was ~6Mi at cutover; 16Gi matches the
        // other single-instance clusters and leaves room for WAL churn
        // (Bugsink's ZFS-snapshot bloat lesson: don't undersize).
        size: "16Gi",
        storageClass: "zfs-ssd",
      },
      users: {
        scout: [],
      },
      databases: {
        scout: "scout",
      },
      resources: {
        // Measured p95 working set (7d, 2026-10-31) is 244-253Mi per stage.
        requests: {
          cpu: "50m",
          memory: "288Mi",
        },
        limits: {
          cpu: "250m",
          memory: "512Mi",
        },
      },
      patroni: {
        initdb: {
          encoding: "utf8",
          locale: "en_US.utf8",
          "data-checksums": "true",
        },
        pgHba: [
          "hostssl postgres postgres all md5",
          "hostssl scout scout all scram-sha-256",
          // The backend's node-postgres adapter connects without TLS
          // in-namespace; spilo's self-signed cert has no service-hostname
          // SAN.
          "host scout scout all scram-sha-256",
          "hostssl replication standby all scram-sha-256",
          // psql runbooks (pg_dump snapshots, evals sync-beta) via
          // kubectl exec into the postgres pod.
          "local all all trust",
        ],
        slots: {},
      },
    },
  });
}
