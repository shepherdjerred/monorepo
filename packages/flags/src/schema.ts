import { z } from "zod";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";

const ConstraintSchema = z.strictObject({
  property: z.string().min(1),
  value: z.string().min(1),
});

const RolloutSchema = z.strictObject({
  constraints: z.array(ConstraintSchema).min(1),
  result: z.boolean(),
});

export const BooleanFlagSchema = z.strictObject({
  type: z.literal("boolean"),
  key: z.string().min(1),
  default: z.boolean(),
  rollouts: z.array(RolloutSchema),
});

export const VariantFlagSchema = z.strictObject({
  type: z.literal("variant"),
  key: z.string().min(1),
  value: z.string(),
});

export const FlagValueSchema = z.discriminatedUnion("type", [
  BooleanFlagSchema,
  VariantFlagSchema,
]);

/**
 * A write's flags. Typed as the read-only `FlagValue` callers hold (the
 * inventory projection, a fetched document), so typed tRPC callers pass them
 * without copying; parsing is unchanged.
 */
const FlagListSchema: z.ZodType<readonly FlagValue[], readonly FlagValue[]> = z
  .array(FlagValueSchema)
  .min(1);

export const ApplyBodySchema = z.strictObject({
  expectedRevision: z.number().int().nonnegative(),
  flags: FlagListSchema,
});

export const CreateMissingBodySchema = z.strictObject({
  flags: FlagListSchema,
});

const KeyListSchema: z.ZodType<readonly string[], readonly string[]> = z
  .array(z.string().min(1))
  .min(1);

export const RetireBodySchema = z.strictObject({
  expectedRevision: z.number().int().nonnegative(),
  keys: KeyListSchema,
});

export const EvaluateBodySchema = z.strictObject({
  deployment: z.string().min(1),
  key: z.string().min(1),
  context: z.record(z.string(), z.string()).optional(),
});
