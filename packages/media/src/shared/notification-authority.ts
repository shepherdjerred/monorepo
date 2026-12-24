import { z } from "zod";
import { LegacyEpochSchema } from "./legacy-markers.ts";

export const OwnerHealthReasonSchema = z.enum([
  "legacy_writer_authority_revoked",
  "media_storage_authority_revoked",
]);
/** Stored alerts from when Media could pause itself. Nothing writes them now. */
export const OwnerHealthSchema = z.strictObject({
  schemaVersion: z.literal(1),
  recoveryEpoch: LegacyEpochSchema,
  runtimeVersion: z.number().int().nonnegative(),
  reason: OwnerHealthReasonSchema,
  evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  sourceEventId: z.uuid(),
});
export const VerificationAuthoritySchema = z.strictObject({
  schemaVersion: z.literal(1),
  verificationId: z.uuid(),
  requesterId: z.string(),
  recoveryEpoch: LegacyEpochSchema,
});
export const ownerHealthDescriptions: Record<
  z.infer<typeof OwnerHealthReasonSchema>,
  string
> = {
  legacy_writer_authority_revoked:
    "A legacy media manager resumed or its writer authority could not be confirmed.",
  media_storage_authority_revoked:
    "The approved media storage binding changed or could not be confirmed.",
};
