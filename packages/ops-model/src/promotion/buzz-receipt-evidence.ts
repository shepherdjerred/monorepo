import { z } from "zod";

export const BUZZ_PROMOTION_TARGET_ID = "minecraftserver-buzz";
export const BUZZ_LISTING_URL =
  "https://minecraftserver.buzz/servers/the-storm";
export const BUZZ_RECEIPT_ATTESTATION =
  "I independently verified that MinecraftServer.Buzz updates last_bumped_at only for successful bumps of this listing and that the original occurrence was the only possible action that could have advanced it in the recorded Activity window.";

const Sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const OfficialSourceUrl = z
  .url()
  .max(1000)
  .refine((value) => {
    const url = new URL(value);
    return (
      url.origin === new URL(BUZZ_LISTING_URL).origin &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === ""
    );
  });

export const BuzzReceiptEvidenceSchema = z
  .strictObject({
    version: z.literal(1),
    namespace: z.literal("prod"),
    targetId: z.literal(BUZZ_PROMOTION_TARGET_ID),
    action: z.literal("bump"),
    decision: z.literal("verified"),
    originalOccurrenceId: z
      .string()
      .regex(
        /^storm-promotion\/minecraftserver-buzz\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      ),
    attemptedAt: z.iso.datetime(),
    contentHash: Sha256,
    entity: z.strictObject({
      id: z.literal("6a4580d4-1b98-4583-932c-8b7a2e294158"),
      name: z.literal("The Storm"),
      slug: z.literal("the-storm"),
      url: z.literal(BUZZ_LISTING_URL),
    }),
    observation: z.strictObject({
      pageUrl: z.literal(BUZZ_LISTING_URL),
      observedAt: z.iso.datetime(),
      basis: z.literal("last-bump-watermark"),
      field: z.literal("last_bumped_at"),
      lastActionAt: z.iso.datetime(),
      officialSource: z.strictObject({
        url: OfficialSourceUrl,
        sha256: Sha256,
      }),
      scopedObservationSha256: Sha256,
    }),
    review: z.strictObject({
      reference: z.string().regex(/^AI-?\d+$/),
      attestation: z.literal(BUZZ_RECEIPT_ATTESTATION),
      attributionSha256: Sha256,
    }),
  })
  .refine(
    ({ observation, review }) =>
      new Set([
        observation.officialSource.sha256,
        observation.scopedObservationSha256,
        review.attributionSha256,
      ]).size === 3,
    "Require distinct source, observation and attribution artifact hashes",
  );

export type BuzzReceiptEvidence = z.infer<typeof BuzzReceiptEvidenceSchema>;
