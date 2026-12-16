/**
 * Brim sync's registered credentials, spread into the toolkit credential
 * registry. All resolve through the 1Password service account; none is
 * written to disk.
 */

const BRIM_SYNC_S3_ITEM = "op://v64ocnykdqju4ui6j6pua56xw4/brim-sync-seaweedfs";
const BRIM_SYNC_AGE_ITEM =
  "op://v64ocnykdqju4ui6j6pua56xw4/brim-sync-age-identity";

export const BRIM_SYNC_CREDENTIALS = {
  BRIM_SYNC_S3_ACCESS_KEY_ID: {
    description:
      "Scoped SeaweedFS key for the brim-sessions bucket (brim.sync.s3.credentials = broker)",
    source: { kind: "op", ref: `${BRIM_SYNC_S3_ITEM}/access-key-id` },
  },
  BRIM_SYNC_S3_SECRET_ACCESS_KEY: {
    description:
      "Scoped SeaweedFS secret for the brim-sessions bucket (brim.sync.s3.credentials = broker)",
    source: { kind: "op", ref: `${BRIM_SYNC_S3_ITEM}/secret-access-key` },
  },
  BRIM_SYNC_AGE_IDENTITY: {
    description:
      "age hybrid post-quantum identity that decrypts the Brim sync archive (pull, state adoption and reencrypt only)",
    source: { kind: "op", ref: `${BRIM_SYNC_AGE_ITEM}/hybrid-credential` },
  },
} as const;
