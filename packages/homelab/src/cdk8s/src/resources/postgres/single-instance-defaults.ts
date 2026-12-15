import { ZFS_WAL_PARAMETERS } from "./zfs-wal-parameters.ts";

/**
 * Metadata shared by backed-up, ArgoCD-delete-protected Zalando PostgreSQL
 * clusters. The postgres-operator copies the Velero labels onto the pgdata PVC
 * via `inherited_labels`.
 */
export function backedUpPostgresMetadata(name: string) {
  return {
    name,
    labels: {
      "velero.io/backup": "enabled",
      "velero.io/exclude-from-backup": "false",
    },
    annotations: {
      // Prevent ArgoCD from deleting this resource during sync - data loss protection
      "argocd.argoproj.io/sync-options": "Delete=false",
    },
  };
}

/**
 * Default PostgreSQL 18 parameters for single-instance homelab clusters on
 * ZFS NVMe storage.
 */
export function singleInstancePostgresParameters(minWalSize: string) {
  return {
    max_connections: "100",
    shared_buffers: "128MB",
    effective_cache_size: "512MB",
    maintenance_work_mem: "32MB",
    checkpoint_completion_target: "0.9",
    wal_buffers: "8MB",
    default_statistics_target: "100",
    random_page_cost: "1.1",
    effective_io_concurrency: "200",
    work_mem: "4MB",
    min_wal_size: minWalSize,
    // Shared ZFS WAL settings; see zfs-wal-parameters.ts.
    ...ZFS_WAL_PARAMETERS,
    log_statement: "none",
    log_min_duration_statement: "1000",
    // Must match pg_hba auth method — prevents hash format mismatch after cluster restore
    password_encryption: "scram-sha-256",
  };
}
