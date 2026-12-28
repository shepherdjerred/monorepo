import { z } from "zod";
import { MergeIdSchema, MergeListSchema, MergeShaSchema } from "./index.ts";
import { MergeTrainIdSchema, MergeTrainListSchema } from "./train.ts";

export const ActivityRunSchema = z.strictObject({
  key: z.string(),
  kind: z.enum(["checks", "wait", "merge", "main", "publish"]),
  trainId: MergeTrainIdSchema.nullable(),
  parentTrainId: MergeTrainIdSchema.nullable(),
  attempt: z.int().positive(),
  members: z.array(
    z.strictObject({
      batchId: MergeIdSchema,
      prs: z.array(z.int().positive()),
    }),
  ),
  baseSha: MergeShaSchema.nullable(),
  state: z.enum([
    "running",
    "passed",
    "failed",
    "cancelled",
    "unknown",
    "superseded",
    "waiting",
  ]),
  previousBase: z.boolean(),
  isolated: MergeIdSchema.optional(),
  blocker: z
    .enum(["main", "pipeline", "verification", "publication"])
    .optional(),
  workflows: z.array(z.string()).optional(),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  observed: z.boolean(),
  reason: z.string().nullable(),
  url: z.url({ protocol: /^https$/u }).nullable(),
});
export type ActivityRun = z.infer<typeof ActivityRunSchema>;
export const MergeActivitySchema = z.strictObject({
  batches: MergeListSchema,
  trains: MergeTrainListSchema,
  runs: z.array(ActivityRunSchema),
  maxParallelTrains: z.int().min(1).max(2),
  asOf: z.iso.datetime(),
});
export type MergeActivity = z.infer<typeof MergeActivitySchema>;
