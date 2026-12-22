import type { Chart } from "cdk8s";
import {
  Postgresql,
  PostgresqlSpecPostgresqlVersion,
  PostgresqlSpecUsers,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { postgresClusterPodLabels } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/cluster-label.ts";
import {
  TEMPORAL_POSTGRES_TLS_CA_FILE,
  TEMPORAL_POSTGRES_TLS_CERTIFICATE_FILE,
  TEMPORAL_POSTGRES_TLS_PRIVATE_KEY_FILE,
  TEMPORAL_POSTGRES_TLS_SECRET,
} from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/temporal-db-tls.ts";
import { ZFS_WAL_PARAMETERS } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/zfs-wal-parameters.ts";
import {
  postgresOperatorIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

export const TEMPORAL_POSTGRES_CLUSTER = "temporal-postgresql";

/**
 * Ingress policy for the Temporal PostgreSQL pods: only the server, the
 * schema-migration hook and the postgres-operator that manages the cluster
 * may connect.
 *
 * This must itself be a PreSync hook, staged ahead of the schema-migration
 * Job's own PreSync wave (-1): PreSync hooks run in a phase that completes
 * in full before ANY ordinary (non-hook) resource is applied, regardless of
 * sync-wave. Left as a plain resource, ArgoCD would only add the
 * temporal-schema-migration ingress rule below during the later Sync
 * phase — after the schema-migration Job has already run (and had its
 * PostgreSQL connection dropped by the netpol that predates this rule).
 * No hook-delete-policy is set, so this persists as an ordinary tracked
 * resource after creation and simply keeps being reconciled in PreSync on
 * every subsequent sync. It lives in the data-layer chart with the cluster it
 * selects; the migration Job it admits is released by the `temporal` chart.
 */
export function createTemporalPostgreSQLNetworkPolicy(chart: Chart) {
  return new KubeNetworkPolicy(chart, "temporal-postgresql-netpol", {
    metadata: {
      name: "temporal-postgresql-netpol",
      annotations: {
        "argocd.argoproj.io/hook": "PreSync",
        "argocd.argoproj.io/sync-wave": "-3",
      },
    },
    spec: {
      podSelector: {
        matchLabels: postgresClusterPodLabels(TEMPORAL_POSTGRES_CLUSTER),
      },
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [
            {
              podSelector: {
                matchLabels: { app: "temporal-server" },
              },
            },
            {
              podSelector: {
                matchLabels: { app: "temporal-schema-migration" },
              },
            },
          ],
          ports: [tcp(5432)],
        },
        postgresOperatorIngressRule(),
      ],
    },
  });
}

// The gid of the `postgres` user inside the Spilo image, confirmed against the
// running container (`id postgres` -> uid=101(postgres) gid=103(postgres)).
// The operator mounts the TLS secret with defaultMode 0640 and the projected
// files are owned root:root, so without an fsGroup the server cannot read its
// own certificate and Patroni never leaves "start failed":
//
//   FATAL: could not load server certificate file "/tls/tls.crt": Permission denied
//
// `spiloFSGroup` is the operator's only route to the pod securityContext's
// fsGroup, which is what regroups those files to 103. generateTlsMounts says
// as much: its 0640 "is combined with the FSGroup in the section above to give
// read access to the postgres user" — but the operator never infers one, so a
// TLS-enabled cluster that omits this simply cannot start.
const SPILO_POSTGRES_GID = 103;

