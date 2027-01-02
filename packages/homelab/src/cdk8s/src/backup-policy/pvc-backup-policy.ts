import { z } from "zod";
import rawPvcBackupPolicy from "./pvc-backup-policy.json" with { type: "json" };

// A profile describes the recovery boundary. A derived classification alone
// never changes Velero selection. Restore evidence is reviewed separately.
export const RECOVERY_PROFILES = {
  authoritative: {
    classification: "authoritative",
    source: "claim",
    objective: "Restore the claim and verify application state",
  },
  postgresql: {
    classification: "authoritative",
    source: "claim",
    objective: "Recover PostgreSQL and verify application records",
  },
  mixed: {
    classification: "mixed",
    source: "claim",
    objective:
      "Restore the whole claim until durable state is independently recoverable",
  },
  "scout-lake": {
    classification: "derived",
    source: "Same-stage B2 raw objects and restored Scout PostgreSQL",
    objective:
      "Publish from empty storage, catch up 42 days and verify reports and erasures",
  },
} as const;

export const PvcBackupPolicyEntrySchema = z
  .object({
    namespace: z.string().min(1),
    name: z.string().min(1),
    backup: z.enum(["enabled", "disabled"]),
    recoveryProfile: z
      .enum(["authoritative", "postgresql", "mixed", "scout-lake"])
      .optional(),
    // Only the digest belongs in this public repository. Review the matching
    // private verifier receipt and recovery inputs with the policy change.
    recoveryReceipt: z
      .object({
        namespace: z.enum(["scout-prod", "scout-beta"]),
        sha256: z.string().regex(/^[a-f0-9]{64}$/u),
      })
      .strict()
      .optional(),
    reason: z.string().min(1),
    monthlySnapshotExclusionLabels: z
      .record(z.string().min(1), z.string().min(1))
      .refine((labels) => Object.keys(labels).length > 0)
      .optional(),
  })
  .strict()
  .refine(
    (entry) =>
      entry.backup === "disabled" || entry.recoveryProfile !== undefined,
    "Protected claims must declare their recovery profile",
  )
  .refine(
    (entry) =>
      entry.backup === "disabled" ||
      entry.name.startsWith("pgdata-") ===
        (entry.recoveryProfile === "postgresql"),
    "Protected PostgreSQL claims require database recovery",
  )
  .refine(
    (entry) =>
      (entry.name === "scout-storage-claim") ===
      (entry.recoveryProfile === "scout-lake"),
    "Only Scout report lakes use the Scout rebuild path",
  )
  .refine(
    (entry) =>
      entry.recoveryProfile === "scout-lake" && entry.backup === "disabled"
        ? entry.recoveryReceipt?.namespace === entry.namespace
        : entry.recoveryReceipt === undefined,
    "Excluding a Scout lake requires a reviewed recovery receipt for that namespace",
  )
  .refine(
    (entry) =>
      entry.monthlySnapshotExclusionLabels === undefined ||
      entry.backup === "enabled",
    "Monthly snapshot exclusions apply only to enabled PVCs",
  );

const PvcBackupPolicySchema = z.array(PvcBackupPolicyEntrySchema).min(1);

export type PvcBackupPolicyEntry = z.infer<typeof PvcBackupPolicyEntrySchema>;
export type PvcBackupLabels = {
  "velero.io/backup": "enabled" | "disabled";
  "velero.io/exclude-from-backup": "false" | "true";
  "backup.sjer.red/media-recovery"?: "legacy";
};

export const PVC_BACKUP_POLICY =
  PvcBackupPolicySchema.parse(rawPvcBackupPolicy);

export const MEDIA_RESTORE_NAMESPACE = "media-restore-68b9fb7f";
export const MEDIA_RESTORE_CLAIMS = PVC_BACKUP_POLICY.filter(
  (entry) => entry.namespace === MEDIA_RESTORE_NAMESPACE,
).map((entry) => entry.name);

export function pvcBackupPolicyKey(namespace: string, name: string): string {
  return `${namespace}/${name}`;
}

const PVC_BACKUP_POLICY_BY_KEY = new Map(
  PVC_BACKUP_POLICY.map(
    (entry) =>
      [pvcBackupPolicyKey(entry.namespace, entry.name), entry] as const,
  ),
);

if (PVC_BACKUP_POLICY_BY_KEY.size !== PVC_BACKUP_POLICY.length) {
  throw new Error(
    "PVC backup policy contains duplicate namespace/name entries",
  );
}

export function getPvcBackupPolicy(
  namespace: string,
  name: string,
): PvcBackupPolicyEntry {
  const entry = PVC_BACKUP_POLICY_BY_KEY.get(
    pvcBackupPolicyKey(namespace, name),
  );
  if (entry === undefined) {
    throw new Error(
      `PVC ${pvcBackupPolicyKey(namespace, name)} is missing from the explicit backup policy`,
    );
  }
  return entry;
}

export function getPvcBackupLabels(
  entry: PvcBackupPolicyEntry,
): PvcBackupLabels {
  const enabled = entry.backup === "enabled";
  // PostgreSQL is selected by the operator's cluster-name label. The other
  // eight source claims need a selector separate from Plex and qBittorrent.
  const legacy =
    enabled &&
    entry.namespace === "media" &&
    entry.name !== "pgdata-media-postgresql-0" &&
    MEDIA_RESTORE_CLAIMS.includes(entry.name);
  return {
    ...(legacy ? { "backup.sjer.red/media-recovery": "legacy" } : {}),
    "velero.io/backup": enabled ? "enabled" : "disabled",
    "velero.io/exclude-from-backup": enabled ? "false" : "true",
  };
}
