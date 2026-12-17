import type { Chart } from "cdk8s";
import {
  Postgresql,
  PostgresqlSpecPostgresqlVersion,
  PostgresqlSpecUsers,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { provisionSpiloServerTls } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/spilo-server-tls.ts";
import { ZFS_WAL_PARAMETERS } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/zfs-wal-parameters.ts";

export const GRAFANA_POSTGRES_SERVER_NAME = "grafana-postgresql";

export function createGrafanaPostgreSQLDatabase(chart: Chart) {
  // The postgres-operator will automatically generate passwords and store them
  // in Kubernetes secrets. No need for 1Password in this case!

  // Create a PostgreSQL cluster specifically for Grafana using the Zalando postgres-operator CRD
  return new Postgresql(chart, "grafana-postgresql", {
    metadata: {
      name: "grafana-postgresql",
      namespace: "prometheus", // Same namespace as Grafana
      labels: {
        // Velero selects PVCs to back up by this label. The postgres-operator copies
        // it onto the pgdata PVC via inherited_labels (postgres-operator.ts).
        "velero.io/backup": "enabled",
        "velero.io/exclude-from-backup": "false",
      },
      annotations: {
        // Prevent ArgoCD from deleting this resource during sync - data loss protection
        "argocd.argoproj.io/sync-options": "Delete=false",
      },
    },
    spec: {
      numberOfInstances: 1, // Single node setup for homelab
      teamId: "homelab",
      ...provisionSpiloServerTls(
        chart,
        "grafana-postgresql",
        "prometheus",
        GRAFANA_POSTGRES_SERVER_NAME,
      ),
      postgresql: {
        version: PostgresqlSpecPostgresqlVersion.VALUE_18,
        parameters: {
          // PostgreSQL configuration optimized for Grafana
          max_connections: "200",
          shared_buffers: "256MB",
          effective_cache_size: "1GB",
          maintenance_work_mem: "64MB",
          checkpoint_completion_target: "0.9",
          wal_buffers: "16MB",
          default_statistics_target: "100",
          random_page_cost: "1.1",
          effective_io_concurrency: "200",
          work_mem: "4MB",
          min_wal_size: "1GB",
          // Shared ZFS WAL settings; see zfs-wal-parameters.ts.
          ...ZFS_WAL_PARAMETERS,
          log_statement: "none", // Reduce logging for performance
          log_min_duration_statement: "1000", // Log only slow queries
          // Keep pg_hba auth and generated role password hashes aligned.
          password_encryption: "scram-sha-256",
        },
      },
      volume: {
        size: "32Gi", // Adequate size for Grafana database
        storageClass: "zfs-ssd", // Using local storage available in the cluster
      },
      users: {
        grafana: [
          PostgresqlSpecUsers.CREATEDB, // Allow Grafana user to create databases
        ],
      },
      databases: {
        grafana: "grafana", // Database owned by the grafana user
      },
      resources: {
        requests: {
          cpu: "100m",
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
          // Allow connections from within the cluster
          "hostssl postgres postgres all md5",
          "hostssl grafana grafana all scram-sha-256",
          "hostssl replication standby all scram-sha-256",
          "local all all trust",
        ],
        slots: {},
      },
    },
  });
}
