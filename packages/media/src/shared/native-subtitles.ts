import { z } from "zod";
import { LegacyEpochSchema } from "#shared/legacy-markers.ts";

const Hash = z.string().regex(/^[a-f0-9]{64}$/u);
const Path = z.string().min(1).max(4096);
export const NativeSubtitleSnapshotSchema = z.strictObject({
  id: z.uuid(),
  assetId: z.uuid(),
  version: z.int().nonnegative(),
  ownershipEpoch: LegacyEpochSchema,
  state: z.literal("installed"),
  qualityStatus: z.enum(["accepted", "unverified", "rejected"]),
  storageKind: z.enum(["sidecar", "embedded"]),
  language: z.string().min(1).max(30),
  providerId: z.string().min(1),
  path: Path.nullable(),
  checksum: Hash.nullable(),
  videoChecksum: Hash,
  videoVersion: z.int().nonnegative(),
  forced: z.boolean().nullable(),
  hearingImpaired: z.boolean().nullable(),
  streamIndex: z.int().nonnegative().nullable(),
  codec: z.string().min(1).nullable(),
  provenance: z.json(),
  matchingEvidence: z.json(),
  contentChecksum: Hash.nullable(),
});
export type NativeSubtitleSnapshot = z.infer<
  typeof NativeSubtitleSnapshotSchema
>;

export function createFileIdentitySchema(maxAncestors: number) {
  return z.strictObject({
    device: z.string().regex(/^\d+$/u),
    inode: z.string().regex(/^\d+$/u),
    mtimeNs: z.string().regex(/^-?\d+$/u),
    ctimeNs: z.string().regex(/^-?\d+$/u),
    ancestors: z
      .array(
        z.strictObject({
          path: Path,
          device: z.string().regex(/^\d+$/u),
          inode: z.string().regex(/^\d+$/u),
        }),
      )
      .min(1)
      .max(maxAncestors),
  });
}
export const NativeFileIdentitySchema = createFileIdentitySchema(128);
