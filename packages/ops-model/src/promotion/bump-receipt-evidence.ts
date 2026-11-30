import { z } from "zod";
import { BuzzReceiptEvidenceSchema } from "./buzz-receipt-evidence.ts";

export const BUILTBYBIT_TARGET_ID = "builtbybit";
export const BUILTBYBIT_THREAD_ID = "743099";
export const BUILTBYBIT_TARGET_URL = `https://builtbybit.com/threads/${BUILTBYBIT_THREAD_ID}/`;
export const BUILTBYBIT_THREAD_TITLE =
  "The Storm is back — Survival, Towns & Quests [Java + Bedrock]";

export const BuiltByBitThreadUrlSchema = z
  .url()
  .max(200)
  .regex(/^https:\/\/builtbybit\.com\/threads\/(?:[A-Za-z0-9%-]+\.)?743099\/$/)
  .refine((value) => new URL(value).href === value);

const Sha256 = z.string().regex(/^[a-f0-9]{64}$/);

export const BuiltByBitReceiptEvidenceSchema = z.strictObject({
  version: z.literal(1),
  namespace: z.literal("prod"),
  targetId: z.literal(BUILTBYBIT_TARGET_ID),
  action: z.literal("bump"),
  decision: z.literal("verified"),
  originalOccurrenceId: z.templateLiteral([
    "storm-promotion/builtbybit/",
    z.uuid(),
  ]),
  attemptedAt: z.iso.datetime(),
  contentHash: Sha256,
  entity: z.strictObject({
    id: z.literal(BUILTBYBIT_THREAD_ID),
    url: BuiltByBitThreadUrlSchema,
  }),
  observation: z.strictObject({
    basis: z.literal("archived-native-bump"),
    observedAt: z.iso.datetime(),
    lastActionAt: z.iso.datetime(),
    diagnosticSha256: Sha256,
  }),
  review: z.strictObject({
    reference: z.string().regex(/^AI-?\d+$/),
  }),
});

export const PromotionBumpReceiptEvidenceSchema = z.discriminatedUnion(
  "targetId",
  [BuzzReceiptEvidenceSchema, BuiltByBitReceiptEvidenceSchema],
);
export type BuiltByBitReceiptEvidence = z.infer<
  typeof BuiltByBitReceiptEvidenceSchema
>;
export type PromotionBumpReceiptEvidence = z.infer<
  typeof PromotionBumpReceiptEvidenceSchema
>;
