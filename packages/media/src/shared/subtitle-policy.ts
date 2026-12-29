import { z } from "zod";

export const SubtitlePolicyTargetSchema = z.strictObject({
  sourceItemId: z.int().positive(),
  language: z.enum(["en", "zh-Hans"]),
  audioLanguage: z.string().regex(/^[a-z]{2,3}$/u),
  forced: z.boolean(),
  hearingImpaired: z.enum(["required", "excluded", "any"]),
  audio: z.enum(["any", "exclude_matching", "only_matching"]),
});
export const SubtitlePolicySchema = z.strictObject({
  schemaVersion: z.literal(1),
  targets: z.array(SubtitlePolicyTargetSchema).max(20),
  protectedReasons: z.array(z.string().max(100)).max(30),
});
export const SubtitlePolicySatisfactionSchema = z.object({
  satisfied: z.boolean(),
  missing: z.array(SubtitlePolicyTargetSchema),
  householdMissing: z
    .array(
      z.object({
        language: z.literal("en"),
        forced: z.literal(false),
        hearingImpaired: z.literal("any"),
      }),
    )
    .default([]),
  protectedReasons: z.array(z.string()),
});
