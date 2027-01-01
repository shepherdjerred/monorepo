import type { Chart } from "cdk8s";
import {
  Postgresql,
  PostgresqlSpecPostgresqlVersion,
  type PostgresqlSpecUsers,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import {
  NVME_STORAGE_CLASS,
  NVME_STORAGE_CLASS_LZ4,
} from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import {
  backedUpPostgresMetadata,
  singleInstancePostgresParameters,
} from "./single-instance-defaults.ts";

/**
 * Existing `createSingleAppPostgreSQL` clusters provisioned on the uncompressed
 * `zfs-ssd` StorageClass before `zfs-ssd-lz4` became the default.
 *
 * Kubernetes `StatefulSet.spec.volumeClaimTemplates` and bound PVC
 * `storageClassName` are immutable, so live clusters keep `zfs-ssd` in Git
 * (their underlying ZFS datasets enable `lz4` in place via
 * `ZFSVolume.spec.compression`; see `scripts/zfs-nvme-lz4.ts`). Never add new
 * apps to this set — all new clusters render `zfs-ssd-lz4` from creation.
 */
export const GRANDFATHERED_ZFS_SSD_POSTGRES_APPS: ReadonlySet<string> = new Set(
  ["delivery", "golink", "media", "tasknotes", "tracker"],
);

export type SingleAppPostgreSQLResources = {
  readonly requests?: { readonly cpu?: string; readonly memory?: string };
  readonly limits?: { readonly cpu?: string; readonly memory?: string };
};

type SingleAppPostgreSQLOptions = {
  /**
   * Cluster `<app>-postgresql`, owner role `<app>`, database
   * `<app with '-' replaced by '_'>_db` (Zalando postgres-operator rejects
   * hyphens in database names).
   */
  app: string;
  userFlags: PostgresqlSpecUsers[];
  /** Per-cluster overrides merged over `singleInstancePostgresParameters`. */
  postgresqlParameters?: Readonly<Record<string, string>>;
  /** Per-cluster resource request/limit overrides for heavier writers. */
  resources?: SingleAppPostgreSQLResources;
  /** Volume size when the shared default is too small. It can never be lowered. */
  volumeSize?: string;
};

/**
 * Derive a valid Zalando postgres-operator database name for `app`.
 * Hyphens are replaced with underscores because postgres-operator rejects
 * database names containing `-`.
 */
export function singleAppDatabaseName(app: string): string {
  return `${app.replaceAll("-", "_")}_db`;
}

/**
 * A single-instance Zalando postgres-operator cluster owned by one app, with
 * Velero backup and ArgoCD delete protection.
 *
 * The operator generates the owner's password into the Secret
 * `<app>.<app>-postgresql.credentials.postgresql.acid.zalan.do`
 * (keys `username`, `password`).
 */
export function createSingleAppPostgreSQL(
  chart: Chart,
  {
    app,
    userFlags,
    postgresqlParameters,
    resources,
    volumeSize = "32Gi",
  }: SingleAppPostgreSQLOptions,
) {
  const database = singleAppDatabaseName(app);
  return new Postgresql(chart, `${app}-postgresql`, {
    metadata: backedUpPostgresMetadata(`${app}-postgresql`),
    spec: {
      numberOfInstances: 1, // Single node setup for homelab
      teamId: "homelab",
      postgresql: {
        version: PostgresqlSpecPostgresqlVersion.VALUE_18,
        parameters: {
          ...singleInstancePostgresParameters("128MB"),
          ...postgresqlParameters,
        },
      },
      volume: {
        // 32Gi: Postgres block churn makes the retained Velero ZFS snapshots
        // (~26/dataset) balloon well past the live data. An 8Gi volume filled
        // to 0B (snapshots + data) and wedged writes (bugsink, 2026-05).
        size: volumeSize,
        storageClass: GRANDFATHERED_ZFS_SSD_POSTGRES_APPS.has(app)
          ? NVME_STORAGE_CLASS
          : NVME_STORAGE_CLASS_LZ4,
      },
      users: {
        [app]: userFlags,
      },
      databases: {
        [database]: app,
      },
      resources: {
        // Measured p95 working set (7d, 2026-10-31) across bugsink,
        // delivery and tracker is 154-237Mi with 128MB shared_buffers.
        // Default hard memory limit raised 512Mi -> 1Gi to stop Spilo memory
        // bursts (queries, VACUUM, checkpoints) from OOM-killing clusters on
        // torvalds while preserving the 256Mi request.
        requests: {
          cpu: resources?.requests?.cpu ?? "50m",
          memory: resources?.requests?.memory ?? "256Mi",
        },
        limits: {
          cpu: resources?.limits?.cpu ?? "500m",
          memory: resources?.limits?.memory ?? "1Gi",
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
          `hostssl ${database} ${app} all scram-sha-256`,
          "hostssl replication standby all scram-sha-256",
          "host all postgres all scram-sha-256",
          `host ${database} ${app} all scram-sha-256`,
          "host replication standby all scram-sha-256",
        ],
        slots: {},
      },
      // Enable TLS for PostgreSQL connections
      enableShmVolume: true,
    },
  });
}