export function createTemporalPostgreSQLDatabase(chart: Chart) {
  // The postgres-operator will automatically generate passwords and store them
  // in Kubernetes secrets with the naming pattern:
  // {username}.{clustername}.credentials.postgresql.acid.zalan.do

  return new Postgresql(chart, TEMPORAL_POSTGRES_CLUSTER, {
    metadata: {
      name: TEMPORAL_POSTGRES_CLUSTER,
      labels: {
        "velero.io/backup": "enabled",
        "velero.io/exclude-from-backup": "false",
      },
      annotations: {
        // Prevent ArgoCD from deleting this resource during sync - data loss protection
        "argocd.argoproj.io/sync-options": "Delete=false",
        // Ahead of the schema migration at wave -1, which cannot create a
        // schema in a database that does not exist yet, and behind the
        // server certificate at wave -3 that this cluster serves TLS with.
        "argocd.argoproj.io/sync-wave": "-2",
      },
    },
    spec: {
      numberOfInstances: 1,
      teamId: "homelab",
      spiloFsGroup: SPILO_POSTGRES_GID,
      tls: {
        secretName: TEMPORAL_POSTGRES_TLS_SECRET,
        certificateFile: TEMPORAL_POSTGRES_TLS_CERTIFICATE_FILE,
        privateKeyFile: TEMPORAL_POSTGRES_TLS_PRIVATE_KEY_FILE,
        // cert-manager writes its CA output into the server Secret. The
        // operator mounts that Secret at /tls, so the relative caFile
        // resolves in the same mount as the certificate and key.
        //
        // Deliberately NO caSecretName. The operator's generateTlsMounts
        // supports that field only for the "ca.crt resides in a DIFFERENT
        // secret" case: it appends a second volume named after caSecretName
        // and mounts it at /tlsca. Naming the same secret twice therefore
        // emits two volumes both called temporal-postgresql-tls, and the API
        // server rejects the StatefulSet with `spec.template.spec.volumes[3]
        // .name: Duplicate value`. The operator replaces a StatefulSet by
        // deleting it first, so it had already orphaned the running pod
        // before the create failed — leaving the Temporal database with no
        // controller at all until this was corrected.
        caFile: TEMPORAL_POSTGRES_TLS_CA_FILE,
      },
      postgresql: {
        version: PostgresqlSpecPostgresqlVersion.VALUE_18,
        parameters: {
          max_connections: "100",
          // Temporal holds ~67 GB across temporal + temporal_visibility and
          // writes ~80 GB/day logical; 1GB shared_buffers keeps hot pages
          // resident between 15-minute checkpoints instead of evicting dirty
          // pages early onto ZFS.
          shared_buffers: "1GB",
          effective_cache_size: "3GB",
          maintenance_work_mem: "32MB",
          checkpoint_completion_target: "0.9",
          wal_buffers: "8MB",
          default_statistics_target: "100",
          random_page_cost: "1.1",
          effective_io_concurrency: "200",
          work_mem: "4MB",
          min_wal_size: "512MB",
          // Shared ZFS WAL settings; see zfs-wal-parameters.ts. Temporal is
          // the heaviest writer (~80 GB/day of logical writes), so it gets
          // twice the shared cap to keep checkpoints on the 15-minute timeout.
          ...ZFS_WAL_PARAMETERS,
          max_wal_size: "8GB",
          log_statement: "none",
          log_min_duration_statement: "1000",
          // Keep pg_hba auth and generated role password hashes aligned.
          password_encryption: "scram-sha-256",
        },
      },
      volume: {
        // The quota includes both live database data and retained snapshots:
        // ZFS `quotaType: quota`, which counts snapshots against the same quota
        // as live data. Preserve Velero retention (12 6hourly + 7 daily +
        // 4 weekly + 3 monthly) while allowing for WAL-heavy snapshot divergence.
        // 384Gi leaves headroom for live data, WAL, and snapshot-retained blocks
        // without changing the existing claim, dataset, or retention policy.
        // quotaType is immutable per-volume and StorageClass parameters are
        // immutable, so sizing around snapshot overhead is the available fix
        // without recreating the volume on a refquota class.
        size: "384Gi",
        storageClass: "zfs-ssd",
      },
      users: {
        temporal: [PostgresqlSpecUsers.CREATEDB],
      },
      databases: {
        temporal: "temporal",
        temporal_visibility: "temporal",
      },
      resources: {
        // 1GB shared_buffers plus connections, query workspaces, WAL, and
        // Patroni headroom (torvalds has >20 GiB available RAM).
        requests: {
          cpu: "50m",
          memory: "1536Mi",
        },
        limits: {
          cpu: "2000m",
          memory: "3Gi",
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
          "hostssl postgres temporal all scram-sha-256",
          "hostssl temporal temporal all scram-sha-256",
          "hostssl temporal_visibility temporal all scram-sha-256",
          "hostssl replication standby all scram-sha-256",
          "local all all trust",
        ],
        slots: {},
      },
    },
  });
}
