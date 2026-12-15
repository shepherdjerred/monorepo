import { z } from "zod";
import { optionalFlagValue, requiredFlagValue } from "../cli-flags.ts";

const RawArgsSchema = z.array(z.string());

function parseQueueIds(raw: string): number[] {
  const ids = raw.split(",").map((value) => Number(value.trim()));
  for (const id of ids) {
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(`Invalid queue ID in ${raw}`);
    }
  }
  return ids;
}

export const LanePriorCliConfigSchema = z.strictObject({
  bucket: z.string().min(1),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  queueIds: z.array(z.number().int().positive()).min(1),
  output: z.string().min(1),
  awsProfile: z.string().min(1).optional(),
  endpointUrl: z.string().url().optional(),
});

export type LanePriorCliConfig = z.infer<typeof LanePriorCliConfigSchema>;

export const LanePriorEvalCliConfigSchema = LanePriorCliConfigSchema.extend({
  sampleSize: z.number().int().positive(),
  seed: z.string().min(1),
  artifactPath: z.string().min(1),
  threshold: z.number().min(0).max(1),
});

export type LanePriorEvalCliConfig = z.infer<
  typeof LanePriorEvalCliConfigSchema
>;

function readBaseLanePriorArgs(args: readonly string[]) {
  return {
    bucket: requiredFlagValue(args, "--bucket"),
    startDate: requiredFlagValue(args, "--start-date"),
    endDate: requiredFlagValue(args, "--end-date"),
    queueIds: parseQueueIds(requiredFlagValue(args, "--queue-ids")),
    output: requiredFlagValue(args, "--output"),
    awsProfile: optionalFlagValue(args, "--aws-profile"),
    endpointUrl: optionalFlagValue(args, "--endpoint-url"),
  };
}

export function parseLanePriorCliConfig(): LanePriorCliConfig {
  const args = RawArgsSchema.parse(Bun.argv.slice(2));
  return LanePriorCliConfigSchema.parse(readBaseLanePriorArgs(args));
}

export function parseLanePriorEvalCliConfig(): LanePriorEvalCliConfig {
  const args = RawArgsSchema.parse(Bun.argv.slice(2));
  return LanePriorEvalCliConfigSchema.parse({
    ...readBaseLanePriorArgs(args),
    sampleSize: Number(requiredFlagValue(args, "--sample-size")),
    seed: requiredFlagValue(args, "--seed"),
    artifactPath: requiredFlagValue(args, "--artifact"),
    threshold: Number(requiredFlagValue(args, "--threshold")),
  });
}
