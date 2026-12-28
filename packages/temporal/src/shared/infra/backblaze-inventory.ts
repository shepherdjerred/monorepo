export const BACKBLAZE_BUCKET_GROUPS = {
  large: ["seaweedfs-backups", "sjerred-velero"],
  small: ["sjerred-etcd-snapshots", "sjerred-postgres-wal"],
} as const;

export type BackblazeBucketGroup = keyof typeof BACKBLAZE_BUCKET_GROUPS;
